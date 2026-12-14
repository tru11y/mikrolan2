// DOIT rester le tout premier import : pose RADIUS_ENABLED + RADIUS_INTERNAL_TOKEN
// avant que le require de src/app.module n'évalue ConfigModule.forRoot.
import { RADIUS_TEST_TOKEN } from '../helpers/radius-authz-env';
import request from 'supertest';
import {
  RemotePeerStatus,
  RouterLinkAuthMode,
  RouterLinkStatus,
  SessionStatus,
  VoucherStatus,
} from '@prisma/client';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createOnboardingTestApp } from '../helpers/onboarding-app.helper';
import { signupUser } from '../helpers/auth.helper';
import { PrismaService } from '../../src/prisma/prisma.service';

/**
 * E2E du flux d'autorisation RADIUS (POST /api/internal/radius/authorize),
 * Postgres testcontainers réel + HTTP réel. Verrouille une chaîne de bugs réels
 * d'intégration/config qui n'étaient PAS attrapés par les tests unitaires :
 *
 *  1. Garde RadiusInternalGuard : sans X-Radius-Token → 403 ; avec le bon → traité.
 *  2. Réponse PLATE (@NoEnvelope) : clés control:/reply:* à la racine du JSON,
 *     PAS d'enveloppe {success,data} (ce bug cassait le parsing rlm_rest → reject
 *     systématique).
 *  3. Champs vides rlm_rest : Calling-Station-Id:"" / NAS-Identifier:"" ne doivent
 *     PAS tomber en too_small (400) → traités comme absents.
 *  4. Roaming / isolation : voucher émis sur routeur A accepté depuis routeur B
 *     co-membre READY du même lien RADIUS actif ; rejeté si le NAS n'est pas membre
 *     (hors lien / cross-tenant) ; rejeté si le membre du NAS est PENDING.
 *  5. Statut / quota / expiration : code inconnu, REVOKED/EXPIRED/USED, quota épuisé.
 *
 * Seules les frontières réseau (RouterOS, spool clients.conf) sont mockées via
 * createOnboardingTestApp. Tout le reste (garde, pipe Zod, service, isolation
 * tenant, persistance) tourne pour de vrai ; les données sont semées via Prisma.
 */
const AUTHORIZE_PATH = '/api/internal/radius/authorize';

// IPs de tunnel distinctes : resolveNas ne fait confiance qu'au RemotePeer.wgIp
// (l'IP source authentifiée par FreeRADIUS), jamais à Router.localAddress.
const IP_A = '10.80.1.11';
const IP_B = '10.80.2.22';
const IP_HORS_LIEN = '10.80.3.33';
const IP_CROSS_TENANT = '10.80.4.44';
const IP_PENDING = '10.80.5.55';

interface Seeded {
  tenantId: string;
  routerAId: string;
  routerBId: string;
  routerHorsLienId: string;
  routerPendingId: string;
  linkId: string;
  planId: string;
  acceptCode: string;
  revokedCode: string;
  expiredCode: string;
  usedCode: string;
  quotaCode: string;
}

describe('Autorisation RADIUS — authorize (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let seed: Seeded;

  const authorize = (body: Record<string, unknown>, token = RADIUS_TEST_TOKEN) => {
    const req = request(app.getHttpServer()).post(AUTHORIZE_PATH);
    if (token !== undefined) req.set('X-Radius-Token', token);
    return req.send(body);
  };

  beforeAll(async () => {
    const built = await createOnboardingTestApp();
    app = built.app;
    prisma = app.get(PrismaService);
    seed = await seedScenario(app, prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  // ─── 1. Garde (loopback + secret partagé) ──────────────────────────────
  describe('garde RadiusInternalGuard', () => {
    it('refuse (403) une requête sans X-Radius-Token', async () => {
      const res = await request(app.getHttpServer())
        .post(AUTHORIZE_PATH)
        .send({ 'User-Name': seed.acceptCode, 'NAS-IP-Address': IP_A });
      expect(res.status).toBe(403);
    });

    it('refuse (403) un X-Radius-Token invalide', async () => {
      const res = await authorize(
        { 'User-Name': seed.acceptCode, 'NAS-IP-Address': IP_A },
        'mauvais-secret',
      );
      expect(res.status).toBe(403);
    });

    it('traite la requête (200) avec le bon X-Radius-Token', async () => {
      const res = await authorize({ 'User-Name': seed.acceptCode, 'NAS-IP-Address': IP_A });
      expect(res.status).toBe(200);
    });
  });

  // ─── 2. Réponse PLATE (@NoEnvelope) ────────────────────────────────────
  it('renvoie un Accept à plat (clés control:/reply:* à la racine, sans enveloppe)', async () => {
    const res = await authorize({ 'User-Name': seed.acceptCode, 'NAS-IP-Address': IP_A });
    expect(res.status).toBe(200);
    // Clé de contrôle directement à la racine — ce que rlm_rest attend.
    expect(res.body['control:Auth-Type']).toBe('Accept');
    expect(typeof res.body['reply:Session-Timeout']).toBe('number');
    expect(res.body['reply:Acct-Interim-Interval']).toBeGreaterThan(0);
    // AUCUNE enveloppe d'intercepteur global.
    expect(res.body).not.toHaveProperty('success');
    expect(res.body).not.toHaveProperty('data');
  });

  it('renvoie un Reject à plat (control:Auth-Type=Reject + reply:Reply-Message)', async () => {
    const res = await authorize({ 'User-Name': 'CODE-INEXISTANT', 'NAS-IP-Address': IP_A });
    expect(res.status).toBe(200);
    expect(res.body['control:Auth-Type']).toBe('Reject');
    expect(typeof res.body['reply:Reply-Message']).toBe('string');
    expect(res.body).not.toHaveProperty('success');
  });

  // ─── 3. Champs vides rlm_rest ──────────────────────────────────────────
  it('accepte un body avec Calling-Station-Id:"" et NAS-Identifier:"" (pas de too_small)', async () => {
    const res = await authorize({
      'User-Name': seed.acceptCode,
      'NAS-IP-Address': IP_A,
      'Calling-Station-Id': '',
      'NAS-Identifier': '',
      'Framed-IP-Address': '',
    });
    expect(res.status).toBe(200);
    expect(res.body['control:Auth-Type']).toBe('Accept');
  });

  it('accepte les attributs encapsulés en tableau à un élément (forme rlm_rest)', async () => {
    const res = await authorize({
      'User-Name': [seed.acceptCode],
      'NAS-IP-Address': [IP_A],
      'Calling-Station-Id': [''],
    });
    expect(res.status).toBe(200);
    expect(res.body['control:Auth-Type']).toBe('Accept');
  });

  // ─── 4. Roaming / isolation ────────────────────────────────────────────
  describe('roaming et isolation', () => {
    it('ACCEPTE un voucher du routeur A depuis le routeur B (co-membre READY du lien)', async () => {
      const res = await authorize({ 'User-Name': seed.acceptCode, 'NAS-IP-Address': IP_B });
      expect(res.status).toBe(200);
      expect(res.body['control:Auth-Type']).toBe('Accept');
    });

    it('REJETTE si le NAS n\'est pas membre du lien (même tenant, hors lien)', async () => {
      const res = await authorize({ 'User-Name': seed.acceptCode, 'NAS-IP-Address': IP_HORS_LIEN });
      expect(res.status).toBe(200);
      expect(res.body['control:Auth-Type']).toBe('Reject');
    });

    it('REJETTE une injection de NAS-IP-Address dupliqué via un champ antérieur (regression audit-p2 radius-inject)', async () => {
      // Charge DISCRIMINANTE : la 1re NAS-IP est inconnue (rejetterait seule),
      // la 2e (injectée via Calling-Station-Id) est IP_A, un NAS VALIDE qui
      // ACCEPTERAIT. Sans garde, JSON.parse last-wins garde IP_A → Accept (faille).
      // Avec la garde (parse strict + re-sérialisation), la clé dupliquée rend le
      // corps invalide → Zod rejette → jamais d'Accept. Ce cas échoue si la garde
      // est un no-op (ex. octets bruts re-parsés par Fastify).
      const injected = `{"User-Name":"${seed.acceptCode}","NAS-IP-Address":"203.0.113.9","Calling-Station-Id":"x","NAS-IP-Address":"${IP_A}"}`;
      const res = await request(app.getHttpServer())
        .post(AUTHORIZE_PATH)
        .set('X-Radius-Token', RADIUS_TEST_TOKEN)
        .set('Content-Type', 'application/json')
        .send(injected);
      expect(res.body['control:Auth-Type']).not.toBe('Accept');
    });

    it('REJETTE un NAS cross-tenant (NAS inconnu du tenant du voucher)', async () => {
      const res = await authorize({ 'User-Name': seed.acceptCode, 'NAS-IP-Address': IP_CROSS_TENANT });
      expect(res.status).toBe(200);
      expect(res.body['control:Auth-Type']).toBe('Reject');
    });

    it('REJETTE si le membre du NAS est PENDING (radiusReadyAt null)', async () => {
      const res = await authorize({ 'User-Name': seed.acceptCode, 'NAS-IP-Address': IP_PENDING });
      expect(res.status).toBe(200);
      expect(res.body['control:Auth-Type']).toBe('Reject');
    });

    it('REJETTE (NAS inconnu) une IP source non rattachée à aucun routeur', async () => {
      const res = await authorize({ 'User-Name': seed.acceptCode, 'NAS-IP-Address': '203.0.113.9' });
      expect(res.status).toBe(200);
      expect(res.body['control:Auth-Type']).toBe('Reject');
    });
  });

  // ─── 5. Statut / quota / expiration ────────────────────────────────────
  describe('statut, quota, expiration', () => {
    it('REJETTE un code inconnu', async () => {
      const res = await authorize({ 'User-Name': 'INCONNU-XYZ', 'NAS-IP-Address': IP_A });
      expect(res.body['control:Auth-Type']).toBe('Reject');
    });

    it('REJETTE un voucher REVOKED', async () => {
      const res = await authorize({ 'User-Name': seed.revokedCode, 'NAS-IP-Address': IP_A });
      expect(res.body['control:Auth-Type']).toBe('Reject');
    });

    it('REJETTE un voucher EXPIRED (statut)', async () => {
      const res = await authorize({ 'User-Name': seed.expiredCode, 'NAS-IP-Address': IP_A });
      expect(res.body['control:Auth-Type']).toBe('Reject');
    });

    it('REJETTE un voucher USED', async () => {
      const res = await authorize({ 'User-Name': seed.usedCode, 'NAS-IP-Address': IP_A });
      expect(res.body['control:Auth-Type']).toBe('Reject');
    });

    it('REJETTE un voucher dont le quota est épuisé', async () => {
      const res = await authorize({ 'User-Name': seed.quotaCode, 'NAS-IP-Address': IP_A });
      expect(res.body['control:Auth-Type']).toBe('Reject');
      expect(res.body['reply:Reply-Message']).toMatch(/[Qq]uota/);
    });
  });
});

/**
 * Sème un tenant RADIUS complet via Prisma :
 *  - lien RADIUS ACTIF avec 3 membres : A (READY), B (READY), PENDING (readyAt null)
 *  - un routeur hors lien (même tenant) et un routeur d'un AUTRE tenant
 *  - un plan illimité en data (pour isoler l'accept des cas quota)
 *  - vouchers : accept, revoked, expired, used, quota (plan borné + session saturée)
 */
async function seedScenario(
  app: NestFastifyApplication,
  prisma: PrismaService,
): Promise<Seeded> {
  const stamp = Date.now();
  const owner = await signupUser(app, {
    tenantName: `Radius Authz ${stamp}`,
    email: `radius-authz-${stamp}@e2e.local`,
  });
  const user = await prisma.user.findUniqueOrThrow({ where: { email: owner.email } });
  const tenantId = user.tenantId;

  // Tenant distinct pour le cas cross-tenant.
  const other = await signupUser(app, {
    tenantName: `Radius Other ${stamp}`,
    email: `radius-other-${stamp}@e2e.local`,
  });
  const otherUser = await prisma.user.findUniqueOrThrow({ where: { email: other.email } });
  const otherTenantId = otherUser.tenantId;

  let peerSeq = 0;
  const mkRouter = async (tid: string, identity: string, ip: string) => {
    const router = await prisma.router.create({
      data: { tenantId: tid, identity, localAddress: `${ip}:8728` },
    });
    peerSeq += 1;
    await prisma.remotePeer.create({
      data: {
        routerId: router.id,
        tenantId: tid,
        wgPublicKey: `pk-${identity}`,
        wgIp: ip,
        allocatedPort: 31000 + (Date.now() % 20000) + peerSeq,
        serverPublicKey: 'srv',
        endpoint: 'vps:51820',
        // resolveNas ne filtre pas le statut. REVOKED et non ACTIVE : la base e2e
        // est partagée, et un peer ACTIVE sans handshake déclencherait l'alerte
        // « WireGuard stale » d'une autre suite (ops-health).
        status: RemotePeerStatus.REVOKED,
      },
    });
    return router;
  };

  const routerA = await mkRouter(tenantId, `nas-a-${stamp}`, IP_A);
  const routerB = await mkRouter(tenantId, `nas-b-${stamp}`, IP_B);
  const routerHorsLien = await mkRouter(tenantId, `nas-hl-${stamp}`, IP_HORS_LIEN);
  const routerPending = await mkRouter(tenantId, `nas-pending-${stamp}`, IP_PENDING);
  await mkRouter(otherTenantId, `nas-other-${stamp}`, IP_CROSS_TENANT);

  const link = await prisma.routerLink.create({
    data: {
      tenantId,
      name: `Lien ${stamp}`,
      slug: `lien-${stamp}`,
      status: RouterLinkStatus.ACTIVE,
      authMode: RouterLinkAuthMode.RADIUS,
    },
  });

  const now = new Date();
  await prisma.routerLinkMember.createMany({
    data: [
      { linkId: link.id, routerId: routerA.id, tenantId, radiusReadyAt: now },
      { linkId: link.id, routerId: routerB.id, tenantId, radiusReadyAt: now },
      { linkId: link.id, routerId: routerPending.id, tenantId, radiusReadyAt: null },
    ],
  });

  // Plan illimité en data (dataLimitMb null) pour les accepts hors cas quota.
  const plan = await prisma.plan.create({
    data: {
      tenantId,
      routerId: routerA.id,
      name: '1 jour',
      slug: `1j-${stamp}`,
      durationMinutes: 1440,
      sharedUsers: 1,
      priceXof: 300,
      uploadKbps: 2048,
      downloadKbps: 4096,
      dataLimitMb: null,
    },
  });

  // Plan borné pour le cas quota (10 Mo).
  const quotaPlan = await prisma.plan.create({
    data: {
      tenantId,
      routerId: routerA.id,
      name: 'quota 10Mo',
      slug: `q-${stamp}`,
      durationMinutes: 1440,
      sharedUsers: 1,
      priceXof: 100,
      dataLimitMb: 10,
    },
  });

  // Voucher RADIUS : rattaché au lien, émis depuis le routeur A, distribuable.
  const mkVoucher = (
    code: string,
    status: VoucherStatus,
    opts: { planId?: string; usedAt?: Date; emitRouterId?: string } = {},
  ) =>
    prisma.voucher.create({
      data: {
        tenantId,
        planId: opts.planId ?? plan.id,
        routerId: opts.emitRouterId ?? routerA.id,
        linkId: link.id,
        code,
        password: 'pw',
        radiusDistributable: true,
        status,
        usedAt: opts.usedAt ?? null,
      },
    });

  const acceptCode = `OK${stamp}`;
  const revokedCode = `RV${stamp}`;
  const expiredCode = `EX${stamp}`;
  const usedCode = `US${stamp}`;
  const quotaCode = `QT${stamp}`;

  await mkVoucher(acceptCode, VoucherStatus.GENERATED);
  await mkVoucher(revokedCode, VoucherStatus.REVOKED);
  await mkVoucher(expiredCode, VoucherStatus.EXPIRED);
  await mkVoucher(usedCode, VoucherStatus.USED);
  const quotaVoucher = await mkVoucher(quotaCode, VoucherStatus.ACTIVE, {
    planId: quotaPlan.id,
    usedAt: now,
  });

  // Session saturant le quota de 10 Mo (bytesIn + bytesOut > 10 Mo).
  await prisma.session.create({
    data: {
      tenantId,
      voucherId: quotaVoucher.id,
      routerId: routerA.id,
      status: SessionStatus.ACTIVE,
      bytesIn: 8n * 1024n * 1024n,
      bytesOut: 8n * 1024n * 1024n,
    },
  });

  return {
    tenantId,
    routerAId: routerA.id,
    routerBId: routerB.id,
    routerHorsLienId: routerHorsLien.id,
    routerPendingId: routerPending.id,
    linkId: link.id,
    planId: plan.id,
    acceptCode,
    revokedCode,
    expiredCode,
    usedCode,
    quotaCode,
  };
}
