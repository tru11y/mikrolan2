import { createHash } from 'node:crypto';
import { UserRole, UserStatus, SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import * as argon2 from 'argon2';
import { AuthService } from './auth.service';
import { LEGACY_LEGAL_VERSION, LEGAL_VERSIONS } from '../legal/legal.versions';
import appleSignin from 'apple-signin-auth';
import { OAuth2Client } from 'google-auth-library';
import { HttpStatus } from '@nestjs/common';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';

jest.mock('apple-signin-auth', () => ({ __esModule: true, default: { verifyIdToken: jest.fn() } }));
jest.mock('google-auth-library', () => {
  const verifyIdToken = jest.fn();
  return { OAuth2Client: jest.fn(() => ({ verifyIdToken })) };
});

// ─── Mocks ───────────────────────────────────────────────
const mockPrisma = {
  user: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    update: jest.fn().mockResolvedValue({}),
    create: jest.fn(),
    count: jest.fn(),
  },
  tenant: {
    create: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn().mockResolvedValue({}),
  },
  subscription: { findUnique: jest.fn() },
  refreshToken: { updateMany: jest.fn().mockResolvedValue({}) },
  invoice: { updateMany: jest.fn().mockResolvedValue({}) },
  emailVerificationCode: {
    count: jest.fn().mockResolvedValue(0),
    create: jest.fn().mockResolvedValue({}),
    findFirst: jest.fn(),
    update: jest.fn().mockResolvedValue({}),
  },
  emailChangeCode: {
    count: jest.fn().mockResolvedValue(0),
    create: jest.fn().mockResolvedValue({}),
    findMany: jest.fn().mockResolvedValue([]),
    update: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({}),
  },
  $transaction: jest.fn((arg: any): Promise<unknown> =>
    typeof arg === 'function' ? arg(mockPrisma) : Promise.resolve(arg),
  ),
};

const mockTokens = {
  issueTokens: jest.fn().mockResolvedValue({
    accessToken: 'at',
    refreshToken: 'rt',
    expiresIn: 900,
  }),
  rotate: jest.fn().mockResolvedValue({
    accessToken: 'at2',
    refreshToken: 'rt2',
    expiresIn: 900,
  }),
  revoke: jest.fn().mockResolvedValue(undefined),
  recordSessionEvent: jest.fn(),
};

const mockSubscriptions = {
  getEntitlement: jest.fn().mockResolvedValue({
    tier: 'FREE',
    localAllowed: true,
    remoteAllowed: false,
    endsAt: null,
    daysLeft: null,
    tierKey: null,
    routerLimit: 1,
  }),
};

const mockConfig = {
  get: jest.fn((key: string): string | undefined => {
    if (key === 'GOOGLE_CLIENT_ID') return undefined;
    return undefined;
  }),
};

const mockMail = {
  sendWelcome: jest.fn().mockResolvedValue(undefined),
  sendPasswordReset: jest.fn().mockResolvedValue(undefined),
  sendEmailVerification: jest.fn().mockResolvedValue(undefined),
  sendEmailChange: jest.fn().mockResolvedValue(undefined),
  sendEmailChangeNotice: jest.fn().mockResolvedValue(undefined),
  sendRouterOffline: jest.fn().mockResolvedValue(undefined),
  sendInvoice: jest.fn().mockResolvedValue(undefined),
};

const LOGIN_IP = '9.9.9.9';
const mockLoginThrottle = {
  isIpLocked: jest.fn().mockResolvedValue(false),
  recordIpFailure: jest.fn().mockResolvedValue(undefined),
  resetIp: jest.fn().mockResolvedValue(undefined),
  isMfaLocked: jest.fn().mockResolvedValue(false),
  recordMfaFailure: jest.fn().mockResolvedValue(undefined),
  resetMfa: jest.fn().mockResolvedValue(undefined),
};

const mockTenantPurge = {
  purgeTenant: jest.fn().mockResolvedValue(undefined),
};

const mockEvents = { emit: jest.fn().mockResolvedValue(undefined) };

const mockRedis = { set: jest.fn().mockResolvedValue('OK'), get: jest.fn().mockResolvedValue(null) };

function buildService() {
  return new AuthService(
    mockPrisma as any,
    mockTokens as any,
    mockSubscriptions as any,
    mockConfig as any,
    mockMail as any,
    { assertLogin: jest.fn() } as any,
    mockLoginThrottle as any,
    mockTenantPurge as any,
    mockEvents as any,
    mockRedis as any,
  );
}

// ─── Shared fixtures ─────────────────────────────────────
const PASSWORD = 'P@ssw0rd123!';
const LEGAL = {
  termsVersion: LEGAL_VERSIONS.terms,
  privacyVersion: LEGAL_VERSIONS.privacy,
  regulatoryAttestation: true,
} as const;

beforeEach(() => jest.clearAllMocks());

// ─── Tests ───────────────────────────────────────────────
describe('AuthService', () => {
  describe('signup', () => {
    it('creates tenant + user and returns tokens', async () => {
      const service = buildService();
      mockPrisma.tenant.create.mockResolvedValue({ id: 't1' });
      mockPrisma.user.create.mockResolvedValue({
        id: 'u1',
        tenantId: 't1',
        role: UserRole.OWNER,
      });

      const result = await service.signup({
        tenantName: 'Café WiFi',
        email: 'Owner@Test.com',
        password: PASSWORD,
        ...LEGAL,
      });

      expect(result).toEqual({ accessToken: 'at', refreshToken: 'rt', expiresIn: 900 });
      expect(mockTokens.issueTokens).toHaveBeenCalledWith({
        id: 'u1',
        tenantId: 't1',
        role: UserRole.OWNER,
      });
      // email lowercased
      expect(mockPrisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ email: 'owner@test.com' }),
        }),
      );
    });

    it('stores the accepted legal versions and timestamps on the user', async () => {
      const service = buildService();
      mockPrisma.tenant.create.mockResolvedValue({ id: 't1' });
      mockPrisma.user.create.mockResolvedValue({ id: 'u1', tenantId: 't1', role: UserRole.OWNER });

      await service.signup({ tenantName: 'Café', email: 'a@b.com', password: PASSWORD, ...LEGAL });

      expect(mockPrisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            termsVersion: LEGAL_VERSIONS.terms,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsAcceptedAt: expect.any(Date),
            privacyAcceptedAt: expect.any(Date),
            regulatoryAttestationVersion: LEGAL_VERSIONS.terms,
            regulatoryAttestedAt: expect.any(Date),
          }),
        }),
      );
    });

    it('accepts a signup from a legacy client and marks consent as legacy without a timestamp', async () => {
      const service = buildService();
      mockPrisma.tenant.create.mockResolvedValue({ id: 't1' });
      mockPrisma.user.create.mockResolvedValue({ id: 'u1', tenantId: 't1', role: UserRole.OWNER });

      await service.signup({ tenantName: 'Café', email: 'a@b.com', password: PASSWORD });

      expect(mockPrisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            termsVersion: LEGACY_LEGAL_VERSION,
            privacyVersion: LEGACY_LEGAL_VERSION,
            termsAcceptedAt: null,
            privacyAcceptedAt: null,
            regulatoryAttestationVersion: LEGACY_LEGAL_VERSION,
            regulatoryAttestedAt: null,
          }),
        }),
      );
    });

    it('rejects a stale legal version with 409 before creating anything', async () => {
      const service = buildService();

      await expect(
        service.signup({
          tenantName: 'X',
          email: 'a@b.com',
          password: PASSWORD,
          termsVersion: '1999-01-01',
          privacyVersion: LEGAL_VERSIONS.privacy,
          regulatoryAttestation: true,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(mockPrisma.tenant.create).not.toHaveBeenCalled();
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it('issues an email verification code after creating the account', async () => {
      const service = buildService();
      mockPrisma.tenant.create.mockResolvedValue({ id: 't1' });
      mockPrisma.user.create.mockResolvedValue({ id: 'u1', tenantId: 't1', role: UserRole.OWNER });

      await service.signup({ tenantName: 'Café', email: 'Owner@Test.com', password: PASSWORD, ...LEGAL });

      expect(mockPrisma.emailVerificationCode.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ email: 'owner@test.com', codeHash: expect.any(String) }),
        }),
      );
      expect(mockMail.sendEmailVerification).toHaveBeenCalledWith(
        'owner@test.com',
        expect.stringMatching(/^\d{6}$/),
        expect.any(Number),
      );
    });

    it('throws ConflictException on duplicate email (P2002)', async () => {
      const service = buildService();
      const p2002 = Object.assign(new Error(), { code: 'P2002' });
      Object.setPrototypeOf(
        p2002,
        (await import('@prisma/client')).Prisma.PrismaClientKnownRequestError.prototype,
      );
      mockPrisma.$transaction.mockRejectedValueOnce(p2002);

      await expect(
        service.signup({ tenantName: 'X', email: 'dup@t.com', password: PASSWORD, ...LEGAL }),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  describe('login', () => {
    const activeUser = {
      id: 'u1',
      tenantId: 't1',
      role: UserRole.OWNER,
      status: UserStatus.ACTIVE,
      passwordHash: '', // set in beforeAll
    };

    beforeAll(async () => {
      activeUser.passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
    });

    it('returns tokens on valid credentials', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue(activeUser);

      const result = await service.login({ email: 'A@b.com', password: PASSWORD }, LOGIN_IP);

      expect(result).toEqual({ accessToken: 'at', refreshToken: 'rt', expiresIn: 900 });
      expect(mockTokens.issueTokens).toHaveBeenCalledWith({
        id: 'u1',
        tenantId: 't1',
        role: UserRole.OWNER,
      });
    });

    it('backfills a verification code on login when the account is unverified', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue({ ...activeUser, emailVerifiedAt: null });
      mockPrisma.emailVerificationCode.count.mockResolvedValue(0);

      await service.login({ email: 'A@b.com', password: PASSWORD }, LOGIN_IP);
      await new Promise((r) => setImmediate(r)); // laisse le best-effort fire-and-forget se résoudre

      expect(mockPrisma.emailVerificationCode.create).toHaveBeenCalled();
      expect(mockMail.sendEmailVerification).toHaveBeenCalled();
    });

    it('does not emit a code on login when the account is already verified', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue({ ...activeUser, emailVerifiedAt: new Date() });

      await service.login({ email: 'A@b.com', password: PASSWORD }, LOGIN_IP);
      await new Promise((r) => setImmediate(r));

      expect(mockPrisma.emailVerificationCode.create).not.toHaveBeenCalled();
    });

    it('rejects wrong password with uniform error', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue(activeUser);

      await expect(
        service.login({ email: 'a@b.com', password: 'wrong' }, LOGIN_IP),
      ).rejects.toMatchObject({ status: 401 });
    });

    it('rejects unknown user with same error (no enumeration)', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login({ email: 'nope@x.com', password: PASSWORD }, LOGIN_IP),
      ).rejects.toMatchObject({ status: 401 });
    });

    it('rejects inactive user', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue({
        ...activeUser,
        status: UserStatus.DELETED,
      });

      await expect(
        service.login({ email: 'a@b.com', password: PASSWORD }, LOGIN_IP),
      ).rejects.toMatchObject({ status: 401 });
    });

    it('records a failure on wrong password', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue(activeUser);

      await expect(
        service.login({ email: 'A@b.com', password: 'wrong' }, LOGIN_IP),
      ).rejects.toMatchObject({ status: 401 });
      expect(mockLoginThrottle.recordIpFailure).toHaveBeenCalledWith(LOGIN_IP);
    });

    it('records a failure on unknown user (uniform, no enumeration)', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login({ email: 'NOPE@x.com', password: PASSWORD }, LOGIN_IP),
      ).rejects.toMatchObject({ status: 401 });
      expect(mockLoginThrottle.recordIpFailure).toHaveBeenCalledWith(LOGIN_IP);
    });

    it('resets the counter on successful login', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue(activeUser);

      await service.login({ email: 'a@b.com', password: PASSWORD }, LOGIN_IP);
      expect(mockLoginThrottle.resetIp).toHaveBeenCalledWith(LOGIN_IP);
      expect(mockLoginThrottle.recordIpFailure).not.toHaveBeenCalled();
      expect(mockLoginThrottle.recordMfaFailure).not.toHaveBeenCalled();
    });

    it('a locked account is rejected before any DB lookup or hash', async () => {
      const service = buildService();
      mockLoginThrottle.isIpLocked.mockResolvedValueOnce(true);

      await expect(
        service.login({ email: 'a@b.com', password: PASSWORD }, LOGIN_IP),
      ).rejects.toMatchObject({ status: 401 });
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('refresh', () => {
    it('delegates to tokens.rotate', async () => {
      const service = buildService();
      const result = await service.refresh('some-rt');
      expect(mockTokens.rotate).toHaveBeenCalledWith('some-rt');
      expect(result).toEqual({ accessToken: 'at2', refreshToken: 'rt2', expiresIn: 900 });
    });
  });

  describe('me (getProfile)', () => {
    const user = {
      id: 'u1',
      email: 'a@b.com',
      name: 'A',
      country: null,
      role: UserRole.OWNER,
      status: UserStatus.ACTIVE,
      notificationsEnabled: true,
      hasPassword: true,
      googleId: null,
    };
    const tenant = { id: 't1', name: 'T', slug: 't-abc', status: 'ACTIVE' };
    const sub = {
      plan: SubscriptionPlan.FREE,
      status: SubscriptionStatus.TRIALING,
      currentPeriodEnd: new Date(),
    };

    it('returns profile with entitlement for regular user', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue(user);
      mockPrisma.tenant.findUnique.mockResolvedValue(tenant);
      mockPrisma.subscription.findUnique.mockResolvedValue(sub);

      const result = await service.me('u1', 't1');

      expect(mockSubscriptions.getEntitlement).toHaveBeenCalledWith('t1');
      expect(result.entitlement.tier).toBe('FREE');
    });

    it('SUPER_ADMIN gets PRO entitlement without subscription check', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue({
        ...user,
        role: UserRole.SUPER_ADMIN,
      });
      mockPrisma.tenant.findUnique.mockResolvedValue(tenant);
      mockPrisma.subscription.findUnique.mockResolvedValue(sub);

      const result = await service.me('u1', 't1');

      expect(mockSubscriptions.getEntitlement).not.toHaveBeenCalled();
      expect(result.entitlement).toEqual({
        tier: 'PRO',
        localAllowed: true,
        remoteAllowed: true,
        endsAt: null,
        daysLeft: null,
        tierKey: null,
        routerLimit: null,
        userLimit: null,
        cloudBackup: true,
        a4Printing: true,
        prioritySupport: true,
        routerLinking: true,
        onlineTicketSales: true,
      });
    });

    it('throws if user not found', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue(null);
      mockPrisma.tenant.findUnique.mockResolvedValue(tenant);
      mockPrisma.subscription.findUnique.mockResolvedValue(sub);

      await expect(service.me('u1', 't1')).rejects.toMatchObject({ status: 401 });
    });
  });

  describe('changePassword', () => {
    it('revokes all refresh tokens after password change', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue({
        id: 'u1',
        hasPassword: true,
        passwordHash: await argon2.hash(PASSWORD, { type: argon2.argon2id }),
      });

      await service.changePassword('u1', {
        currentPassword: PASSWORD,
        newPassword: 'N3wP@ss!',
      });

      expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', revoked: false },
        data: { revoked: true },
      });
    });

    it('rejects OAuth-only accounts', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue({
        id: 'u1',
        hasPassword: false,
      });

      await expect(
        service.changePassword('u1', {
          currentPassword: 'x',
          newPassword: 'y',
        }),
      ).rejects.toMatchObject({ status: 401 });
    });
  });

  describe('logout', () => {
    it('revokes the refresh token', async () => {
      const service = buildService();
      const result = await service.logout('some-rt');
      expect(mockTokens.revoke).toHaveBeenCalledWith('some-rt');
      expect(result).toEqual({ revoked: true });
    });
  });

  describe('acceptLegal', () => {
    it('records current versions', async () => {
      const service = buildService();

      await service.acceptLegal('u1', LEGAL);

      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: expect.objectContaining({
          termsVersion: LEGAL_VERSIONS.terms,
          privacyVersion: LEGAL_VERSIONS.privacy,
          termsAcceptedAt: expect.any(Date),
          privacyAcceptedAt: expect.any(Date),
          regulatoryAttestationVersion: LEGAL_VERSIONS.terms,
          regulatoryAttestedAt: expect.any(Date),
        }),
      });
    });

    it('rejects an outdated version with 409', async () => {
      const service = buildService();

      await expect(
        service.acceptLegal('u1', {
          termsVersion: LEGAL_VERSIONS.terms,
          privacyVersion: '1999-01-01',
          regulatoryAttestation: true,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('deleteAccount', () => {
    const user = { id: 'u1', tenantId: 't1', hasPassword: true, passwordHash: '' };

    beforeAll(async () => {
      user.passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
    });

    it('purges the entire tenant definitively when no other user remains', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue(user);
      mockPrisma.user.count.mockResolvedValue(0);

      await service.deleteAccount('u1', { password: PASSWORD });

      expect(mockPrisma.user.count).toHaveBeenCalledWith({
        where: { tenantId: 't1', id: { not: 'u1' }, status: { not: UserStatus.DELETED } },
      });
      expect(mockTenantPurge.purgeTenant).toHaveBeenCalledWith('t1');
      // Dernier utilisateur : purge totale, pas de soft-delete.
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
      expect(mockPrisma.tenant.update).not.toHaveBeenCalled();
    });

    it('soft-deletes only this user (no tenant purge) when other users remain, suspended ones included', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue({ ...user, role: UserRole.ADMIN });
      mockPrisma.user.count.mockResolvedValue(2);

      await service.deleteAccount('u1', { password: PASSWORD });

      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { status: UserStatus.DELETED, deletedAt: expect.any(Date) },
      });
      expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', revoked: false },
        data: { revoked: true },
      });
      expect(mockTenantPurge.purgeTenant).not.toHaveBeenCalled();
      expect(mockPrisma.tenant.update).not.toHaveBeenCalled();
    });

    it('refuses to delete an OWNER while other users remain (409), nothing written', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue({ ...user, role: UserRole.OWNER });
      mockPrisma.user.count.mockResolvedValue(1);

      await expect(service.deleteAccount('u1', { password: PASSWORD })).rejects.toMatchObject({ status: 409 });
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
      expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.tenant.update).not.toHaveBeenCalled();
    });

    describe('Apple account (no password)', () => {
      const appleUser = { id: 'u1', tenantId: 't1', hasPassword: false, passwordHash: '', appleId: 'apple-sub-1' };
      const verify = appleSignin.verifyIdToken as jest.Mock;
      const dto = { appleIdentityToken: 'x'.repeat(30), appleNonce: 'nonce-1' };

      beforeEach(() => {
        verify.mockReset();
        mockConfig.get.mockImplementation((k: string) => (k === 'APPLE_CLIENT_ID' ? 'com.mikrolan.app' : undefined));
      });
      afterEach(() => mockConfig.get.mockImplementation(() => undefined));

      it('deletes the account when the Apple token matches the stored appleId', async () => {
        const service = buildService();
        mockPrisma.user.findFirst.mockResolvedValue(appleUser);
        mockPrisma.user.count.mockResolvedValue(0);
        verify.mockResolvedValue({ sub: 'apple-sub-1' });

        await service.deleteAccount('u1', dto);

        expect(verify).toHaveBeenCalledWith(
          dto.appleIdentityToken,
          expect.objectContaining({ nonce: expect.stringMatching(/^[0-9a-f]{64}$/) }),
        );
        expect(mockTenantPurge.purgeTenant).toHaveBeenCalledWith('t1');
      });

      it('rejects a token belonging to another Apple account (401), nothing deleted', async () => {
        const service = buildService();
        mockPrisma.user.findFirst.mockResolvedValue(appleUser);
        verify.mockResolvedValue({ sub: 'someone-else' });

        await expect(service.deleteAccount('u1', dto)).rejects.toMatchObject({ status: 401 });
        expect(mockPrisma.user.update).not.toHaveBeenCalled();
      });

      it('rejects an invalid Apple token (401)', async () => {
        const service = buildService();
        mockPrisma.user.findFirst.mockResolvedValue(appleUser);
        verify.mockRejectedValue(new Error('bad signature'));

        await expect(service.deleteAccount('u1', dto)).rejects.toMatchObject({ status: 401 });
        expect(mockPrisma.user.update).not.toHaveBeenCalled();
      });

      it('rejects an Apple account without stored appleId (401)', async () => {
        const service = buildService();
        mockPrisma.user.findFirst.mockResolvedValue({ ...appleUser, appleId: null });
        verify.mockResolvedValue({ sub: 'apple-sub-1' });

        await expect(service.deleteAccount('u1', dto)).rejects.toMatchObject({ status: 401 });
        expect(mockPrisma.user.update).not.toHaveBeenCalled();
      });
    });

    it('does not delete anything on a wrong password', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue(user);

      await expect(service.deleteAccount('u1', { password: 'wrong-password' })).rejects.toMatchObject({
        status: 401,
      });
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('verifyEmail', () => {
    const VALID_CODE = '123456';
    const codeHash = createHash('sha256').update(VALID_CODE).digest('hex');

    it('marks emailVerifiedAt on a valid code and burns the code', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue({ emailVerifiedAt: null });
      mockPrisma.emailVerificationCode.findFirst.mockResolvedValue({ id: 'c1', codeHash, attempts: 0 });

      const result = await service.verifyEmail({ email: 'A@b.com', code: VALID_CODE });

      expect(result).toEqual({ verified: true });
      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { email: 'a@b.com' },
        data: { emailVerifiedAt: expect.any(Date) },
      });
      expect(mockPrisma.emailVerificationCode.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { used: true },
      });
    });

    it('is idempotent: an already-verified account re-submitting a VALID code still succeeds', async () => {
      const service = buildService();
      mockPrisma.emailVerificationCode.findFirst.mockResolvedValue({ id: 'c1', codeHash, attempts: 0 });

      const result = await service.verifyEmail({ email: 'a@b.com', code: VALID_CODE });

      expect(result).toEqual({ verified: true });
    });

    it('closes the enumeration oracle: no success before the code is checked', async () => {
      // Avant le fix, un compte existant & vérifié renvoyait 200 sans code valide
      // (oracle). Désormais, sans code valide, la réponse est un 401 générique,
      // indistinguable d'un compte inexistant.
      const service = buildService();
      mockPrisma.emailVerificationCode.findFirst.mockResolvedValue(null);

      await expect(
        service.verifyEmail({ email: 'a@b.com', code: '000000' }),
      ).rejects.toMatchObject({ status: 401 });
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it('increments attempts on a wrong code and rejects (401)', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue({ emailVerifiedAt: null });
      mockPrisma.emailVerificationCode.findFirst.mockResolvedValue({ id: 'c1', codeHash, attempts: 0 });

      await expect(service.verifyEmail({ email: 'a@b.com', code: '000000' })).rejects.toMatchObject({ status: 401 });
      expect(mockPrisma.emailVerificationCode.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { attempts: { increment: 1 } },
      });
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it('burns the code after the last allowed guess', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue({ emailVerifiedAt: null });
      mockPrisma.emailVerificationCode.findFirst.mockResolvedValue({ id: 'c1', codeHash, attempts: 4 });

      await expect(service.verifyEmail({ email: 'a@b.com', code: '000000' })).rejects.toMatchObject({ status: 401 });
      expect(mockPrisma.emailVerificationCode.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { attempts: { increment: 1 }, used: true },
      });
    });

    it('rejects when no unexpired code exists (401)', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue({ emailVerifiedAt: null });
      mockPrisma.emailVerificationCode.findFirst.mockResolvedValue(null);

      await expect(service.verifyEmail({ email: 'a@b.com', code: VALID_CODE })).rejects.toMatchObject({ status: 401 });
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('OAuth TOTP per-account throttle (brute-force hardening)', () => {
    const googleVerify = (new (OAuth2Client as unknown as jest.Mock)()).verifyIdToken as jest.Mock;
    const mfaUser = {
      id: 'u1',
      tenantId: 't1',
      role: UserRole.OWNER,
      email: 'mfa@b.com',
      status: UserStatus.ACTIVE,
      googleId: 'g-sub-1',
      totpEnabledAt: new Date(),
      totpSecretEnc: 'enc',
    };

    function buildGoogleService(mfaThrows: boolean) {
      const mfa = {
        assertLogin: jest.fn(() => {
          if (mfaThrows) {
            throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_MFA_INVALID, 'Code invalide.');
          }
        }),
      };
      const cfg = { get: (k: string) => (k === 'GOOGLE_CLIENT_ID' ? 'gid' : undefined) };
      return new AuthService(
        mockPrisma as any,
        mockTokens as any,
        mockSubscriptions as any,
        cfg as any,
        mockMail as any,
        mfa as any,
        mockLoginThrottle as any,
        mockTenantPurge as any,
        mockEvents as any,
        mockRedis as any,
      );
    }

    beforeEach(() => {
      googleVerify.mockReset();
      googleVerify.mockResolvedValue({
        getPayload: () => ({ sub: 'g-sub-1', email: 'mfa@b.com', email_verified: true }),
      });
      mockPrisma.user.findUnique.mockResolvedValue(mfaUser);
    });

    it('records a per-account failure on each wrong TOTP via /auth/google', async () => {
      const service = buildGoogleService(true);

      await expect(service.googleLogin('tok', undefined, '000000')).rejects.toMatchObject({ status: 401 });
      expect(mockLoginThrottle.recordMfaFailure).toHaveBeenCalledWith('mfa@b.com');
      expect(mockLoginThrottle.resetMfa).not.toHaveBeenCalled();
    });

    it('rejects a locked account before verifying TOTP (lockout after N failures)', async () => {
      const service = buildGoogleService(true);
      mockLoginThrottle.isMfaLocked.mockResolvedValueOnce(true);

      await expect(service.googleLogin('tok', undefined, '123456')).rejects.toMatchObject({ status: 401 });
      // Verrouillé : on ne touche même pas au secret TOTP.
      expect(mockLoginThrottle.recordMfaFailure).not.toHaveBeenCalled();
    });

    it('resets the per-account throttle on a successful OAuth login', async () => {
      const service = buildGoogleService(false);

      await service.googleLogin('tok', undefined, '123456');
      expect(mockLoginThrottle.resetMfa).toHaveBeenCalledWith('mfa@b.com');
    });
  });

  describe('resendEmailVerification', () => {
    it('issues a code for an active, unverified account', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue({ status: UserStatus.ACTIVE, emailVerifiedAt: null });

      await service.resendEmailVerification({ email: 'A@b.com' });

      expect(mockPrisma.emailVerificationCode.create).toHaveBeenCalled();
      expect(mockMail.sendEmailVerification).toHaveBeenCalled();
    });

    it('does nothing for an already-verified account', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue({ status: UserStatus.ACTIVE, emailVerifiedAt: new Date() });

      await service.resendEmailVerification({ email: 'a@b.com' });

      expect(mockPrisma.emailVerificationCode.create).not.toHaveBeenCalled();
      expect(mockMail.sendEmailVerification).not.toHaveBeenCalled();
    });

    it('does nothing (no error, no enumeration) for an unknown account', async () => {
      const service = buildService();
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(service.resendEmailVerification({ email: 'nope@x.com' })).resolves.toBeUndefined();
      expect(mockPrisma.emailVerificationCode.create).not.toHaveBeenCalled();
    });
  });

  describe('me email verification flag', () => {
    const base = {
      id: 'u1', email: 'a@b.com', name: 'A', country: null, role: UserRole.OWNER,
      status: UserStatus.ACTIVE, notificationsEnabled: true, hasPassword: true, googleId: null,
    };
    const tenant = { id: 't1', name: 'T', slug: 't-abc', status: 'ACTIVE' };

    it('reports emailVerified=false when emailVerifiedAt is null', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue({ ...base, emailVerifiedAt: null });
      mockPrisma.tenant.findUnique.mockResolvedValue(tenant);
      mockPrisma.subscription.findUnique.mockResolvedValue(null);

      const result = await service.me('u1', 't1');
      expect(result.user).toMatchObject({ emailVerified: false });
      expect((result.user as Record<string, unknown>).emailVerifiedAt).toBeUndefined();
    });

    it('reports emailVerified=true when emailVerifiedAt is set', async () => {
      const service = buildService();
      mockPrisma.user.findFirst.mockResolvedValue({ ...base, emailVerifiedAt: new Date() });
      mockPrisma.tenant.findUnique.mockResolvedValue(tenant);
      mockPrisma.subscription.findUnique.mockResolvedValue(null);

      const result = await service.me('u1', 't1');
      expect(result.user).toMatchObject({ emailVerified: true });
    });
  });

  describe('requestEmailChange', () => {
    const base = {
      id: 'u1',
      email: 'old@mikrolan.net',
      hasPassword: true,
      totpEnabledAt: null,
      totpSecretEnc: null,
    };

    it('rejette un compte OAuth sans mot de passe', async () => {
      mockPrisma.user.findFirst.mockResolvedValueOnce({ ...base, hasPassword: false });
      const service = buildService();
      await expect(
        service.requestEmailChange('u1', { newEmail: 'new@mikrolan.net', password: 'x' }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.AUTH_UNSUPPORTED_METHOD });
      expect(mockPrisma.emailChangeCode.create).not.toHaveBeenCalled();
    });

    it('rejette un mot de passe incorrect', async () => {
      mockPrisma.user.findFirst.mockResolvedValueOnce({ ...base, passwordHash: await argon2.hash(PASSWORD) });
      const service = buildService();
      await expect(
        service.requestEmailChange('u1', { newEmail: 'new@mikrolan.net', password: 'wrong' }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.AUTH_WRONG_PASSWORD });
    });

    it('rejette une adresse déjà utilisée', async () => {
      mockPrisma.user.findFirst.mockResolvedValueOnce({ ...base, passwordHash: await argon2.hash(PASSWORD) });
      mockPrisma.user.findUnique.mockResolvedValueOnce({ id: 'other' });
      const service = buildService();
      await expect(
        service.requestEmailChange('u1', { newEmail: 'taken@mikrolan.net', password: PASSWORD }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.AUTH_EMAIL_TAKEN });
    });

    it('émet un code vers la NOUVELLE adresse (pas l\'ancienne)', async () => {
      mockPrisma.user.findFirst.mockResolvedValueOnce({ ...base, passwordHash: await argon2.hash(PASSWORD) });
      mockPrisma.user.findUnique.mockResolvedValueOnce(null);
      const service = buildService();
      const res = await service.requestEmailChange('u1', { newEmail: 'New@mikrolan.net', password: PASSWORD });
      expect(res).toEqual({ sent: true });
      expect(mockPrisma.emailChangeCode.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ userId: 'u1', newEmail: 'new@mikrolan.net' }) }),
      );
      expect(mockMail.sendEmailChange).toHaveBeenCalledWith('new@mikrolan.net', expect.any(String), expect.any(Number));
    });

    it('plafonne silencieusement au-delà de 5 demandes/h sans émettre de code', async () => {
      mockPrisma.user.findFirst.mockResolvedValueOnce({ ...base, passwordHash: await argon2.hash(PASSWORD) });
      mockPrisma.user.findUnique.mockResolvedValueOnce(null);
      mockPrisma.emailChangeCode.count.mockResolvedValueOnce(5);
      const service = buildService();
      const res = await service.requestEmailChange('u1', { newEmail: 'new@mikrolan.net', password: PASSWORD });
      expect(res).toEqual({ sent: true });
      expect(mockPrisma.emailChangeCode.create).not.toHaveBeenCalled();
      expect(mockMail.sendEmailChange).not.toHaveBeenCalled();
    });
  });

  describe('confirmEmailChange', () => {
    const code = '123456';
    const codeHash = createHash('sha256').update(code).digest('hex');

    it('rejette (générique) un code absent ou expiré', async () => {
      mockPrisma.emailChangeCode.findMany.mockResolvedValueOnce([]);
      const service = buildService();
      await expect(service.confirmEmailChange('u1', { code })).rejects.toThrow('Code invalide ou expiré.');
    });

    it('brûle le code après 5 essais ratés', async () => {
      mockPrisma.emailChangeCode.findMany.mockResolvedValueOnce([{
        id: 'c1', userId: 'u1', newEmail: 'new@mikrolan.net',
        codeHash: createHash('sha256').update('999999').digest('hex'), attempts: 4,
      }]);
      const service = buildService();
      await expect(service.confirmEmailChange('u1', { code })).rejects.toThrow('Code invalide');
      expect(mockPrisma.emailChangeCode.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 'u1', used: false }),
          data: expect.objectContaining({ used: true }),
        }),
      );
    });

    it('brûle même si une demande fraîche (attempts:0) a été interleavée', async () => {
      // Anti-régression : le gate se base sur le MAX des tentatives, pas la plus
      // récente. Une nouvelle demande (c2, attempts:0) ne doit pas remettre le
      // plafond à zéro quand une demande antérieure (c1) est déjà à 4 essais.
      mockPrisma.emailChangeCode.findMany.mockResolvedValueOnce([
        { id: 'c2', userId: 'u1', newEmail: 'fresh@mikrolan.net', codeHash: createHash('sha256').update('000000').digest('hex'), attempts: 0 },
        { id: 'c1', userId: 'u1', newEmail: 'old@mikrolan.net', codeHash: createHash('sha256').update('999999').digest('hex'), attempts: 4 },
      ]);
      const service = buildService();
      await expect(service.confirmEmailChange('u1', { code })).rejects.toThrow('Code invalide');
      expect(mockPrisma.emailChangeCode.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ used: true }) }),
      );
    });

    it('accepte un code valide d\'une demande antérieure (pas seulement la dernière)', async () => {
      // Deux demandes en attente ; le code correspond à la plus ancienne.
      mockPrisma.emailChangeCode.findMany.mockResolvedValueOnce([
        { id: 'c2', userId: 'u1', newEmail: 'recent@mikrolan.net', codeHash: createHash('sha256').update('000000').digest('hex'), attempts: 0 },
        { id: 'c1', userId: 'u1', newEmail: 'old-req@mikrolan.net', codeHash, attempts: 0 },
      ]);
      mockPrisma.user.findFirst.mockResolvedValueOnce({ email: 'old@mikrolan.net' });
      mockPrisma.user.findUnique.mockResolvedValueOnce(null);
      const service = buildService();
      const res = await service.confirmEmailChange('u1', { code });
      expect(res).toEqual({ changed: true, email: 'old-req@mikrolan.net' });
      expect(mockPrisma.emailChangeCode.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'c1' }, data: { used: true } }),
      );
    });

    it('permute l\'adresse, marque vérifié et révoque les sessions', async () => {
      mockPrisma.emailChangeCode.findMany.mockResolvedValueOnce([{
        id: 'c1', userId: 'u1', newEmail: 'new@mikrolan.net', codeHash, attempts: 0,
      }]);
      mockPrisma.user.findFirst.mockResolvedValueOnce({ email: 'old@mikrolan.net' });
      mockPrisma.user.findUnique.mockResolvedValueOnce(null); // pas de conflit de course
      const service = buildService();
      const res = await service.confirmEmailChange('u1', { code });
      expect(res).toEqual({ changed: true, email: 'new@mikrolan.net' });
      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ email: 'new@mikrolan.net', emailVerifiedAt: expect.any(Date) }) }),
      );
      expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u1', revoked: false }, data: { revoked: true } }),
      );
      expect(mockMail.sendEmailChangeNotice).toHaveBeenCalledWith('old@mikrolan.net', expect.any(String));
    });

    it('rejette si l\'adresse a été prise entre-temps (course)', async () => {
      mockPrisma.emailChangeCode.findMany.mockResolvedValueOnce([{
        id: 'c1', userId: 'u1', newEmail: 'new@mikrolan.net', codeHash, attempts: 0,
      }]);
      mockPrisma.user.findFirst.mockResolvedValueOnce({ email: 'old@mikrolan.net' });
      mockPrisma.user.findUnique.mockResolvedValueOnce({ id: 'other' });
      const service = buildService();
      await expect(service.confirmEmailChange('u1', { code })).rejects.toMatchObject({ errorCode: ErrorCode.AUTH_EMAIL_TAKEN });
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });
});
