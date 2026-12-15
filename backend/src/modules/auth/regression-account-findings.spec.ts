/**
 * Non-régression des constats d'audit sur la suppression de compte,
 * l'inscription et les connexions OAuth (branche fix/account-auth-findings).
 */
import { HttpStatus } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AuditAction, Prisma, UserRole, UserStatus } from '@prisma/client';
import * as argon2 from 'argon2';
import appleSignin from 'apple-signin-auth';
import { OAuth2Client } from 'google-auth-library';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { accessRevokedKey } from '../../common/guards/access-revocation';
import { LEGAL_VERSIONS } from '../legal/legal.versions';

jest.mock('apple-signin-auth', () => ({ __esModule: true, default: { verifyIdToken: jest.fn() } }));
jest.mock('google-auth-library', () => {
  const verifyIdToken = jest.fn();
  return { OAuth2Client: jest.fn(() => ({ verifyIdToken })) };
});

const PASSWORD = 'P@ssw0rd123!';
const LEGAL = {
  termsVersion: LEGAL_VERSIONS.terms,
  privacyVersion: LEGAL_VERSIONS.privacy,
  regulatoryAttestation: true,
} as const;

function p2002(target: unknown): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '5.22.0',
    meta: { target },
  });
}

function build(opts: { mfaValidCode?: string } = {}) {
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    tenant: { create: jest.fn().mockResolvedValue({ id: 't-new' }) },
    refreshToken: { updateMany: jest.fn().mockResolvedValue({}) },
    ticketVerifierAssignment: { delete: jest.fn().mockResolvedValue({}) },
    emailVerificationCode: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({}),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: typeof prisma) => unknown)(prisma) : Promise.resolve(arg),
  );
  const tokens = {
    issueTokens: jest.fn().mockResolvedValue({ accessToken: 'at', refreshToken: 'rt', expiresIn: 900 }),
  };
  const mfa = {
    assertLogin: jest.fn((user: { totpEnabledAt: Date | null }, code?: string) => {
      if (!user.totpEnabledAt) return;
      if (!code) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_MFA_REQUIRED, 'Code requis.');
      if (code !== opts.mfaValidCode) {
        throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_MFA_INVALID, 'Code invalide.');
      }
    }),
  };
  const throttle = {
    isIpLocked: jest.fn().mockResolvedValue(false),
    recordIpFailure: jest.fn().mockResolvedValue(undefined),
    resetIp: jest.fn().mockResolvedValue(undefined),
    isMfaLocked: jest.fn().mockResolvedValue(false),
    recordMfaFailure: jest.fn().mockResolvedValue(undefined),
    resetMfa: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    get: jest.fn((k: string) => {
      if (k === 'GOOGLE_CLIENT_ID') return 'gid';
      if (k === 'APPLE_CLIENT_ID') return 'net.mikrolan.app';
      if (k === 'JWT_ACCESS_TTL') return 900;
      return undefined;
    }),
  };
  const mail = {
    sendWelcome: jest.fn().mockResolvedValue(undefined),
    sendEmailVerification: jest.fn().mockResolvedValue(undefined),
  };
  const tenantPurge = { purgeTenant: jest.fn().mockResolvedValue(undefined) };
  const events = { emit: jest.fn().mockResolvedValue(undefined) };
  const redis = { set: jest.fn().mockResolvedValue('OK') };
  const service = new AuthService(
    prisma as never,
    tokens as never,
    {} as never,
    config as never,
    mail as never,
    mfa as never,
    throttle as never,
    tenantPurge as never,
    events as never,
    redis as never,
  );
  return { service, prisma, tokens, throttle, tenantPurge, events, redis, mfa };
}

const googleVerify = (new OAuth2Client() as unknown as { verifyIdToken: jest.Mock }).verifyIdToken;
const appleVerify = appleSignin.verifyIdToken as jest.Mock;

let passwordHash: string;
beforeAll(async () => {
  passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 4096, timeCost: 2, parallelism: 1 });
});
beforeEach(() => {
  googleVerify.mockReset();
  appleVerify.mockReset();
});

function member(overrides: Record<string, unknown> = {}) {
  return {
    id: 'u1',
    tenantId: 't1',
    email: 'member@test.com',
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    hasPassword: true,
    passwordHash,
    googleId: null,
    appleId: null,
    totpEnabledAt: null,
    totpSecretEnc: null,
    emailVerifiedAt: null,
    verifierAssignment: null,
    ...overrides,
  };
}

describe('Constat 1 — suppression de compte possible sans e-mail vérifié, e-mail OAuth marqué vérifié', () => {
  it('DELETE /auth/me ne porte plus EmailVerifiedGuard', () => {
    const guards: unknown = Reflect.getMetadata(GUARDS_METADATA, AuthController.prototype.deleteAccount);
    expect(guards).toBeUndefined();
  });

  it('un compte non vérifié peut se supprimer après ré-authentification', async () => {
    const { service, tenantPurge, prisma } = build();
    prisma.user.findFirst.mockResolvedValue(member({ role: UserRole.OWNER, emailVerifiedAt: null }));

    await service.deleteAccount('u1', { password: PASSWORD });
    expect(tenantPurge.purgeTenant).toHaveBeenCalledWith('t1');
  });

  it('Google : création de compte → emailVerifiedAt posé (email_verified exigé)', async () => {
    const { service, prisma } = build();
    googleVerify.mockResolvedValue({ getPayload: () => ({ sub: 'g1', email: 'New@Gmail.com', email_verified: true }) });
    prisma.user.create.mockResolvedValue({ id: 'u-new', tenantId: 't-new', role: UserRole.OWNER });

    await service.googleLogin('tok');
    expect(prisma.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ email: 'new@gmail.com', googleId: 'g1', emailVerifiedAt: expect.any(Date) }),
    });
  });

  it('Apple : création de compte (e-mail attesté, relais privé compris) → emailVerifiedAt posé', async () => {
    const { service, prisma } = build();
    appleVerify.mockResolvedValue({ sub: 'a1', email: 'abc@privaterelay.appleid.com', email_verified: 'true', is_private_email: 'true' });
    prisma.user.create.mockResolvedValue({ id: 'u-new', tenantId: 't-new', role: UserRole.OWNER });

    await service.appleLogin('x'.repeat(40));
    expect(prisma.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ appleId: 'a1', emailVerifiedAt: expect.any(Date) }),
    });
  });

  it('Apple : e-mail fourni mais non vérifié → refusé, rien créé', async () => {
    const { service, prisma } = build();
    appleVerify.mockResolvedValue({ sub: 'a1', email: 'x@test.com', email_verified: 'false' });

    await expect(service.appleLogin('x'.repeat(40))).rejects.toMatchObject({ status: 401 });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('liaison Google sur un compte existant non vérifié de même adresse → marqué vérifié', async () => {
    const { service, prisma } = build();
    googleVerify.mockResolvedValue({ getPayload: () => ({ sub: 'g1', email: 'member@test.com', email_verified: true }) });
    prisma.user.findUnique.mockImplementation(({ where }: { where: { googleId?: string; email?: string } }) =>
      Promise.resolve(where.email ? member({ hasPassword: false }) : null),
    );

    await service.googleLogin('tok');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { lastLoginAt: expect.any(Date), emailVerifiedAt: expect.any(Date) },
    });
  });

  it('compte Google dont l’adresse a changé depuis : l’adresse du compte n’est PAS marquée vérifiée', async () => {
    const { service, prisma } = build();
    googleVerify.mockResolvedValue({ getPayload: () => ({ sub: 'g1', email: 'old@gmail.com', email_verified: true }) });
    prisma.user.findUnique.mockResolvedValue(member({ googleId: 'g1', hasPassword: false, email: 'new@test.com' }));

    await service.googleLogin('tok');
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { lastLoginAt: expect.any(Date) } });
  });
});

describe('Constat 2 — la suppression exige le TOTP quand la MFA est activée', () => {
  const mfaUser = () => member({ role: UserRole.OWNER, totpEnabledAt: new Date(), totpSecretEnc: 'enc' });

  it('sans code → 401 AUTH_MFA_REQUIRED, rien supprimé', async () => {
    const { service, prisma, tenantPurge } = build({ mfaValidCode: '123456' });
    prisma.user.findFirst.mockResolvedValue(mfaUser());

    await expect(service.deleteAccount('u1', { password: PASSWORD })).rejects.toMatchObject({
      status: 401,
      response: expect.objectContaining({ errorCode: ErrorCode.AUTH_MFA_REQUIRED }),
    });
    expect(tenantPurge.purgeTenant).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('code faux → 401 AUTH_MFA_INVALID, échec compté par compte, rien supprimé', async () => {
    const { service, prisma, tenantPurge, throttle } = build({ mfaValidCode: '123456' });
    prisma.user.findFirst.mockResolvedValue(mfaUser());

    await expect(service.deleteAccount('u1', { password: PASSWORD, totpCode: '000000' })).rejects.toMatchObject({
      status: 401,
      response: expect.objectContaining({ errorCode: ErrorCode.AUTH_MFA_INVALID }),
    });
    expect(throttle.recordMfaFailure).toHaveBeenCalledWith('member@test.com');
    expect(tenantPurge.purgeTenant).not.toHaveBeenCalled();
  });

  it('compte verrouillé (trop d’échecs) → refusé avant toute vérification TOTP', async () => {
    const { service, prisma, tenantPurge, throttle, mfa } = build({ mfaValidCode: '123456' });
    prisma.user.findFirst.mockResolvedValue(mfaUser());
    throttle.isMfaLocked.mockResolvedValue(true);

    await expect(service.deleteAccount('u1', { password: PASSWORD, totpCode: '123456' })).rejects.toMatchObject({ status: 401 });
    expect(mfa.assertLogin).not.toHaveBeenCalled();
    expect(tenantPurge.purgeTenant).not.toHaveBeenCalled();
  });

  it('code valide → suppression effectuée', async () => {
    const { service, prisma, tenantPurge } = build({ mfaValidCode: '123456' });
    prisma.user.findFirst.mockResolvedValue(mfaUser());

    await service.deleteAccount('u1', { password: PASSWORD, totpCode: '123456' });
    expect(tenantPurge.purgeTenant).toHaveBeenCalledWith('t1');
  });
});

describe('Constat 3 — les access tokens d’un utilisateur supprimé sont révoqués', () => {
  it('membre supprimé (d’autres restent) → inscrit en liste de révocation pour JWT_ACCESS_TTL', async () => {
    const { service, prisma, redis } = build();
    prisma.user.findFirst.mockResolvedValue(member());
    prisma.user.count.mockResolvedValue(1);

    await service.deleteAccount('u1', { password: PASSWORD });
    expect(redis.set).toHaveBeenCalledWith(accessRevokedKey('u1'), '1', 'EX', 900);
  });

  it('dernier utilisateur (purge) → également révoqué, après la purge', async () => {
    const { service, prisma, redis, tenantPurge } = build();
    prisma.user.findFirst.mockResolvedValue(member({ role: UserRole.OWNER }));

    await service.deleteAccount('u1', { password: PASSWORD });
    expect(redis.set).toHaveBeenCalledWith(accessRevokedKey('u1'), '1', 'EX', 900);
    expect(tenantPurge.purgeTenant.mock.invocationCallOrder[0]).toBeLessThan(redis.set.mock.invocationCallOrder[0]);
  });

  it('Redis en échec → la suppression reste un succès (best-effort)', async () => {
    const { service, prisma, redis } = build();
    prisma.user.findFirst.mockResolvedValue(member());
    prisma.user.count.mockResolvedValue(1);
    redis.set.mockRejectedValue(new Error('down'));

    await expect(service.deleteAccount('u1', { password: PASSWORD })).resolves.toBeUndefined();
  });
});

describe('Constat 4 — un SUPER_ADMIN ne peut pas se supprimer via DELETE /auth/me', () => {
  it('403 ADMIN_SELF_DELETE, aucune purge ni écriture', async () => {
    const { service, prisma, tenantPurge } = build();
    prisma.user.findFirst.mockResolvedValue(member({ role: UserRole.SUPER_ADMIN }));

    await expect(service.deleteAccount('u1', { password: PASSWORD })).rejects.toMatchObject({
      status: 403,
      response: expect.objectContaining({ errorCode: ErrorCode.ADMIN_SELF_DELETE }),
    });
    expect(tenantPurge.purgeTenant).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.user.count).not.toHaveBeenCalled();
  });
});

describe('Constat 5 — collision de slug distinguée d’un e-mail déjà pris', () => {
  const signupDto = { tenantName: 'Café', email: 'Owner@Test.com', password: PASSWORD, ...LEGAL };

  it('collision de slug → nouvelle tentative avec un autre slug, inscription réussie', async () => {
    const { service, prisma, tokens } = build();
    prisma.user.create.mockResolvedValue({ id: 'u1', tenantId: 't-new', role: UserRole.OWNER });
    prisma.tenant.create.mockRejectedValueOnce(p2002(['slug'])).mockResolvedValueOnce({ id: 't-new' });

    await expect(service.signup(signupDto)).resolves.toEqual(expect.objectContaining({ accessToken: 'at' }));
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    const slugs = prisma.tenant.create.mock.calls.map((c: [{ data: { slug: string } }]) => c[0].data.slug);
    expect(slugs[0]).not.toEqual(slugs[1]);
    expect(tokens.issueTokens).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1' }));
  });

  it('collisions de slug répétées → n’est PAS présenté comme un e-mail déjà utilisé', async () => {
    const { service, prisma } = build();
    prisma.tenant.create.mockRejectedValue(p2002('Tenant_slug_key'));

    const err: unknown = await service.signup(signupDto).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
  });

  it('e-mail déjà pris → 409 AUTH_EMAIL_TAKEN, sans nouvelle tentative', async () => {
    const { service, prisma } = build();
    prisma.user.create.mockRejectedValue(p2002(['email']));

    await expect(service.signup(signupDto)).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ errorCode: ErrorCode.AUTH_EMAIL_TAKEN }),
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});

describe('Constat 6 — course entre deux premières connexions OAuth', () => {
  it('Google : la requête perdante (P2002) se connecte au compte créé par la gagnante', async () => {
    const { service, prisma, tokens } = build();
    googleVerify.mockResolvedValue({ getPayload: () => ({ sub: 'g1', email: 'race@gmail.com', email_verified: true }) });
    const winner = member({ id: 'u-win', tenantId: 't-win', role: UserRole.OWNER, email: 'race@gmail.com', googleId: 'g1', hasPassword: false });
    prisma.user.findUnique
      .mockResolvedValueOnce(null) // lecture initiale par googleId
      .mockResolvedValueOnce(null) // lecture initiale par e-mail
      .mockResolvedValueOnce(winner); // relecture après le conflit
    prisma.user.create.mockRejectedValue(p2002(['email']));

    await expect(service.googleLogin('tok')).resolves.toEqual(expect.objectContaining({ accessToken: 'at' }));
    expect(tokens.issueTokens).toHaveBeenCalledWith({ id: 'u-win', tenantId: 't-win', role: UserRole.OWNER });
  });

  it('Apple : idem, relecture par appleId', async () => {
    const { service, prisma, tokens } = build();
    appleVerify.mockResolvedValue({ sub: 'a1', email: 'race@icloud.com', email_verified: true });
    const winner = member({ id: 'u-win', tenantId: 't-win', role: UserRole.OWNER, email: 'race@icloud.com', appleId: 'a1', hasPassword: false });
    prisma.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
    prisma.user.create.mockRejectedValue(p2002(['appleId']));

    await service.appleLogin('x'.repeat(40));
    expect(prisma.user.findUnique).toHaveBeenLastCalledWith({ where: { appleId: 'a1' } });
    expect(tokens.issueTokens).toHaveBeenCalledWith({ id: 'u-win', tenantId: 't-win', role: UserRole.OWNER });
  });

  it('le compte gagnant reste soumis à sa MFA', async () => {
    const { service, prisma, tokens } = build({ mfaValidCode: '123456' });
    googleVerify.mockResolvedValue({ getPayload: () => ({ sub: 'g1', email: 'race@gmail.com', email_verified: true }) });
    const winner = member({ email: 'race@gmail.com', googleId: 'g1', totpEnabledAt: new Date(), totpSecretEnc: 'enc' });
    prisma.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
    prisma.user.create.mockRejectedValue(p2002(['googleId']));

    await expect(service.googleLogin('tok')).rejects.toMatchObject({ status: 401 });
    expect(tokens.issueTokens).not.toHaveBeenCalled();
  });
});

describe('Constat 7 — l’échec d’émission du code de vérification ne fait pas échouer l’inscription', () => {
  it('signup renvoie les jetons même si issueEmailVerification échoue', async () => {
    const { service, prisma } = build();
    prisma.user.create.mockResolvedValue({ id: 'u1', tenantId: 't-new', role: UserRole.OWNER });
    prisma.emailVerificationCode.create.mockRejectedValue(new Error('db hiccup'));

    await expect(
      service.signup({ tenantName: 'Café', email: 'a@test.com', password: PASSWORD, ...LEGAL }),
    ).resolves.toEqual(expect.objectContaining({ accessToken: 'at' }));
  });
});

describe('Constat 8 — un vendeur qui se supprime lui-même', () => {
  it('son affectation routeur est supprimée et un événement d’audit est émis', async () => {
    const { service, prisma, events } = build();
    prisma.user.findFirst.mockResolvedValue(
      member({ role: UserRole.TICKET_VERIFIER, verifierAssignment: { routerId: 'r1' } }),
    );
    prisma.user.count.mockResolvedValue(1);

    await service.deleteAccount('u1', { password: PASSWORD });

    expect(prisma.ticketVerifierAssignment.delete).toHaveBeenCalledWith({ where: { userId: 'u1' } });
    expect(prisma.ticketVerifierAssignment.delete.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.user.update.mock.invocationCallOrder[0],
    );
    expect(events.emit).toHaveBeenCalledWith({
      action: AuditAction.DELETE,
      entityType: 'User',
      entityId: 'u1',
      outcome: 'SUCCESS',
      metadata: { kind: 'ACCOUNT_SELF_DELETED', role: UserRole.TICKET_VERIFIER, hadAssignmentOnRouterId: 'r1' },
      tenantId: 't1',
      userId: 'u1',
    });
  });

  it('membre sans affectation : pas de suppression d’affectation, audit émis', async () => {
    const { service, prisma, events } = build();
    prisma.user.findFirst.mockResolvedValue(member());
    prisma.user.count.mockResolvedValue(1);

    await service.deleteAccount('u1', { password: PASSWORD });
    expect(prisma.ticketVerifierAssignment.delete).not.toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledWith(expect.objectContaining({ action: AuditAction.DELETE, entityId: 'u1' }));
  });
});

describe('Constat 9 — message du refus de suppression du propriétaire', () => {
  it('ne propose pas un transfert de propriété inexistant', async () => {
    const { service, prisma } = build();
    prisma.user.findFirst.mockResolvedValue(member({ role: UserRole.OWNER }));
    prisma.user.count.mockResolvedValue(1);

    const err: unknown = await service.deleteAccount('u1', { password: PASSWORD }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BusinessException);
    const body = (err as BusinessException).getResponse() as { errorCode: string; message: string };
    expect(body.errorCode).toBe(ErrorCode.OWNER_TRANSFER_REQUIRED);
    expect(body.message).not.toMatch(/transf/i);
    expect(body.message).toMatch(/Vendeurs/);
  });
});
