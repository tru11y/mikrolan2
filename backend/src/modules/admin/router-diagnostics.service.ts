import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { connect } from 'net';
import { AuditAction, ManagementMode, RemotePeerStatus } from '@prisma/client';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { WireGuardService } from '../../common/wireguard/wireguard.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { EventLogService, describeFailure } from '../events/event-log.service';
import {
  RouterOsAuthError,
  withRouterOsApi,
  type ApiRow,
  type RouterOsApiClient,
} from '../../common/routeros/routeros-api.client';
import {
  classifyHandshake,
  computeVerdict,
  isResolved,
  type CheckId,
  type DiagnosticCheck,
  type DiagnosticReport,
  type FixOutcome,
} from './router-diagnostics.types';

const ROUTEROS_API_PORT = 8728;
const PROBE_TIMEOUT_MS = 4000;
const API_TIMEOUT_MS = 12_000;

/** Ports candidats quand le port configuré d'un service est fermé. */
const WEBFIG_CANDIDATES = [80, 85, 8080, 8081];
const SSH_CANDIDATES = [22, 2222, 2200];

type Actor = { userId: string; tenantId: string };

interface RouterCtx {
  routerId: string;
  tenantId: string;
  tenantName: string;
  routerLabel: string;
  mode: ManagementMode;
  credEncrypted: string | null;
  peer: {
    id: string;
    wgIp: string;
    wgPublicKey: string;
    allocatedPort: number;
    status: RemotePeerStatus;
    revokedAt: Date | null;
    webfigPort: number;
    sshPort: number;
    winboxPort: number;
    accessSourceIp: string | null;
    accessOpenUntil: Date | null;
  } | null;
}

/** Résultat d'une lecture RouterOS groupée (une seule session). */
interface ApiProbe {
  reachable: boolean;
  authFailed: boolean;
  error?: string;
  hotspotServers?: ApiRow[];
  profiles?: ApiRow[];
}

/**
 * Diagnostic routeur SUPER_ADMIN (cross-tenant) : exécute une batterie de checks
 * indépendants sur le routeur d'un tenant, et — en mode auto-fix — applique les
 * remèdes non destructifs et réversibles (re-provision WireGuard, correction d'un
 * port de service mal renseigné, réactivation du service SSH). Les défauts hors
 * de notre portée (abonnement expiré, mode LOCAL, routeur hors-ligne) sont
 * rapportés avec leur geste correctif, jamais « réparés » en silence.
 */
@Injectable()
export class AdminRouterDiagnosticsService {
  private readonly logger = new Logger(AdminRouterDiagnosticsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wg: WireGuardService,
    private readonly crypto: CryptoService,
    private readonly subscriptions: SubscriptionsService,
    private readonly eventLog: EventLogService,
  ) {}

  async diagnose(tenantId: string, routerId: string): Promise<DiagnosticReport> {
    const ctx = await this.loadRouter(tenantId, routerId);
    const checks = await this.runChecks(ctx);
    return this.assemble(ctx, checks, false);
  }

  async autoFix(tenantId: string, routerId: string, actor: Actor): Promise<DiagnosticReport> {
    return this.eventLog.guard(
      {
        action: AuditAction.UPDATE,
        entityType: 'Router',
        entityId: routerId,
        metadata: { kind: 'router-auto-fix', targetTenantId: tenantId },
        actor: { tenantId: actor.tenantId, userId: actor.userId },
      },
      () => this.autoFixInner(tenantId, routerId),
    );
  }

  private async autoFixInner(tenantId: string, routerId: string): Promise<DiagnosticReport> {
    const before = await this.loadRouter(tenantId, routerId);
    const initial = await this.runChecks(before);

    const attempted = new Set<CheckId>();
    for (const check of initial) {
      if ((check.status === 'FAIL' || check.status === 'WARN') && check.fixable) {
        attempted.add(check.id);
        try {
          await this.applyFix(check.id, before);
        } catch (err) {
          this.logger.warn(
            `Auto-fix ${check.id} failed for router ${routerId}: ${describeFailure(err).error}`,
          );
        }
      }
    }

    // Recharge l'état (les ports ont pu changer) et rejoue tous les checks.
    const after = await this.loadRouter(tenantId, routerId);
    const finalChecks = await this.runChecks(after);
    const beforeById = new Map(initial.map((c) => [c.id, c]));
    for (const check of finalChecks) {
      const prev = beforeById.get(check.id);
      check.fixOutcome = this.outcome(prev, check, attempted.has(check.id));
    }
    return this.assemble(after, finalChecks, true);
  }

  // ── Checks ────────────────────────────────────────────────

  private async runChecks(ctx: RouterCtx): Promise<DiagnosticCheck[]> {
    const checks: DiagnosticCheck[] = [];

    // 1. Abonnement
    const remoteAllowed = await this.subscriptions.isRemoteAllowed(ctx.tenantId);
    checks.push({
      id: 'subscription',
      label: 'Abonnement',
      status: remoteAllowed ? 'OK' : 'FAIL',
      detail: remoteAllowed
        ? 'Abonnement actif : gestion à distance autorisée.'
        : 'Abonnement inactif : accès distant et tickets sont bloqués côté serveur.',
      fixable: false,
      ...(remoteAllowed ? {} : { remedy: 'Régulariser le paiement / réactiver l’abonnement du tenant.' }),
    });

    // 2. Mode de gestion
    const isRemote = ctx.mode === ManagementMode.REMOTE;
    checks.push({
      id: 'mode',
      label: 'Mode de gestion',
      status: isRemote ? 'OK' : 'FAIL',
      detail: isRemote
        ? 'Routeur en mode REMOTE (piloté via le tunnel).'
        : `Routeur en mode ${ctx.mode} : ni accès distant ni push de ticket via le serveur.`,
      fixable: false,
      ...(isRemote
        ? {}
        : { remedy: 'Le propriétaire doit réactiver la gestion à distance depuis l’app (re-provisionne la clé WireGuard).' }),
    });

    // 3. Identifiants RouterOS
    const hasCreds = !!ctx.credEncrypted;
    checks.push({
      id: 'creds',
      label: 'Identifiants RouterOS',
      status: hasCreds ? 'OK' : 'FAIL',
      detail: hasCreds ? 'Identifiants présents (chiffrés).' : 'Aucun identifiant RouterOS enregistré.',
      fixable: false,
      ...(hasCreds ? {} : { remedy: 'Le propriétaire doit reconfigurer le routeur (identifiants poussés à l’activation PRO).' }),
    });

    // 4. Peer WireGuard
    const peer = ctx.peer;
    const peerActive = !!peer && peer.status === RemotePeerStatus.ACTIVE && !peer.revokedAt;
    checks.push({
      id: 'peer',
      label: 'Tunnel WireGuard (provisionnement)',
      status: peerActive ? 'OK' : 'FAIL',
      detail: !peer
        ? 'Aucun peer WireGuard pour ce routeur.'
        : peerActive
          ? `Peer ACTIVE (wgIp ${peer.wgIp}).`
          : `Peer en état ${peer.status}${peer.revokedAt ? ' (révoqué)' : ''}.`,
      fixable: !!peer && peerActive === false ? false : false,
      ...(peerActive ? {} : { remedy: 'Re-provisionner l’accès distant côté propriétaire, ou révoquer/recréer le peer.' }),
    });

    // Sans peer actif, les checks réseau n'ont pas de cible.
    if (!peer || !peerActive) {
      for (const [id, label] of [
        ['handshake', 'Handshake WireGuard'],
        ['api', 'API RouterOS (8728)'],
        ['ports', 'Ports de services'],
        ['hotspot', 'Hotspot (prérequis tickets)'],
      ] as [CheckId, string][]) {
        checks.push({ id, label, status: 'SKIP', detail: 'Ignoré : tunnel non actif.', fixable: false });
      }
      return checks;
    }

    // 5. Handshake
    const ageS = await this.handshakeAgeS(peer.wgPublicKey);
    const hs = classifyHandshake(ageS);
    checks.push({
      id: 'handshake',
      label: 'Handshake WireGuard',
      status: hs.status,
      detail: hs.detail,
      fixable: hs.status === 'WARN' || hs.status === 'FAIL',
      ...(hs.status === 'OK' || hs.status === 'SKIP'
        ? {}
        : { remedy: 'Re-provision WG côté serveur ; si ça persiste, vérifier WAN/alimentation du routeur.' }),
    });

    // 6 + 8. Session API unique (résource + hotspot) ; 7. probe ports TCP.
    const api = await this.probeApi(ctx);
    checks.push({
      id: 'api',
      label: 'API RouterOS (8728)',
      status: api.reachable ? 'OK' : 'FAIL',
      detail: api.reachable
        ? 'API binaire joignable et authentifiée.'
        : api.authFailed
          ? 'Connexion établie mais authentification refusée (identifiants invalides).'
          : `API injoignable${api.error ? ` : ${api.error}` : ''}.`,
      fixable: !api.reachable && !api.authFailed,
      ...(api.reachable
        ? {}
        : api.authFailed
          ? { remedy: 'Corriger les identifiants RouterOS (le propriétaire re-pousse les creds).' }
          : { remedy: 'Re-provision WG ; sinon vérifier que le service api (8728) est actif et non filtré sur le routeur.' }),
    });

    const ports = await this.checkPorts(peer);
    checks.push(ports.check);

    checks.push(this.hotspotCheck(api));

    return checks;
  }

  private hotspotCheck(api: ApiProbe): DiagnosticCheck {
    if (!api.reachable) {
      return {
        id: 'hotspot',
        label: 'Hotspot (prérequis tickets)',
        status: 'SKIP',
        detail: 'Ignoré : API RouterOS injoignable.',
        fixable: false,
      };
    }
    const hasServer = (api.hotspotServers?.length ?? 0) > 0;
    const hasProfile = (api.profiles?.length ?? 0) > 0;
    if (!hasServer) {
      return {
        id: 'hotspot',
        label: 'Hotspot (prérequis tickets)',
        status: 'FAIL',
        detail: 'Aucun serveur hotspot configuré : la création de ticket ne peut pas s’appliquer.',
        remedy: 'Lancer la configuration hotspot depuis l’app du propriétaire (setup hotspot).',
        fixable: false,
      };
    }
    return {
      id: 'hotspot',
      label: 'Hotspot (prérequis tickets)',
      status: hasProfile ? 'OK' : 'WARN',
      detail: hasProfile
        ? 'Serveur hotspot et profils utilisateurs présents.'
        : 'Serveur hotspot présent mais aucun user-profile : les tickets peuvent échouer tant qu’un plan n’est pas synchronisé.',
      fixable: false,
      ...(hasProfile ? {} : { remedy: 'Synchroniser un plan / générer un ticket une fois pour créer le profil.' }),
    };
  }

  // ── Fixes ─────────────────────────────────────────────────

  private async applyFix(id: CheckId, ctx: RouterCtx): Promise<void> {
    const peer = ctx.peer;
    if (!peer) return;
    switch (id) {
      case 'handshake':
      case 'api':
        await this.resyncPeer(peer);
        return;
      case 'ports':
        await this.fixPorts(peer);
        return;
      default:
        return;
    }
  }

  /** Re-pousse le peer WG (idempotent) + réapplique le DNAT si une fenêtre est ouverte. */
  private async resyncPeer(peer: NonNullable<RouterCtx['peer']>): Promise<void> {
    if (!this.wg.enabled) return;
    const ports = { webfigPort: peer.webfigPort, sshPort: peer.sshPort, winboxPort: peer.winboxPort };
    await this.wg.addPeer(peer.wgPublicKey, peer.wgIp);
    const windowOpen =
      peer.accessSourceIp !== null &&
      peer.accessOpenUntil !== null &&
      peer.accessOpenUntil.getTime() > Date.now();
    if (windowOpen && peer.accessSourceIp) {
      await this.wg.removeDnat(peer.wgIp, peer.allocatedPort, ports, peer.accessSourceIp);
      await this.wg.addDnat(peer.wgIp, peer.allocatedPort, ports, peer.accessSourceIp);
    }
  }

  /**
   * Corrige un port de service mal renseigné : si le port WebFig/SSH stocké est
   * fermé mais qu'un port candidat répond, on adopte le port détecté en base et
   * on réapplique le DNAT. Pour SSH, on tente aussi de réactiver le service.
   */
  private async fixPorts(peer: NonNullable<RouterCtx['peer']>): Promise<void> {
    const detectedWebfig = await this.detectPort(peer.wgIp, peer.webfigPort, WEBFIG_CANDIDATES);
    const detectedSsh = await this.detectPort(peer.wgIp, peer.sshPort, SSH_CANDIDATES);

    const data: { webfigPort?: number; sshPort?: number } = {};
    if (detectedWebfig && detectedWebfig !== peer.webfigPort) data.webfigPort = detectedWebfig;
    if (detectedSsh && detectedSsh !== peer.sshPort) data.sshPort = detectedSsh;

    if (Object.keys(data).length > 0) {
      await this.prisma.remotePeer.update({ where: { id: peer.id }, data });
      Object.assign(peer, data);
    }

    // SSH injoignable sur tout candidat : tenter de réactiver le service sur le routeur.
    if (!detectedSsh) {
      await this.tryEnableSsh(peer).catch(() => undefined);
    }

    // Réapplique le DNAT avec les ports à jour si une fenêtre est ouverte.
    const windowOpen =
      peer.accessSourceIp !== null &&
      peer.accessOpenUntil !== null &&
      peer.accessOpenUntil.getTime() > Date.now();
    if (this.wg.enabled && windowOpen && peer.accessSourceIp) {
      const ports = { webfigPort: peer.webfigPort, sshPort: peer.sshPort, winboxPort: peer.winboxPort };
      await this.wg.removeDnat(peer.wgIp, peer.allocatedPort, ports, peer.accessSourceIp);
      await this.wg.addDnat(peer.wgIp, peer.allocatedPort, ports, peer.accessSourceIp);
    }
  }

  private async tryEnableSsh(peer: NonNullable<RouterCtx['peer']>): Promise<void> {
    const creds = await this.credsFor(peer);
    if (!creds) return;
    await withRouterOsApi(
      { host: peer.wgIp, port: ROUTEROS_API_PORT, username: creds.username, password: creds.password, timeoutMs: API_TIMEOUT_MS },
      async (c) => {
        const rows = await c.command(['/ip/service/print', '=.proplist=.id,name,disabled,port']);
        const ssh = rows.find((r) => r.name === 'ssh');
        if (!ssh?.['.id']) return;
        await c.command(['/ip/service/set', `=.id=${ssh['.id']}`, '=disabled=no', `=port=${peer.sshPort}`]);
      },
    );
  }

  // ── I/O helpers ───────────────────────────────────────────

  private async loadRouter(tenantId: string, routerId: string): Promise<RouterCtx> {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, tenantId, deletedAt: null },
      select: {
        id: true,
        identity: true,
        alias: true,
        mode: true,
        credEncrypted: true,
        tenant: { select: { name: true } },
        remotePeer: {
          select: {
            id: true,
            wgIp: true,
            wgPublicKey: true,
            allocatedPort: true,
            status: true,
            revokedAt: true,
            webfigPort: true,
            sshPort: true,
            winboxPort: true,
            accessSourceIp: true,
            accessOpenUntil: true,
          },
        },
      },
    });
    if (!router) {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable pour ce tenant.');
    }
    return {
      routerId: router.id,
      tenantId,
      tenantName: router.tenant?.name ?? '—',
      routerLabel: router.alias ?? router.identity,
      mode: router.mode,
      credEncrypted: router.credEncrypted,
      peer: router.remotePeer,
    };
  }

  private async credsFor(
    peer: NonNullable<RouterCtx['peer']>,
  ): Promise<{ username: string; password: string } | null> {
    const router = await this.prisma.remotePeer.findUnique({
      where: { id: peer.id },
      select: { router: { select: { credEncrypted: true } } },
    });
    const enc = router?.router.credEncrypted;
    if (!enc) return null;
    try {
      return JSON.parse(this.crypto.decrypt(enc)) as { username: string; password: string };
    } catch {
      return null;
    }
  }

  private async handshakeAgeS(wgPublicKey: string): Promise<number | null> {
    if (!this.wg.enabled) return null;
    try {
      const live = await this.wg.livePeers();
      const lp = live[wgPublicKey];
      if (!lp || lp.latestHandshake <= 0) return -1;
      return Math.max(0, Math.floor(Date.now() / 1000) - lp.latestHandshake);
    } catch {
      return null;
    }
  }

  private async probeApi(ctx: RouterCtx): Promise<ApiProbe> {
    if (!ctx.credEncrypted || !ctx.peer) {
      return { reachable: false, authFailed: false, error: 'identifiants ou tunnel manquants' };
    }
    let creds: { username: string; password: string };
    try {
      creds = JSON.parse(this.crypto.decrypt(ctx.credEncrypted)) as { username: string; password: string };
    } catch {
      return { reachable: false, authFailed: false, error: 'déchiffrement des identifiants impossible' };
    }
    try {
      return await withRouterOsApi(
        { host: ctx.peer.wgIp, port: ROUTEROS_API_PORT, username: creds.username, password: creds.password, timeoutMs: API_TIMEOUT_MS },
        async (c: RouterOsApiClient) => {
          await c.command(['/system/resource/print']);
          const hotspotServers = await c.command(['/ip/hotspot/print', '=.proplist=.id,name']);
          const profiles = await c.command(['/ip/hotspot/user/profile/print', '=.proplist=.id,name']);
          return { reachable: true, authFailed: false, hotspotServers, profiles };
        },
      );
    } catch (err) {
      if (err instanceof RouterOsAuthError) return { reachable: false, authFailed: true };
      return { reachable: false, authFailed: false, error: describeFailure(err).error };
    }
  }

  private async checkPorts(peer: NonNullable<RouterCtx['peer']>): Promise<{ check: DiagnosticCheck }> {
    const [webfig, ssh, winbox] = await Promise.all([
      this.probeTcp(peer.wgIp, peer.webfigPort),
      this.probeTcp(peer.wgIp, peer.sshPort),
      this.probeTcp(peer.wgIp, peer.winboxPort),
    ]);

    const closed: string[] = [];
    if (!webfig) closed.push(`WebFig:${peer.webfigPort}`);
    if (!ssh) closed.push(`SSH:${peer.sshPort}`);
    if (!winbox) closed.push(`Winbox:${peer.winboxPort}`);

    if (closed.length === 0) {
      return {
        check: {
          id: 'ports',
          label: 'Ports de services',
          status: 'OK',
          detail: `WebFig:${peer.webfigPort}, SSH:${peer.sshPort}, Winbox:${peer.winboxPort} joignables.`,
          fixable: false,
        },
      };
    }

    // Un port fermé est-il juste mal renseigné (un candidat répond) ?
    const [altWebfig, altSsh] = await Promise.all([
      webfig ? Promise.resolve(null) : this.detectPort(peer.wgIp, peer.webfigPort, WEBFIG_CANDIDATES),
      ssh ? Promise.resolve(null) : this.detectPort(peer.wgIp, peer.sshPort, SSH_CANDIDATES),
    ]);
    const fixable = altWebfig !== null || altSsh !== null || !ssh; // SSH réactivable via API
    const hints: string[] = [];
    if (altWebfig) hints.push(`WebFig répond sur ${altWebfig} (port mal renseigné)`);
    if (altSsh) hints.push(`SSH répond sur ${altSsh} (port mal renseigné)`);

    return {
      check: {
        id: 'ports',
        label: 'Ports de services',
        status: closed.length === 3 ? 'FAIL' : 'WARN',
        detail: `Fermé(s) : ${closed.join(', ')}.${hints.length ? ' ' + hints.join(' ; ') + '.' : ''}`,
        fixable,
        ...(fixable
          ? {}
          : { remedy: 'Activer le(s) service(s) correspondant(s) sur le routeur (/ip service) ou corriger le port.' }),
      },
    };
  }

  /** Renvoie le port effectivement ouvert (le configuré, sinon un candidat), ou null. */
  private async detectPort(host: string, configured: number, candidates: number[]): Promise<number | null> {
    if (await this.probeTcp(host, configured)) return configured;
    for (const p of candidates) {
      if (p === configured) continue;
      if (await this.probeTcp(host, p)) return p;
    }
    return null;
  }

  private probeTcp(host: string, port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const sock = connect({ host, port });
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        sock.destroy();
        resolve(ok);
      };
      sock.setTimeout(PROBE_TIMEOUT_MS);
      sock.once('connect', () => finish(true));
      sock.once('timeout', () => finish(false));
      sock.once('error', () => finish(false));
    });
  }

  // ── Assembly ──────────────────────────────────────────────

  private assemble(ctx: RouterCtx, checks: DiagnosticCheck[], autoFixRan: boolean): DiagnosticReport {
    return {
      routerId: ctx.routerId,
      tenantId: ctx.tenantId,
      tenant: ctx.tenantName,
      routerLabel: ctx.routerLabel,
      wgIp: ctx.peer?.wgIp ?? null,
      generatedAt: new Date().toISOString(),
      verdict: computeVerdict(checks),
      checks,
      autoFixRan,
      resolved: autoFixRan && isResolved(checks),
    };
  }

  private outcome(
    prev: DiagnosticCheck | undefined,
    now: DiagnosticCheck,
    attempted: boolean,
  ): FixOutcome | undefined {
    const wasFailing = prev && (prev.status === 'FAIL' || prev.status === 'WARN');
    if (!wasFailing) return undefined;
    if (now.status === 'OK') return 'FIXED';
    if (!prev?.fixable) return 'NOT_FIXABLE';
    return attempted ? 'FAILED' : 'NOT_ATTEMPTED';
  }
}
