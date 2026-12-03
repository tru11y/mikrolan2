import request from 'supertest';
import * as argon2 from 'argon2';
import {
  ManagementMode,
  RouterLinkAuthMode,
  UserRole,
  UserStatus,
  VoucherStatus,
} from '@prisma/client';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  createOnboardingTestApp,
  type OnboardingFakes,
} from '../helpers/onboarding-app.helper';
import { signupUser, loginUser } from '../helpers/auth.helper';
import { PrismaService } from '../../src/prisma/prisma.service';

const ARGON = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
} as const;

const VERIFY_PATH = '/api/ticket-verification/verify';

/**
 * E2E onboarding critique (Postgres testcontainers réel, HTTP réel). Couvre le
 * parcours bout-en-bout « routeur REMOTE créé → lien RADIUS activé → voucher
 * distribuable → ticket VALID », et le chemin fail-closed « push clients.conf
 * échoue → voucher NON distribuable → ticket indisponible ».
 *
 * Seules les frontières réseau (session RouterOS, spool clients.conf) sont
 * mockées (cf. onboarding-app.helper) : la cohérence vérifiée est l'état DB
 * observable (radiusReadyAt, radiusDistributable) et le résultat réel de la
 * vérification de ticket via son endpoint protégé.
 */
interface OnboardingTenant {
  tenantId: string;
  adminId: string;
  adminToken: string;
  routerId: string;
  linkId: string;
  voucherId: string;
  voucherCode: string;
  verifierEmail: string;
  verifierPassword: string;
  verifierToken: string;
}

describe('Onboarding RADIUS (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let fakes: OnboardingFakes;

  beforeAll(async () => {
    const built = await createOnboardingTestApp();
    app = built.app;
    fakes = built.fakes;
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    // Réinitialise les doubles à leur comportement nominal (succès) entre tests.
    fakes.remoteRun.mockReset().mockResolvedValue(true);
    fakes.clientsSync.mockReset().mockResolvedValue(1);
  });

  /**
   * Prépare un tenant complet prêt pour l'activation : ADMIN + routeur REMOTE +
   * lien RADIUS (via l'endpoint réel) + un voucher GENERATED rattaché au lien
   * (non distribuable) + un TICKET_VERIFIER assigné au routeur.
   */
  async function provisionTenant(label: string): Promise<OnboardingTenant> {
    const owner = await signupUser(app, {
      tenantName: label,
      email: `${label}-${Date.now()}@e2e.local`,
    });
    const adminUser = await prisma.user.findUniqueOrThrow({
      where: { email: owner.email },
    });
    const { accessToken: adminToken } = await loginUser(
      app,
      owner.email,
      owner.password,
    );

    // Routeur REMOTE : seul mode autorisé dans un lien RADIUS (le VPS n'est
    // joignable que via le tunnel). credEncrypted présent par réalisme.
    const router = await prisma.router.create({
      data: {
        tenantId: adminUser.tenantId,
        identity: `${label}-nas-${Date.now()}`,
        mode: ManagementMode.REMOTE,
        credEncrypted: 'enc:fake-creds',
      },
    });

    // Lien RADIUS créé via l'endpoint ADMIN réel (status ACTIVE par défaut).
    const linkRes = await request(app.getHttpServer())
      .post('/api/router-links')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: `${label} link`,
        authMode: RouterLinkAuthMode.RADIUS,
        routerIds: [router.id],
      })
      .expect(201);
    const linkId = (linkRes.body.data as { id: string }).id;

    // Voucher du lien, provisionné côté « émission » mais pas encore
    // distribuable (radiusDistributable=false) tant que l'activation n'a pas
    // confirmé tous les NAS.
    const voucherCode = `ONB-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const plan = await prisma.plan.create({
      data: {
        tenantId: adminUser.tenantId,
        routerId: router.id,
        name: '1H',
        slug: `${label}-1h`,
        durationMinutes: 60,
        sharedUsers: 1,
        priceXof: 500,
      },
    });
    const voucher = await prisma.voucher.create({
      data: {
        tenantId: adminUser.tenantId,
        planId: plan.id,
        routerId: router.id,
        linkId,
        code: voucherCode,
        password: 'secret-pw-DO-NOT-LEAK',
        status: VoucherStatus.GENERATED,
        mikrotikId: '',
        radiusDistributable: false,
      },
    });

    // TICKET_VERIFIER assigné au routeur (rôle plateforme, posé en DB comme
    // dans l'e2e de vérification existant ; loginUser utilise la vraie route).
    const verifierPassword = 'VerifPass123!';
    const verifierEmail = `ver-${label}-${Date.now()}@e2e.local`;
    const verifier = await prisma.user.create({
      data: {
        tenantId: adminUser.tenantId,
        email: verifierEmail,
        passwordHash: await argon2.hash(verifierPassword, ARGON),
        role: UserRole.TICKET_VERIFIER,
        status: UserStatus.ACTIVE,
      },
    });
    await prisma.ticketVerifierAssignment.create({
      data: {
        userId: verifier.id,
        tenantId: adminUser.tenantId,
        routerId: router.id,
        assignedById: adminUser.id,
      },
    });
    const { accessToken: verifierToken } = await loginUser(
      app,
      verifierEmail,
      verifierPassword,
    );

    return {
      tenantId: adminUser.tenantId,
      adminId: adminUser.id,
      adminToken,
      routerId: router.id,
      linkId,
      voucherId: voucher.id,
      voucherCode,
      verifierEmail,
      verifierPassword,
      verifierToken,
    };
  }

  const activate = (t: OnboardingTenant) =>
    request(app.getHttpServer())
      .post(`/api/router-links/${t.linkId}/activate`)
      .set('Authorization', `Bearer ${t.adminToken}`);

  const verify = (t: OnboardingTenant) =>
    request(app.getHttpServer())
      .post(VERIFY_PATH)
      .set('Authorization', `Bearer ${t.verifierToken}`)
      .send({ ticketCode: t.voucherCode });

  describe('parcours nominal : routeur → activation RADIUS → voucher distribuable → ticket VALID', () => {
    it('avant activation, le ticket RADIUS non distribuable est TEMPORARILY_UNAVAILABLE', async () => {
      const t = await provisionTenant('happy-pre');
      const res = await verify(t).expect(200);
      expect(res.body.data.status).toBe('TEMPORARILY_UNAVAILABLE');
      expect(res.body.data.recommendedAction).toBe('RETRY_LATER');
    });

    it('activation : tous les NAS prêts → voucher distribuable → ticket VALID', async () => {
      const t = await provisionTenant('happy');

      const res = await activate(t).expect(200);
      expect(res.body.data).toEqual({ total: 1, ready: 1 });

      // État DB : le membre est confirmé, le voucher devient distribuable.
      const member = await prisma.routerLinkMember.findFirstOrThrow({
        where: { linkId: t.linkId, routerId: t.routerId },
      });
      expect(member.radiusReadyAt).not.toBeNull();
      const voucher = await prisma.voucher.findUniqueOrThrow({
        where: { id: t.voucherId },
      });
      expect(voucher.radiusDistributable).toBe(true);

      // Le spool clients.conf a bien été poussé et le NAS enrôlé côté RouterOS.
      expect(fakes.clientsSync).toHaveBeenCalledTimes(1);
      expect(fakes.remoteRun).toHaveBeenCalledTimes(1);

      // Bout-en-bout : la vérification du ticket réussit depuis le NAS du lien.
      const verifyRes = await verify(t).expect(200);
      expect(verifyRes.body.data.status).toBe('VALID');
      expect(verifyRes.body.data.recommendedAction).toBe('ALLOW_CUSTOMER');
      expect(verifyRes.body.data.ticket).toEqual(
        expect.objectContaining({ planName: '1H', durationMinutes: 60 }),
      );
    });
  });

  describe('fail-closed : push clients.conf échoue → voucher NON distribuable', () => {
    it("l'activation reste 200 mais le voucher ne devient pas distribuable, et le ticket reste indisponible", async () => {
      const t = await provisionTenant('failclosed');
      // Le spool clients.conf échoue : les NAS restent inconnus de FreeRADIUS.
      fakes.clientsSync.mockRejectedValue(new Error('spool write failed'));

      const res = await activate(t).expect(200);
      // Le membre est tout de même confirmé côté routeur (use-radius posé)…
      expect(res.body.data).toEqual({ total: 1, ready: 1 });
      const member = await prisma.routerLinkMember.findFirstOrThrow({
        where: { linkId: t.linkId, routerId: t.routerId },
      });
      expect(member.radiusReadyAt).not.toBeNull();

      // …mais fail-closed : le voucher N'EST PAS rendu distribuable.
      const voucher = await prisma.voucher.findUniqueOrThrow({
        where: { id: t.voucherId },
      });
      expect(voucher.radiusDistributable).toBe(false);
      expect(fakes.clientsSync).toHaveBeenCalledTimes(1);

      // Conséquence observable : le vendeur ne peut pas valider le ticket.
      const verifyRes = await verify(t).expect(200);
      expect(verifyRes.body.data.status).toBe('TEMPORARILY_UNAVAILABLE');
      expect(verifyRes.body.data.recommendedAction).toBe('RETRY_LATER');
    });

    it('un resync réussi ultérieur rétablit la distribuabilité et rend le ticket VALID', async () => {
      const t = await provisionTenant('resync');
      fakes.clientsSync.mockRejectedValueOnce(new Error('spool write failed'));

      // 1re activation : push KO → non distribuable.
      await activate(t).expect(200);
      let voucher = await prisma.voucher.findUniqueOrThrow({
        where: { id: t.voucherId },
      });
      expect(voucher.radiusDistributable).toBe(false);

      // 2e activation : push OK (mock nominal) → distribuable, ticket VALID.
      const res = await activate(t).expect(200);
      expect(res.body.data).toEqual({ total: 1, ready: 1 });
      voucher = await prisma.voucher.findUniqueOrThrow({
        where: { id: t.voucherId },
      });
      expect(voucher.radiusDistributable).toBe(true);

      const verifyRes = await verify(t).expect(200);
      expect(verifyRes.body.data.status).toBe('VALID');
    });
  });
});
