import {
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuditAction,
  GenerationType,
  ManagementMode,
  Prisma,
  RemotePeerStatus,
  RouterLinkAuthMode,
  RouterLinkStatus,
  EventOutcome,
  SessionStatus,
  VoucherBatchStatus,
  VoucherStatus,
} from '@prisma/client';
import type { AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';
import { RemoteRouterService } from '../remote-access/remote-router.service';
import { EventLogService, describeFailure } from '../events/event-log.service';
import { assertObservedRouterIdentity } from '../../common/routeros/router-identity.guard';
import {
  addHotspotUser,
  ensureUserProfile,
  cutHotspotUser,
  removeHotspotUserByName,
} from '../../common/routeros/hotspot.ops';
import { MIN_CODE_LENGTH } from '../plans/dto/plan.schemas';
import { getTenantContext } from '../../common/context/tenant-context';
import {
  canonicalFingerprint,
  hashIdempotencyKey,
  isIdempotencyConstraintViolation,
  isStaleGenerating,
  parseLanPushParamsSnapshot,
  RETRY_AFTER_SECONDS,
  type LanPushParamsSnapshot,
} from './voucher-idempotency';
import type {
  ConfirmVouchersDto,
  ReportPushFailureDto,
  GenerateVouchersDto,
  VerifyVoucherDto,
} from './dto/voucher.schemas';

// No ambiguous glyphs (0/O, 1/I) — codes get read aloud and typed by hand.
const ALPHANUMERIC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const NUMERIC = '0123456789';

type CodeFormatOptions = {
  codePrefix: string | null;
  codeLength: number;
  codeFormat: 'ALPHANUMERIC' | 'NUMERIC';
};

export interface BatchDeletionPreview {
  batchId: string | null;
  total: number;
  /** Jamais utilisés (GENERATED) ou déjà annulés (REVOKED) — supprimables. */
  eligible: number;
  /**
   * Déjà activés (ACTIVE) mais sans Session ouverte en ce moment — conservés
   * pour ne jamais perdre de revenu déjà comptabilisé, pas parce qu'un client
   * est connecté.
   */
  keptForHistory: number;
  /** ACTIVE avec une Session actuellement ouverte — client connecté maintenant. */
  connectedNow: number;
}

export interface BulkDeletionResult {
  analyzed: number;
  deleted: number;
  /** = keptForHistory + connectedNow ci-dessous. */
  protectedActive: number;
  keptForHistory: number;
  connectedNow: number;
  routerCleanupFailed: number;
}

const VOUCHER_PUBLIC = {
  id: true,
  code: true,
  password: true,
  // Lu uniquement pour décider `provisioned` côté serveur : jamais renvoyé tel quel.
  mikrotikId: true,
  // Idem : décident `provisioned` en mode RADIUS, jamais exposés tels quels.
  radiusDistributable: true,
  link: { select: { authMode: true } },
  status: true,
  planId: true,
  routerId: true,
  batchId: true,
  expiresAt: true,
  usedAt: true,
  createdAt: true,
} satisfies Prisma.VoucherSelect;

/**
 * Règle métier : un voucher n'est distribuable que si MikroLan a la preuve qu'il
 * est prêt côté réseau.
 *   • DIRECT (ou authMode absent) : `mikrotikId` renseigné (REMOTE : retour de
 *     /ip/hotspot/user/add ; LOCAL : confirmPush du mobile).
 *   • RADIUS : `radiusDistributable === true` (le lien est entièrement
 *     provisionné ; le voucher n'existe pas côté RouterOS, donc mikrotikId est
 *     ignoré). Une ligne en base ou le statut GENERATED ne prouvent rien.
 */
export function isProvisioned(v: {
  mikrotikId?: string | null;
  authMode?: RouterLinkAuthMode | null;
  radiusDistributable?: boolean | null;
}): boolean {
  if (v.authMode === RouterLinkAuthMode.RADIUS) {
    return v.radiusDistributable === true;
  }
  return typeof v.mikrotikId === 'string' && v.mikrotikId.length > 0;
}

/**
 * Filtre SQL équivalent à `isProvisioned` : DIRECT via mikrotikId non vide, OU
 * RADIUS via le flag dénormalisé `radiusDistributable`.
 */
export const PROVISIONED_WHERE = {
  OR: [{ NOT: [{ mikrotikId: null }, { mikrotikId: '' }] }, { radiusDistributable: true }],
} satisfies Prisma.VoucherWhereInput;

/**
 * État métier d'un ticket pour l'écran « Vérifier un ticket », calculé uniquement depuis la base
 * (aucun appel RouterOS). Les états explicites gardent la priorité sur le calcul de durée :
 * un ticket révoqué ou non provisionné n'est jamais « ressuscité » par un temps restant théorique.
 */
export type TicketState =
  | 'AVAILABLE' // provisionné, jamais utilisé
  | 'IN_USE' // première connexion faite et durée du forfait non écoulée
  | 'ENDED' // statut USED stocké (consommé)
  | 'EXPIRED' // statut EXPIRED stocké, ou durée écoulée depuis la première connexion
  | 'REVOKED'
  | 'UNAVAILABLE'; // non provisionné sur le routeur

/**
 * Expiration = première connexion (`Voucher.usedAt`, écrit une seule fois à la première détection
 * de connexion) + durée du forfait (`Plan.durationMinutes`, la valeur envoyée au routeur comme
 * `limit-uptime` à la génération). Jamais utilisé : pas d'expiration (la validité n'a pas commencé).
 */
export function computeExpiresAt(
  usedAt: Date | null | undefined,
  durationMinutes: number,
  persisted?: Date | null,
): Date | null {
  if (persisted) return persisted; // une date persistée par la logique métier prime (aucune aujourd'hui)
  if (!usedAt) return null;
  return new Date(usedAt.getTime() + durationMinutes * 60_000);
}

export function ticketState(v: {
  status: VoucherStatus;
  provisioned: boolean;
  expiresAt: Date | null;
  now: Date;
}): TicketState {
  if (v.status === VoucherStatus.REVOKED) return 'REVOKED';
  if (!v.provisioned) return 'UNAVAILABLE';
  if (v.status === VoucherStatus.EXPIRED) return 'EXPIRED';
  if (v.status === VoucherStatus.USED) return 'ENDED';
  if (v.status === VoucherStatus.ACTIVE) {
    return v.expiresAt && v.expiresAt.getTime() <= v.now.getTime() ? 'EXPIRED' : 'IN_USE';
  }
  return 'AVAILABLE';
}

/** Projection publique : `provisioned` est décidé ici, les champs internes
 * (mikrotikId, radiusDistributable, link.authMode) ne sont jamais exposés. */
function toPublicVoucher<
  T extends {
    mikrotikId: string | null;
    radiusDistributable?: boolean | null;
    link?: { authMode: RouterLinkAuthMode } | null;
  },
>(v: T): Omit<T, 'mikrotikId' | 'radiusDistributable' | 'link'> & { provisioned: boolean } {
  const { mikrotikId, radiusDistributable, link, ...rest } = v;
  return {
    ...rest,
    provisioned: isProvisioned({
      mikrotikId,
      radiusDistributable,
      authMode: link?.authMode ?? null,
    }),
  };
}

// RouterOS push parameters — returned to the client for LOCAL (free) routers so
// the mobile app can push the users over the LAN itself (no tunnel needed).
export interface VoucherPushParams {
  userProfile: string;
  rateLimit?: string;
  sharedUsers?: number;
  limitUptime: string;
  limitBytesTotal?: number;
  comment: string;
}

@Injectable()
export class VoucherService {
  private readonly logger = new Logger(VoucherService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly remote: RemoteRouterService,
    private readonly eventLog: EventLogService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async generate(
    routerId: string,
    dto: GenerateVouchersDto,
    idempotencyKey?: string,
    generationType: GenerationType = GenerationType.MANUAL,
  ) {
    try {
      return await this.doGenerate(routerId, dto, idempotencyKey, generationType);
    } catch (err) {
      await this.eventLog.failure(AuditAction.CREATE, 'VoucherBatch', routerId, err, {
        routerId,
        quantity: dto.quantity,
        stage: 'generate',
      });
      throw err;
    }
  }

  private async doGenerate(
    routerId: string,
    dto: GenerateVouchersDto,
    idempotencyKey: string | undefined,
    generationType: GenerationType,
  ) {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, deletedAt: null },
      select: { id: true, mode: true },
    });
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable — il a peut-être été supprimé.');

    const plan = await this.prisma.plan.findFirst({
      where: { id: dto.planId, routerId, deletedAt: null },
      select: {
        id: true,
        userProfile: true,
        durationMinutes: true,
        dataLimitMb: true,
        downloadKbps: true,
        uploadKbps: true,
        sharedUsers: true,
        codePrefix: true,
        codeLength: true,
        codeFormat: true,
      },
    });
    if (!plan) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.PLAN_NOT_FOUND, 'Forfait introuvable.');

    const ctx = getTenantContext();
    const tenantId = ctx?.tenantId;
    if (!tenantId) throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.TENANT_CONTEXT_MISSING, 'Contexte tenant manquant');
    // Vente en ligne : aucun vendeur derrière le ticket.
    const createdById = generationType === GenerationType.AUTO ? null : ctx.userId;

    // Idempotence B-01 : si le client fournit un header Idempotency-Key, on tente
    // d'abord un lookup (optimisation), puis on compte sur la contrainte unique
    // PostgreSQL pour départager deux requêtes concurrentes au moment du create.
    const fingerprint = idempotencyKey
      ? canonicalFingerprint({ tenantId, routerId, planId: plan.id, quantity: dto.quantity })
      : null;
    if (idempotencyKey && fingerprint) {
      // Le tenant middleware Prisma ajoute automatiquement `tenantId` au
      // `where`. On passe donc uniquement `clientRequestId` ici (la contrainte
      // unique composite tenantId+clientRequestId en DB garantit l'unicité).
      const existing = await this.prisma.voucherBatch.findFirst({
        where: { clientRequestId: idempotencyKey },
      });
      if (existing) {
        return this.buildIdempotentReplay(existing, fingerprint, idempotencyKey);
      }
    }

    // Résolution de l'authMode AVANT le bloc push : si le routeur est membre
    // d'un lien RADIUS (et le flag global activé), le provisioning est délégué
    // à FreeRADIUS — aucun push hotspot (ni serveur ni LAN). On relit l'état de
    // distribuabilité du lien à la génération (déjà true si le lien est prêt),
    // sans jamais recalculer depuis l'état courant du routeur au replay.
    const radiusEnabled = this.config.get('RADIUS_ENABLED', { infer: true });
    let radiusLinkId: string | null = null;
    // Distribuabilité par routeur ÉMETTEUR : un lot est distribuable si le routeur
    // qui le génère est lui-même provisionné (radiusReadyAt non nul). Un autre
    // membre du lien hors ligne ne bloque PAS la vente ici — il déclenche un simple
    // avertissement. Les tickets restent utilisables en roaming sur tout membre READY.
    let radiusReady = false;
    // Émetteur PENDING → blocage nommant l'émetteur à rallumer (message grand public).
    let radiusBlockingRouters: string[] = [];
    // Autres membres PENDING (émetteur prêt) → avertissement non bloquant.
    let radiusWarningRouters: string[] = [];
    if (radiusEnabled) {
      // Un routeur peut appartenir à plusieurs liens (ex. un lien DIRECT mono-NAS
      // ET un lien RADIUS en quota partagé). On cible explicitement le lien RADIUS
      // actif : un `findFirst` sans filtre choisirait un lien arbitraire et pourrait
      // générer en DIRECT un voucher qui aurait dû être distribuable sur le lien.
      const membership = await this.prisma.routerLinkMember.findFirst({
        where: {
          routerId,
          link: {
            authMode: RouterLinkAuthMode.RADIUS,
            status: RouterLinkStatus.ACTIVE,
          },
        },
        select: { linkId: true, radiusReadyAt: true },
        orderBy: { createdAt: 'asc' },
      });
      if (membership) {
        radiusLinkId = membership.linkId;
        // Scope `member` : seul l'état de l'émetteur décide de la distribuabilité.
        radiusReady = membership.radiusReadyAt !== null;
        // Membres PENDING du lien (identités) : l'émetteur s'il est PENDING →
        // blocage ; les autres → avertissement non bloquant.
        const pending = await this.prisma.routerLinkMember.findMany({
          where: { linkId: radiusLinkId, radiusReadyAt: null },
          select: { routerId: true, router: { select: { identity: true } } },
          orderBy: { createdAt: 'asc' },
        });
        const ident = (m: { router: { identity: string } | null }) => m.router?.identity;
        if (!radiusReady) {
          radiusBlockingRouters = pending
            .filter((m) => m.routerId === routerId)
            .map(ident)
            .filter((id): id is string => Boolean(id));
        } else {
          radiusWarningRouters = pending
            .map(ident)
            .filter((id): id is string => Boolean(id));
        }
      }
    }
    const isRadius = radiusLinkId !== null;

    // Le mode de push effectif est figé AVANT la création du batch pour être
    // persisté avec lui : au replay, on relira cette valeur plutôt que de
    // recalculer depuis l'état courant du routeur (qui peut avoir changé de mode).
    const peer =
      !isRadius && router.mode === ManagementMode.REMOTE
        ? await this.prisma.remotePeer.findFirst({
            where: { routerId, status: RemotePeerStatus.ACTIVE },
            select: { id: true },
          })
        : null;
    // RADIUS : pas de push params à rejouer (ni serveur ni LAN) → on persiste
    // pushedByServer=true pour que buildIdempotentReplay ne réclame pas de
    // snapshot LAN et renvoie seulement les vouchers distribuables.
    const pushedByServerSnapshot = isRadius || Boolean(peer);

    // On fige l'id du batch côté client pour pouvoir composer `push.comment =
    // "mikrolan:${id}"` AVANT la création : le snapshot JSONB immuable est ainsi
    // écrit dans la même INSERT, sans UPDATE ultérieur qui pourrait diverger.
    const plannedBatchId = randomUUID();
    // Push params calculés depuis le Plan courant AU MOMENT de la génération.
    // Pour le chemin LAN, cette même structure est persistée en JSONB immuable
    // (`pushParamsSnapshot`) : au replay, on la relit telle quelle plutôt que
    // de recalculer depuis le Plan actuel (qui peut avoir muté).
    const push: VoucherPushParams = {
      userProfile: plan.userProfile,
      // RouterOS rate-limit = "rx/tx" (client upload/download). Only when both set.
      rateLimit:
        plan.uploadKbps && plan.downloadKbps
          ? `${plan.uploadKbps}k/${plan.downloadKbps}k`
          : undefined,
      sharedUsers: plan.sharedUsers,
      limitUptime: `${plan.durationMinutes}m`,
      limitBytesTotal: plan.dataLimitMb ? plan.dataLimitMb * 1024 * 1024 : undefined,
      comment: `mikrolan:${plannedBatchId}`,
    };
    const lanSnapshot: LanPushParamsSnapshot | null = peer || isRadius
      ? null
      : {
          userProfile: push.userProfile,
          ...(push.rateLimit !== undefined ? { rateLimit: push.rateLimit } : {}),
          ...(push.sharedUsers !== undefined ? { sharedUsers: push.sharedUsers } : {}),
          limitUptime: push.limitUptime,
          ...(push.limitBytesTotal !== undefined ? { limitBytesTotal: push.limitBytesTotal } : {}),
          comment: push.comment,
        };

    let batch: { id: string; seq: number };
    try {
      batch = await this.prisma.voucherBatch.create({
        data: {
          id: plannedBatchId,
          tenantId,
          planId: plan.id,
          routerId,
          quantity: dto.quantity,
          status: VoucherBatchStatus.GENERATING,
          createdById,
          clientRequestId: idempotencyKey ?? null,
          requestFingerprint: fingerprint ?? null,
          pushedByServer: pushedByServerSnapshot,
          pushParamsSnapshot: (lanSnapshot ?? Prisma.JsonNull) as Prisma.InputJsonValue | typeof Prisma.JsonNull,
        } satisfies Prisma.VoucherBatchUncheckedCreateInput,
        select: { id: true, seq: true },
      });
    } catch (err) {
      // Course PostgreSQL : un autre appel concurrent avec la même clé a créé
      // le batch pendant notre fenêtre lookup/create. La requête perdante NE
      // génère AUCUN code, NE crée AUCUN voucher et N'APPELLE PAS RouterOS.
      // On restreint volontairement la détection à l'index composite
      // (tenantId, clientRequestId) : toute autre violation unique (ex.
      // `Voucher @@unique([tenantId, code])`) doit remonter telle quelle.
      if (
        idempotencyKey &&
        fingerprint &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002' &&
        isIdempotencyConstraintViolation(err.meta)
      ) {
        // Relecture via findFirst (findUnique + where composite n'est pas
        // compatible avec le tenant middleware — cf. commentaire plus haut).
        const winner = await this.prisma.voucherBatch.findFirst({
          where: { clientRequestId: idempotencyKey },
        });
        if (winner) {
          return this.buildIdempotentReplay(winner, fingerprint, idempotencyKey);
        }
      }
      throw err;
    }

    // Les codes ne sont générés QU'APRÈS la création réussie du batch. Une
    // requête qui a perdu la course P2002 est sortie plus haut et ne génère
    // donc jamais de codes.
    const codes = await this.uniqueCodes(dto.quantity, {
      codePrefix: plan.codePrefix,
      codeLength: plan.codeLength,
      codeFormat: plan.codeFormat,
    });

    await this.prisma.voucher.createMany({
      // `seq` = rang dans le lot (1..quantity). C'est l'ORDRE DE LA PILE : les
      // lectures qui alimentent le PDF trient par seq, donc « les N premiers
      // seq » désigne bien le dessus de la liasse imprimée. Sans lui il n'y a
      // aucun ordre exploitable (codes aléatoires, createdAt identique pour
      // tout le lot car posé en début de transaction, id en UUID v4) et le
      // rapprochement de caisse par fraction de lot est impossible.
      // Voir docs/CAISSE_RAPPROCHEMENT.md §2.3.
      data: codes.map((code, i) => ({
        tenantId,
        planId: plan.id,
        routerId,
        batchId: batch.id,
        seq: i + 1,
        code,
        password: code,
        generationType,
        createdById,
        // RADIUS : rattachement au lien + distribuabilité dénormalisée (déjà true
        // si le lien est entièrement provisionné). mikrotikId reste null : le
        // voucher n'existe pas côté RouterOS, FreeRADIUS l'autorise à la volée.
        ...(isRadius ? { linkId: radiusLinkId, radiusDistributable: radiusReady } : {}),
      })),
    });

    // RADIUS → aucune écriture hotspot (ni serveur ni LAN) : le batch est
    // complété en base, la distribuabilité est portée par radiusDistributable.
    // REMOTE router with an active tunnel → the server pushes over WireGuard.
    // LOCAL (free) router → hand the codes + push params to the client, which
    // writes them to the router over the LAN and confirms back.
    // `peer` est déjà résolu avant batch.create (snapshot pushedByServer).
    if (isRadius) {
      await this.completeBatch(batch.id, codes.length);
      await this.eventLog.success(AuditAction.CREATE, 'VoucherBatch', batch.id, {
        routerId,
        linkId: radiusLinkId,
        totalCount: codes.length,
        via: 'radius',
        radiusDistributable: radiusReady,
      });
    } else if (peer) {
      let pushedCount = 0;
      let pushThrew = false;
      try {
        await this.remote.run(
          routerId,
          async (client) => {
            await ensureUserProfile(client, plan);
            for (const code of codes) {
              const mikrotikId = await addHotspotUser(client, {
                code,
                password: code,
                profile: plan.userProfile,
                limitUptime: push.limitUptime,
                limitBytesTotal: push.limitBytesTotal,
                comment: push.comment,
              });
              // addHotspotUser renvoie '' quand RouterOS n'a pas retourné d'.id :
              // le voucher n'est pas distribuable (pas de mikrotikId). Ne le compter
              // comme poussé que si le push a réellement produit un .id, sinon ce code
              // est un échec (le batch ne sera pas COMPLETED sans vouchers distribuables).
              if (!mikrotikId) continue;
              await this.prisma.voucher.updateMany({
                where: { batchId: batch.id, code },
                data: { mikrotikId },
              });
              pushedCount++;
            }
          },
          { timeoutMs: Math.max(60_000, codes.length * 3000) },
        );
      } catch (err) {
        pushThrew = true;
        const errorMsg = err instanceof Error ? err.message : String(err);
        this.logger.error({
          errorCode: 'VOUCHER_PUSH_FAILED',
          batchId: batch.id,
          routerId,
          pushedCount,
          totalCount: codes.length,
          error: errorMsg,
        });
        const failMeta = { routerId, pushedCount, totalCount: codes.length };
        if (pushedCount > 0) {
          await this.eventLog.emit({
            action: AuditAction.CREATE,
            entityType: 'VoucherBatch',
            entityId: batch.id,
            outcome: EventOutcome.PARTIAL_SUCCESS,
            metadata: { ...failMeta, ...describeFailure(err), pushErrorCode: ErrorCode.VOUCHER_PUSH_FAILED },
          });
        } else {
          await this.eventLog.failure(AuditAction.CREATE, 'VoucherBatch', batch.id, err, {
            ...failMeta,
            pushErrorCode: ErrorCode.VOUCHER_PUSH_FAILED,
          });
        }
        if (pushedCount > 0) {
          await this.prisma.voucherBatch.update({
            where: { id: batch.id },
            data: {
              status: VoucherBatchStatus.PARTIAL_SUCCESS,
              generated: pushedCount,
              completedAt: new Date(),
            },
          });
        } else {
          await this.prisma.voucherBatch.update({
            where: { id: batch.id },
            data: { status: VoucherBatchStatus.FAILED },
          });
        }
      }
      if (pushedCount === codes.length) {
        await this.completeBatch(batch.id, codes.length);
        await this.eventLog.success(AuditAction.CREATE, 'VoucherBatch', batch.id, {
          routerId,
          pushedCount,
          totalCount: codes.length,
          via: 'tunnel',
        });
      } else if (!pushThrew) {
        // Pas d'exception mais addHotspotUser a renvoyé '' pour au moins un code : le
        // lot n'est pas complet. Sans ce garde il resterait bloqué en GENERATING.
        await this.prisma.voucherBatch.update({
          where: { id: batch.id },
          data:
            pushedCount > 0
              ? { status: VoucherBatchStatus.PARTIAL_SUCCESS, generated: pushedCount, completedAt: new Date() }
              : { status: VoucherBatchStatus.FAILED },
        });
        await this.eventLog.emit({
          action: AuditAction.CREATE,
          entityType: 'VoucherBatch',
          entityId: batch.id,
          outcome: pushedCount > 0 ? EventOutcome.PARTIAL_SUCCESS : EventOutcome.FAILED,
          metadata: { routerId, pushedCount, totalCount: codes.length, pushErrorCode: ErrorCode.VOUCHER_PUSH_FAILED },
        });
      }
    } else {
      await this.eventLog.success(AuditAction.CREATE, 'VoucherBatch', batch.id, {
        routerId,
        totalCount: codes.length,
        via: 'lan',
        awaitingLanPush: true,
      });
    }

    const [vouchers, updatedBatch] = await Promise.all([
      this.prisma.voucher.findMany({
        where: { batchId: batch.id },
        select: VOUCHER_PUBLIC,
        // Ordre de la pile : le PDF est imprimé dans cet ordre, et le
        // rapprochement de caisse en dépend (docs/CAISSE_RAPPROCHEMENT.md).
        // createdAt en second = comportement inchangé pour les lots legacy
        // (seq NULL, trié en dernier par Postgres).
        orderBy: [{ seq: 'asc' }, { createdAt: 'asc' }],
      }),
      this.prisma.voucherBatch.findUnique({
        where: { id: batch.id },
        select: { status: true, generated: true },
      }),
    ]);
    const publicVouchers = vouchers.map(toPublicVoucher);
    return {
      batchId: batch.id,
      batchSeq: batch.seq,
      batchStatus: updatedBatch?.status ?? VoucherBatchStatus.GENERATING,
      pushedByServer: isRadius || Boolean(peer),
      pushedCount: updatedBatch?.generated ?? 0,
      totalCount: codes.length,
      // RADIUS et push serveur : aucun push params à renvoyer au mobile.
      push: isRadius || peer ? undefined : push,
      // Push serveur / RADIUS : seuls les vouchers distribuables sont renvoyés (les
      // autres restent en base pour diagnostic). Chemin LAN : le mobile a besoin de
      // TOUS les codes pour les pousser lui-même puis confirmer (confirmPush => mikrotikId).
      vouchers: isRadius || peer ? publicVouchers.filter((v) => v.provisioned) : publicVouchers,
      // Émetteur RADIUS non provisionné : lot créé mais aucun ticket distribuable.
      // On nomme le routeur émetteur à rallumer (message grand public mobile).
      ...(isRadius && !radiusReady
        ? {
            distributionBlock: {
              reason: 'RADIUS_LINK_INCOMPLETE' as const,
              routers: radiusBlockingRouters,
            },
          }
        : {}),
      // Émetteur prêt mais d'autres routeurs du lien pas encore configurés : les
      // tickets sont distribuables ici, mais pas (encore) utilisables en roaming
      // sur ces routeurs. Avertissement non bloquant.
      ...(isRadius && radiusReady && radiusWarningRouters.length
        ? {
            distributionWarning: {
              reason: 'RADIUS_LINK_PARTIAL' as const,
              routers: radiusWarningRouters,
            },
          }
        : {}),
    };
  }

  /**
   * Replay idempotent : la clé existe déjà pour ce tenant. On vérifie l'empreinte
   * puis on construit la réponse UNIQUEMENT à partir des colonnes persistées sur
   * VoucherBatch et Voucher au moment de l'opération initiale. On ne recalcule
   * rien depuis Plan ou Router courant : ces entités sont mutables entre la
   * génération et le replay.
   *
   * - COMPLETED / PARTIAL_SUCCESS / FAILED → 200 avec l'état figé en base, sans
   *   `push` (les paramètres RouterOS ne sont pas persistés sur VoucherBatch —
   *   on documente qu'un replay ne fournit pas de push params).
   * - GENERATING récent → marqueur `inProgress` (le contrôleur positionne 202).
   * - GENERATING ancien (> seuil) → 409 VOUCHER_GENERATION_STALE, pas de repush.
   * - Empreinte différente de celle enregistrée → 409 IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD.
   */
  private async buildIdempotentReplay(
    existing: {
      id: string;
      seq: number;
      status: VoucherBatchStatus;
      generated: number;
      quantity: number;
      createdAt: Date;
      requestFingerprint: string | null;
      pushedByServer: boolean | null;
      pushParamsSnapshot: Prisma.JsonValue | null;
    },
    expectedFingerprint: string,
    idempotencyKey: string,
  ) {
    if (existing.requestFingerprint !== expectedFingerprint) {
      this.logger.warn({
        event: 'voucher.idempotent.payload_mismatch',
        batchId: existing.id,
        keyHash: hashIdempotencyKey(idempotencyKey),
      });
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD,
        "Cette clé d'idempotence a déjà été utilisée avec une intention différente.",
      );
    }

    if (existing.status === VoucherBatchStatus.GENERATING) {
      if (isStaleGenerating(existing.createdAt)) {
        this.logger.warn({
          event: 'voucher.idempotent.stale_generating',
          batchId: existing.id,
          keyHash: hashIdempotencyKey(idempotencyKey),
        });
        throw new BusinessException(
          HttpStatus.CONFLICT,
          ErrorCode.VOUCHER_GENERATION_STALE,
          'Génération précédente bloquée : à réconcilier avant tout nouvel essai.',
          { batchId: existing.id },
        );
      }
      // Le contrôleur reconnaît ce marqueur et répond 202 + Retry-After.
      return {
        __replay: 'in_progress' as const,
        batchId: existing.id,
        batchSeq: existing.seq,
        batchStatus: existing.status,
        retryAfterSec: RETRY_AFTER_SECONDS,
      };
    }

    // Statut terminal (COMPLETED / PARTIAL_SUCCESS / FAILED) : reconstruire la
    // réponse à partir de la DB UNIQUEMENT. On distingue trois cas :
    //   • pushedByServer === true  → REMOTE : push params non nécessaires côté
    //                                mobile (le serveur a tout poussé) → push
    //                                absent.
    //   • pushedByServer === false → LAN : le mobile peut avoir besoin du
    //                                snapshot pour rejouer son push LAN. On
    //                                le relit SEULEMENT depuis la colonne
    //                                immuable, jamais depuis le Plan courant.
    //                                Absence/invalidité → fail-closed.
    //   • pushedByServer === null  → batch legacy (origine inconnue). Fail-closed
    //                                (conservateur) : on refuse le replay.
    if (existing.pushedByServer === null) {
      this.logger.warn({
        event: 'voucher.idempotent.replay_legacy_unknown_origin',
        batchId: existing.id,
        keyHash: hashIdempotencyKey(idempotencyKey),
      });
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.VOUCHER_REPLAY_SNAPSHOT_MISSING,
        "Lot antérieur à l'idempotence : replay refusé (origine inconnue).",
        { batchId: existing.id },
      );
    }
    const pushedByServer = existing.pushedByServer === true;
    let replayedPush: LanPushParamsSnapshot | undefined;
    if (!pushedByServer) {
      const snapshot = parseLanPushParamsSnapshot(existing.pushParamsSnapshot);
      if (!snapshot) {
        this.logger.warn({
          event: 'voucher.idempotent.replay_snapshot_invalid',
          batchId: existing.id,
          keyHash: hashIdempotencyKey(idempotencyKey),
        });
        throw new BusinessException(
          HttpStatus.CONFLICT,
          ErrorCode.VOUCHER_REPLAY_SNAPSHOT_MISSING,
          'Snapshot de génération manquant ou invalide : replay refusé.',
          { batchId: existing.id },
        );
      }
      replayedPush = snapshot;
    }
    const vouchers = await this.prisma.voucher.findMany({
      where: { batchId: existing.id },
      select: VOUCHER_PUBLIC,
      // Même ordre que la génération initiale : un replay réimprime la liasse
      // dans le même ordre, sinon les plages confiées ne veulent plus rien dire.
      orderBy: [{ seq: 'asc' }, { createdAt: 'asc' }],
    });
    const publicVouchers = vouchers.map(toPublicVoucher);
    return {
      __replay: 'terminal' as const,
      batchId: existing.id,
      batchSeq: existing.seq,
      batchStatus: existing.status,
      pushedByServer,
      pushedCount: existing.generated,
      totalCount: existing.quantity,
      push: replayedPush,
      vouchers: pushedByServer ? publicVouchers.filter((v) => v.provisioned) : publicVouchers,
    };
  }

  /** LOCAL path: the client pushed the users over the LAN and reports the ids. */
  async confirmPush(routerId: string, dto: ConfirmVouchersDto) {
    // AVANT toute écriture : les mikrotikId confirmés doivent venir du MikroTik de CE routerId.
    const target = await this.prisma.router.findFirst({
      where: { id: routerId, deletedAt: null },
      select: { identity: true, tenantId: true },
    });
    if (!target) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable — il a peut-être été supprimé.');
    await assertObservedRouterIdentity({
      routerId,
      expectedIdentity: target.identity,
      observedRouterIdentity: dto.observedRouterIdentity,
      operation: 'LAN_VOUCHER_CONFIRM',
      audit: (reason, meta) => this.eventLog.warning(AuditAction.REJECT, 'Router', routerId, { reason, ...meta }, { tenantId: target.tenantId }),
    });
    for (const item of dto.items) {
      await this.prisma.voucher.updateMany({
        where: { id: item.id, routerId },
        data: { mikrotikId: item.mikrotikId },
      });
    }
    const batch = await this.prisma.voucherBatch.findFirst({
      where: { id: dto.batchId, routerId },
      select: { quantity: true },
    });
    const complete = !batch || dto.items.length >= batch.quantity;
    if (complete) {
      await this.completeBatch(dto.batchId, dto.items.length);
    } else {
      await this.prisma.voucherBatch.update({
        where: { id: dto.batchId },
        data: {
          status: VoucherBatchStatus.PARTIAL_SUCCESS,
          generated: dto.items.length,
          completedAt: new Date(),
        },
      });
    }
    const meta = {
      routerId,
      confirmed: dto.items.length,
      totalCount: batch?.quantity ?? dto.items.length,
      via: 'lan',
    };
    if (complete) await this.eventLog.success(AuditAction.UPDATE, 'VoucherBatch', dto.batchId, meta);
    else await this.eventLog.partialSuccess(AuditAction.UPDATE, 'VoucherBatch', dto.batchId, meta);
    return { confirmed: dto.items.length };
  }

  /** LOCAL path: the client could not push (all or part) over the LAN. */
  async reportPushFailure(routerId: string, dto: ReportPushFailureDto) {
    const batch = await this.prisma.voucherBatch.findFirst({
      where: { id: dto.batchId, routerId },
      select: { id: true, quantity: true },
    });
    if (!batch) {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.BATCH_NOT_FOUND, 'Lot introuvable.');
    }
    const pushed = dto.pushedCount ?? 0;
    const meta = {
      routerId,
      pushedCount: pushed,
      totalCount: batch.quantity,
      errorCode: dto.errorCode ?? ErrorCode.VOUCHER_PUSH_FAILED,
      error: dto.reason.slice(0, 300),
      via: 'lan',
    };
    if (pushed > 0) {
      await this.prisma.voucherBatch.update({
        where: { id: batch.id },
        data: { status: VoucherBatchStatus.PARTIAL_SUCCESS, generated: pushed, completedAt: new Date() },
      });
      await this.eventLog.partialSuccess(AuditAction.UPDATE, 'VoucherBatch', batch.id, meta);
    } else {
      await this.prisma.voucherBatch.update({
        where: { id: batch.id },
        data: { status: VoucherBatchStatus.FAILED },
      });
      await this.eventLog.emit({
        action: AuditAction.UPDATE,
        entityType: 'VoucherBatch',
        entityId: batch.id,
        outcome: EventOutcome.FAILED,
        metadata: meta,
      });
    }
    return { recorded: true };
  }

  private async completeBatch(batchId: string, generated: number) {
    await this.prisma.voucherBatch.update({
      where: { id: batchId },
      data: {
        status: VoucherBatchStatus.COMPLETED,
        generated,
        completedAt: new Date(),
      },
    });
  }

  /**
   * Par défaut, seuls les vouchers provisionnés sont retournés : un ancien client ne
   * reçoit jamais un ticket non enregistré sur le routeur comme s'il était prêt.
   * `includeUnprovisioned` (nouveau mobile / audit) les ajoute avec `provisioned: false`.
   */
  async list(
    routerId?: string,
    status?: VoucherStatus,
    batchId?: string,
    includeUnprovisioned = false,
  ) {
    const rows = await this.prisma.voucher.findMany({
      where: {
        ...(routerId ? { routerId } : {}),
        ...(status ? { status } : {}),
        ...(batchId ? { batchId } : {}),
        ...(includeUnprovisioned ? {} : PROVISIONED_WHERE),
      },
      select: VOUCHER_PUBLIC,
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return rows.map(toPublicVoucher);
  }

  // Point lookup for the counter-side "vérifier un ticket" flow — must not
  // depend on the `list()` `take: 500` cap, or old (but still valid) tickets
  // get falsely reported as unknown/fake.
  /**
   * Routeurs dont les tickets sont visibles depuis `routerId` : lui-même + tous
   * les co-membres d'un lien RADIUS ACTIF (tickets partagés / roaming). Permet à
   * la vérification et au lookup de reconnaître un code émis sur un routeur lié,
   * cohérent avec l'authz RADIUS (isIsolationOk). Hors lien : juste `routerId`.
   */
  private async linkedRouterIds(routerId: string): Promise<string[]> {
    const memberships = await this.prisma.routerLinkMember.findMany({
      where: {
        routerId,
        link: { authMode: RouterLinkAuthMode.RADIUS, status: RouterLinkStatus.ACTIVE },
      },
      select: { linkId: true },
    });
    if (memberships.length === 0) return [routerId];
    const peers = await this.prisma.routerLinkMember.findMany({
      where: { linkId: { in: memberships.map((m) => m.linkId) } },
      select: { routerId: true },
    });
    return [...new Set([routerId, ...peers.map((p) => p.routerId)])];
  }

  async lookupByCode(routerId: string, code: string) {
    const voucher = await this.prisma.voucher.findFirst({
      where: {
        routerId: { in: await this.linkedRouterIds(routerId) },
        code: { equals: code, mode: 'insensitive' },
      },
      select: {
        ...VOUCHER_PUBLIC,
        plan: {
          select: { id: true, name: true, priceXof: true, durationMinutes: true },
        },
      },
    });
    if (!voucher) {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.VOUCHER_NOT_FOUND, 'Ce code n\'a pas été émis pour ce routeur.');
    }
    // Ne jamais exposer `password` via ce lookup (role MEMBER) : la réimpression
    // du secret passe par le flux `reprint` journalisé (OWNER). L'appelant connaît
    // déjà le code, qui suffit à identifier le ticket.
    const { password: _password, ...rest } = voucher;
    return toPublicVoucher(rest);
  }

  async verifyVoucherForOperator(dto: VerifyVoucherDto) {
    // Tickets partagés : un code émis sur un routeur lié (même lien RADIUS actif)
    // est reconnu ici. Sans ça, verify filtrait sur le routeur exact → « code
    // inconnu » pour un ticket d'un routeur du groupe.
    const scopeRouterIds = dto.routerId
      ? await this.linkedRouterIds(dto.routerId)
      : undefined;
    const where: Prisma.VoucherWhereInput = {
      code: { equals: dto.ticket, mode: 'insensitive' },
      ...(scopeRouterIds ? { routerId: { in: scopeRouterIds } } : {}),
    };

    const ctx = getTenantContext();
    if (ctx?.tenantId) {
      where.router = { tenantId: ctx.tenantId };
    }

    const voucher = await this.prisma.voucher.findFirst({
      where,
      select: {
        ...VOUCHER_PUBLIC,
        plan: {
          select: { id: true, name: true, priceXof: true, durationMinutes: true },
        },
        router: { select: { id: true, identity: true, alias: true } },
        sessions: {
          select: {
            status: true,
            startedAt: true,
            lastSeenAt: true,
            terminatedAt: true,
            bytesIn: true,
            bytesOut: true,
            macAddress: true,
            ipAddress: true,
          },
          orderBy: { startedAt: 'desc' },
        },
      },
    });

    if (!voucher) {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.VOUCHER_NOT_FOUND, 'Code inconnu ou non attribué à ce routeur.');
    }

    const authMode = voucher.link?.authMode ?? null;
    const provisioned = isProvisioned({
      mikrotikId: voucher.mikrotikId,
      radiusDistributable: voucher.radiusDistributable,
      authMode,
    });
    const now = new Date();
    const expiresAt = computeExpiresAt(voucher.usedAt, voucher.plan.durationMinutes, voucher.expiresAt);
    const state = ticketState({ status: voucher.status, provisioned, expiresAt, now });
    // Un ticket dont la durée est écoulée n'est plus utilisable, même si son statut stocké est encore ACTIVE.
    const canLogin =
      provisioned &&
      state !== 'EXPIRED' &&
      (voucher.status === VoucherStatus.GENERATED ||
        voucher.status === VoucherStatus.ACTIVE);

    // Une session active prime sur l'historique ; sinon la plus récente.
    const sessionRow =
      voucher.sessions.find((s) => s.status === SessionStatus.ACTIVE) ??
      voucher.sessions[0] ??
      null;
    const session = sessionRow
      ? {
          status: sessionRow.status,
          startedAt: sessionRow.startedAt.toISOString(),
          lastSeenAt: sessionRow.lastSeenAt?.toISOString() ?? null,
          terminatedAt: sessionRow.terminatedAt?.toISOString() ?? null,
          bytesIn: sessionRow.bytesIn.toString(),
          bytesOut: sessionRow.bytesOut.toString(),
          macAddress: sessionRow.macAddress,
          ipAddress: sessionRow.ipAddress,
        }
      : null;

    return {
      source: 'SAAS' as const,
      code: voucher.code,
      status: voucher.status,
      canLogin,
      provisioned,
      state,
      serverNow: now.toISOString(),
      planName: voucher.plan.name,
      durationMinutes: voucher.plan.durationMinutes,
      durationSeconds: voucher.plan.durationMinutes * 60,
      priceXof: voucher.plan.priceXof,
      routerName: voucher.router?.alias ?? voucher.router?.identity ?? null,
      routerId: voucher.router?.id ?? null,
      createdAt: voucher.createdAt.toISOString(),
      usedAt: voucher.usedAt?.toISOString() ?? null,
      expiresAt: expiresAt?.toISOString() ?? null,
      session,
      message: !provisioned
        ? authMode === RouterLinkAuthMode.RADIUS
          ? 'Ce ticket n\'est pas encore distribuable — la liaison RADIUS n\'est pas entièrement activée.'
          : 'Ce ticket n\'a pas encore été enregistré sur le routeur.'
        : state === 'EXPIRED'
          ? 'Ticket expiré — connexion refusée.'
          : canLogin
            ? 'Ticket valide — connexion autorisée.'
            : `Ticket ${voucher.status.toLowerCase()} — connexion refusée.`,
    };
  }

  async listBatches(routerId?: string) {
    const batches = await this.prisma.voucherBatch.findMany({
      where: routerId ? { routerId } : {},
      select: {
        id: true,
        seq: true,
        planId: true,
        routerId: true,
        quantity: true,
        generated: true,
        status: true,
        createdAt: true,
        completedAt: true,
        plan: { select: { name: true, priceXof: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    if (!batches.length) return [];
    // Nombres réels (pas `generated`, simple compteur de workflow) : tickets en base,
    // tickets confirmés côté RouterOS, et parmi eux ceux encore à vendre (jamais
    // utilisés) — un lot sans ticket à vendre est épuisé et passe dans les archives.
    const batchIds = batches.map((b) => b.id);
    const [all, ready, sellable] = await Promise.all([
      this.prisma.voucher.groupBy({
        by: ['batchId'],
        where: { batchId: { in: batchIds } },
        _count: { _all: true },
      }),
      this.prisma.voucher.groupBy({
        by: ['batchId'],
        where: { batchId: { in: batchIds }, ...PROVISIONED_WHERE },
        _count: { _all: true },
      }),
      this.prisma.voucher.groupBy({
        by: ['batchId'],
        where: { batchId: { in: batchIds }, status: VoucherStatus.GENERATED, ...PROVISIONED_WHERE },
        _count: { _all: true },
      }),
    ]);
    const countOf = (rows: { batchId: string | null; _count: { _all: number } }[]) =>
      new Map(rows.map((r) => [r.batchId, r._count._all]));
    const allBy = countOf(all);
    const readyBy = countOf(ready);
    const sellableBy = countOf(sellable);
    return batches.map((b) => ({
      ...b,
      voucherCount: allBy.get(b.id) ?? 0,
      provisionedCount: readyBy.get(b.id) ?? 0,
      sellableCount: sellableBy.get(b.id) ?? 0,
    }));
  }

  async revoke(id: string, force = false) {
    const voucher = await this.prisma.voucher.findFirst({
      where: { id },
      select: {
        id: true,
        code: true,
        routerId: true,
        mikrotikId: true,
        status: true,
        router: { select: { mode: true } },
        sessions: {
          select: {
            mikrotikId: true,
            routerId: true,
            status: true,
            router: { select: { mode: true, deletedAt: true } },
          },
        },
      },
    });
    if (!voucher) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.VOUCHER_NOT_FOUND, 'Ticket introuvable.');
    if (voucher.status === VoucherStatus.REVOKED) {
      throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VOUCHER_ALREADY_REVOKED, 'Voucher déjà révoqué');
    }

    // Verrou logique atomique sur le statut : même mécanisme que la promotion
    // GENERATED→ACTIVE (sessions.service.ts). Si le client vient de se
    // connecter, ce UPDATE conditionnel ne touche aucune ligne (count 0) et
    // on refuse plutôt que de révoquer un ticket utilisé.
    const claim = await this.prisma.voucher.updateMany({
      where: { id, status: { not: VoucherStatus.ACTIVE } },
      data: { status: VoucherStatus.REVOKED, revokedAt: new Date() },
    });
    if (claim.count === 0) {
      if (force) return this.forceCut(voucher);
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.VOUCHER_ACTIVE_PROTECTED,
        'Ce ticket a déjà été activé — révocation refusée (un ticket déjà utilisé ne peut plus être annulé). Utilisez la coupure forcée.',
      );
    }

    // Remove from the router only over the tunnel (REMOTE). For LOCAL routers the
    // client removes it over the LAN; DB state stays authoritative regardless.
    let routerWarning: Prisma.InputJsonObject | null = null;
    if (voucher.mikrotikId && voucher.router.mode === ManagementMode.REMOTE) {
      try {
        await this.remote.run(voucher.routerId, (client) =>
          removeHotspotUserByName(client, voucher.code, voucher.mikrotikId as string),
        );
      } catch (err) {
        this.logger.warn({
          errorCode: 'VOUCHER_REVOKE_ROUTER_UNREACHABLE',
          voucherId: id,
          routerId: voucher.routerId,
          error: err instanceof Error ? err.message : String(err),
        });
        routerWarning = { ...describeFailure(err), errorCode: ErrorCode.VOUCHER_REVOKE_ROUTER_UNREACHABLE };
      }
    }

    if (routerWarning) await this.eventLog.warning(AuditAction.REVOKE, 'Voucher', id, { routerId: voucher.routerId, ...routerWarning });
    else await this.eventLog.success(AuditAction.REVOKE, 'Voucher', id, { routerId: voucher.routerId });
    return { revoked: true };
  }

  /**
   * Coupure forcée d'un ticket déjà ACTIVE (vol, partage). Le statut reste ACTIVE
   * pour ne pas retirer une vente déjà comptée des rapports ; `expiresAt = now`
   * le rend EXPIRED partout, et l'utilisateur + la session sont retirés du routeur
   * (REMOTE ; en LOCAL le mobile doit retirer l'utilisateur sur le LAN).
   */
  private async forceCut(voucher: {
    id: string;
    code: string;
    routerId: string;
    mikrotikId: string | null;
    router: { mode: ManagementMode };
    sessions: {
      mikrotikId: string | null;
      routerId: string;
      status: SessionStatus;
      router: { mode: ManagementMode; deletedAt: Date | null };
    }[];
  }) {
    const now = new Date();
    // Écrit avant les routeurs : sinon RADIUS réaccepte le client pendant la coupure.
    await this.prisma.voucher.updateMany({
      where: { id: voucher.id, status: VoucherStatus.ACTIVE },
      data: { expiresAt: now, revokedAt: now },
    });
    let routerWarning: Prisma.InputJsonObject | null = null;
    if (voucher.router.mode === ManagementMode.REMOTE) {
      // Le routeur d'origine ne compte que s'il porte l'utilisateur ou une session.
      const onOrigin =
        Boolean(voucher.mikrotikId) ||
        voucher.sessions.some((x) => x.routerId === voucher.routerId && x.status === SessionStatus.ACTIVE);
      const targets = new Set([
        ...(onOrigin ? [voucher.routerId] : []),
        // Un routeur local ou supprimé n'est pas pilotable : ce n'est pas un échec de coupure.
        ...voucher.sessions
          .filter(
            (x) =>
              x.status === SessionStatus.ACTIVE &&
              x.router.mode === ManagementMode.REMOTE &&
              !x.router.deletedAt,
          )
          .map((x) => x.routerId),
      ]);
      for (const routerId of targets) {
        try {
          await this.remote.run(routerId, (client) =>
            cutHotspotUser(client, voucher.code, routerId === voucher.routerId ? voucher.mikrotikId : null),
          );
        } catch (err) {
          this.logger.warn({
            errorCode: 'VOUCHER_REVOKE_ROUTER_UNREACHABLE',
            voucherId: voucher.id,
            routerId,
            error: err instanceof Error ? err.message : String(err),
          });
          routerWarning = { ...describeFailure(err), errorCode: ErrorCode.VOUCHER_REVOKE_ROUTER_UNREACHABLE };
        }
      }
    }
    await this.prisma.session.updateMany({
      where: { voucherId: voucher.id, status: SessionStatus.ACTIVE },
      data: { status: SessionStatus.TERMINATED, terminatedAt: now },
    });
    const meta = { routerId: voucher.routerId, forced: true, ...(routerWarning ?? {}) };
    if (routerWarning) await this.eventLog.warning(AuditAction.REVOKE, 'Voucher', voucher.id, meta);
    else await this.eventLog.success(AuditAction.REVOKE, 'Voucher', voucher.id, meta);
    return { revoked: true, forced: true, routerCleaned: !routerWarning };
  }

  /**
   * Permanent delete — GENERATED/REVOKED uniquement. Un voucher ACTIVE n'est
   * jamais supprimé, qu'un client soit connecté ou non : son revenu est déjà
   * compté dans les rapports (voir revenue.service.ts), le supprimer
   * détruirait cet historique. Voir le verrou logique ci-dessous, identique
   * à celui de revoke().
   */
  async remove(id: string) {
    const voucher = await this.prisma.voucher.findFirst({
      where: { id },
      select: {
        id: true,
        code: true,
        routerId: true,
        mikrotikId: true,
        router: { select: { mode: true } },
      },
    });
    if (!voucher) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.VOUCHER_NOT_FOUND, 'Ticket introuvable.');
    if ((await this.soldOnlineUnused([id])).has(id)) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.VOUCHER_ACTIVE_PROTECTED,
        "Ce ticket a été acheté en ligne et n'a pas encore servi — suppression refusée. Révoquez-le d'abord si vous voulez vraiment le retirer.",
      );
    }

    // Le UPDATE conditionnel réclame la ligne de façon atomique avant toute
    // suppression : si le statut est passé à ACTIVE entre-temps (client qui
    // vient de se connecter), `claim.count` vaut 0 et rien n'est jamais
    // supprimé — ni la Session, ni le Voucher, ni l'utilisateur RouterOS.
    const deleted = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.voucher.updateMany({
        where: { id, status: { not: VoucherStatus.ACTIVE } },
        data: { status: VoucherStatus.REVOKED, revokedAt: new Date() },
      });
      if (claim.count === 0) return false;
      await tx.session.deleteMany({ where: { voucherId: id } });
      await tx.voucher.delete({ where: { id } });
      return true;
    });
    if (!deleted) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.VOUCHER_ACTIVE_PROTECTED,
        'Ce ticket a déjà été activé — suppression refusée (conservé pour l\'historique des ventes, ou en cours d\'utilisation).',
      );
    }

    let routerWarning: Prisma.InputJsonObject | null = null;
    if (voucher.mikrotikId && voucher.router.mode === ManagementMode.REMOTE) {
      try {
        await this.remote.run(voucher.routerId, (client) =>
          removeHotspotUserByName(client, voucher.code, voucher.mikrotikId as string),
        );
      } catch (err) {
        this.logger.warn({
          errorCode: 'VOUCHER_DELETE_ROUTER_UNREACHABLE',
          voucherId: id,
          routerId: voucher.routerId,
          error: err instanceof Error ? err.message : String(err),
        });
        routerWarning = { ...describeFailure(err), errorCode: ErrorCode.VOUCHER_DELETE_ROUTER_UNREACHABLE };
      }
    }
    if (routerWarning) await this.eventLog.warning(AuditAction.DELETE, 'Voucher', id, { routerId: voucher.routerId, ...routerWarning });
    else await this.eventLog.success(AuditAction.DELETE, 'Voucher', id, { routerId: voucher.routerId });
    return { deleted: true };
  }

  /**
   * Répartition par statut d'un lot, calculée avant toute suppression — sert
   * à afficher trois compteurs distincts avant que l'opérateur confirme :
   * "X seront supprimés / Y déjà vendus conservés (historique) / Z clients
   * connectés maintenant, protégés".
   */
  async previewBatchDeletion(batchId: string): Promise<BatchDeletionPreview> {
    const batch = await this.prisma.voucherBatch.findFirst({ where: { id: batchId }, select: { id: true } });
    if (!batch) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.BATCH_NOT_FOUND, 'Lot introuvable.');
    return this.previewDeletion({ batchId });
  }

  /** Même calcul que previewBatchDeletion(), pour tous les tickets d'un routeur. */
  async previewRouterCleanup(routerId: string): Promise<Omit<BatchDeletionPreview, 'batchId'>> {
    const { batchId: _batchId, ...rest } = await this.previewDeletion({ routerId });
    return rest;
  }

  private async previewDeletion(where: { batchId?: string; routerId?: string }): Promise<BatchDeletionPreview> {
    const grouped = await this.prisma.voucher.groupBy({
      by: ['status'],
      where,
      _count: { _all: true },
    });
    const total = grouped.reduce((sum, g) => sum + g._count._all, 0);
    const totalActive = grouped.find((g) => g.status === VoucherStatus.ACTIVE)?._count._all ?? 0;
    // Session ouverte maintenant = client connecté. Un ACTIVE sans Session
    // ouverte a déjà été utilisé (revenu déjà compté) mais n'est plus
    // connecté — deux raisons différentes de ne jamais le supprimer.
    const connectedNow = await this.prisma.voucher.count({
      where: { ...where, status: VoucherStatus.ACTIVE, sessions: { some: { status: SessionStatus.ACTIVE } } },
    });
    return {
      batchId: where.batchId ?? null,
      total,
      eligible: total - totalActive,
      keptForHistory: totalActive - connectedNow,
      connectedNow,
    };
  }

  /**
   * Permanent delete of a batch and every eligible voucher (+ session) it
   * contains. Les vouchers ACTIVE (déjà vendus, connectés ou non) sont
   * toujours conservés, même si `previewBatchDeletion()` les comptait comme
   * protégés il y a un instant : le verrou logique est réévalué au commit.
   */
  async removeBatch(batchId: string): Promise<BulkDeletionResult> {
    const batch = await this.prisma.voucherBatch.findFirst({
      where: { id: batchId },
      select: { id: true },
    });
    if (!batch) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.BATCH_NOT_FOUND, 'Lot introuvable.');

    const result = await this.removeEligible({ batchId });
    await this.eventLog[result.protectedActive > 0 || result.routerCleanupFailed > 0 ? 'partialSuccess' : 'success'](
      AuditAction.DELETE,
      'VoucherBatch',
      batchId,
      { ...result },
    );
    return result;
  }

  /** "Nettoyer les tickets" — même règle que removeBatch(), à l'échelle d'un routeur. */
  async removeAllEligible(routerId: string): Promise<BulkDeletionResult> {
    const result = await this.removeEligible({ routerId });
    await this.eventLog[result.protectedActive > 0 || result.routerCleanupFailed > 0 ? 'partialSuccess' : 'success'](
      AuditAction.DELETE,
      'Router',
      routerId,
      { ...result },
    );
    return result;
  }

  private async removeEligible(scope: { batchId?: string; routerId?: string }): Promise<BulkDeletionResult> {
    const candidates = await this.prisma.voucher.findMany({
      where: scope,
      select: {
        id: true,
        status: true,
        code: true,
        batchId: true,
        mikrotikId: true,
        routerId: true,
        router: { select: { mode: true } },
        sessions: { select: { status: true } },
      },
    });
    const analyzed = candidates.length;
    const sold = await this.soldOnlineUnused(candidates.map((v) => v.id));
    const eligibleIds = candidates
      .filter((v) => v.status !== VoucherStatus.ACTIVE && !sold.has(v.id))
      .map((v) => v.id);

    const deletedIds = await this.prisma.$transaction(async (tx) => {
      if (!eligibleIds.length) return [] as string[];
      // Réclame chaque ligne éligible avant de la supprimer, sous la même
      // garantie que remove()/revoke() : un voucher promu ACTIVE entre le
      // snapshot `candidates` et ce commit n'est jamais réclamé.
      await tx.voucher.updateMany({
        where: { id: { in: eligibleIds }, status: { not: VoucherStatus.ACTIVE } },
        data: { status: VoucherStatus.REVOKED, revokedAt: new Date() },
      });
      const claimed = await tx.voucher.findMany({
        where: { id: { in: eligibleIds }, status: VoucherStatus.REVOKED },
        select: { id: true },
      });
      const ids = claimed.map((v) => v.id);
      await tx.session.deleteMany({ where: { voucherId: { in: ids } } });
      await tx.voucher.deleteMany({ where: { id: { in: ids } } });

      const affectedBatchIds = [
        ...new Set(
          candidates
            .filter((v) => v.batchId && ids.includes(v.id))
            .map((v) => v.batchId as string),
        ),
      ];
      for (const bId of affectedBatchIds) {
        const remaining = await tx.voucher.count({ where: { batchId: bId } });
        if (remaining === 0) await tx.voucherBatch.delete({ where: { id: bId } });
      }
      return ids;
    });

    const deleted = new Set(deletedIds);
    let routerCleanupFailed = 0;
    for (const v of candidates) {
      if (!deleted.has(v.id)) continue;
      if (v.mikrotikId && v.router.mode === ManagementMode.REMOTE) {
        try {
          await this.remote.run(v.routerId, (client) =>
            removeHotspotUserByName(client, v.code, v.mikrotikId as string),
          );
        } catch (err) {
          routerCleanupFailed += 1;
          this.logger.warn({
            errorCode: 'VOUCHER_BULK_DELETE_ROUTER_UNREACHABLE',
            voucherId: v.id,
            routerId: v.routerId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    // Parmi les protégés (status ACTIVE, jamais réclamés ci-dessus) : ceux
    // avec une Session encore ouverte sont connectés maintenant, les autres
    // sont juste déjà vendus (revenu déjà compté, conservés pour l'historique).
    let connectedNow = 0;
    for (const v of candidates) {
      if (deleted.has(v.id)) continue;
      if (v.sessions.some((s) => s.status === SessionStatus.ACTIVE)) connectedNow += 1;
    }
    const protectedActive = analyzed - deleted.size;

    return {
      analyzed,
      deleted: deleted.size,
      protectedActive,
      connectedNow,
      keptForHistory: protectedActive - connectedNow,
      routerCleanupFailed,
    };
  }

  /**
   * Tickets payés en ligne que leur acheteur n'a pas encore utilisés : déjà
   * vendus, ils sont protégés du nettoyage comme un ticket activé.
   */
  private async soldOnlineUnused(voucherIds: string[]): Promise<Set<string>> {
    if (!voucherIds.length) return new Set();
    const orders = await this.prisma.ticketOrder.findMany({
      where: { voucherId: { in: voucherIds } },
      select: { voucherId: true },
    });
    const soldIds = orders.map((o) => o.voucherId).filter((id): id is string => id !== null);
    if (!soldIds.length) return new Set();
    const unused = await this.prisma.voucher.findMany({
      where: { id: { in: soldIds }, status: VoucherStatus.GENERATED },
      select: { id: true },
    });
    return new Set(unused.map((v) => v.id));
  }

  private async uniqueCodes(
    quantity: number,
    opts: CodeFormatOptions,
  ): Promise<string[]> {
    const set = new Set<string>();
    while (set.size < quantity) set.add(this.genCode(opts));
    let codes = [...set];

    const existing = await this.prisma.voucher.findMany({
      where: { code: { in: codes } },
      select: { code: true },
    });
    if (existing.length) {
      const taken = new Set(existing.map((v) => v.code));
      codes = codes.filter((c) => !taken.has(c));
      while (codes.length < quantity) {
        const c = this.genCode(opts);
        if (!taken.has(c) && !codes.includes(c)) codes.push(c);
      }
    }
    return codes;
  }

  private genCode(opts: CodeFormatOptions): string {
    const alphabet = opts.codeFormat === 'NUMERIC' ? NUMERIC : ALPHANUMERIC;
    // Plans créés avant le plancher d'entropie : jamais de code plus court que le minimum.
    const length = Math.max(opts.codeLength || 8, MIN_CODE_LENGTH[opts.codeFormat]);
    // Rejection sampling : on écarte les octets ≥ au plus grand multiple de
    // alphabet.length ≤ 256 pour supprimer le biais de modulo (entropie uniforme).
    const n = alphabet.length;
    const limit = Math.floor(256 / n) * n;
    let s = '';
    while (s.length < length) {
      const b = randomBytes(length - s.length + 8);
      for (let i = 0; i < b.length && s.length < length; i += 1) {
        if (b[i] < limit) s += alphabet[b[i] % n];
      }
    }
    return (opts.codePrefix || '') + s;
  }
}
