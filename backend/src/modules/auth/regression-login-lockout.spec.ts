import { UserRole, UserStatus } from '@prisma/client';
import * as argon2 from 'argon2';
import { AuthService } from './auth.service';
import { LoginThrottleService } from './login-throttle.service';

/**
 * Non-régression PR #154 — verrouillage de compte après N échecs.
 *
 * Bug verrouillé : après trop d'échecs de login le compte doit se verrouiller
 * (rejet AVANT le lookup DB et le argon2.verify, pour tuer le vecteur
 * d'épuisement CPU et le brute-force distribué), puis se DÉVERROUILLER
 * proprement après un login réussi (reset du compteur). Une régression qui
 * ne verrouille plus ouvre le brute-force ; une qui ne déverrouille jamais
 * enferme dehors un utilisateur légitime.
 */

const MAX_FAILURES = 10;
const WINDOW_SECONDS = 15 * 60;

/** Faux Redis en mémoire : reproduit incr/expire/get/del pour exercer le vrai service. */
function fakeRedis() {
  const store = new Map<string, string>();
  const ttl = new Map<string, number>();
  return {
    store,
    ttl,
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    incr: jest.fn(async (k: string) => {
      const n = Number(store.get(k) ?? '0') + 1;
      store.set(k, String(n));
      return n;
    }),
    expire: jest.fn(async (k: string, s: number) => {
      ttl.set(k, s);
      return 1;
    }),
    del: jest.fn(async (k: string) => {
      store.delete(k);
      ttl.delete(k);
      return 1;
    }),
  };
}

describe('login lockout lifecycle (regression #154)', () => {
  const EMAIL = 'victim@test.com';

  it('account locks after N failed attempts and unlocks after reset (regression #154)', async () => {
    const redis = fakeRedis();
    const throttle = new LoginThrottleService(redis as never);

    // En-dessous du seuil : jamais verrouillé.
    for (let i = 0; i < MAX_FAILURES - 1; i++) await throttle.recordFailure(EMAIL);
    expect(await throttle.isLocked(EMAIL)).toBe(false);

    // Le N-ième échec déclenche le verrou.
    await throttle.recordFailure(EMAIL);
    expect(await throttle.isLocked(EMAIL)).toBe(true);

    // Déverrouillage par reset (login réussi) : réutilisable aussitôt.
    await throttle.reset(EMAIL);
    expect(await throttle.isLocked(EMAIL)).toBe(false);
  });

  it('la fenêtre glissante n’est armée (TTL) qu’au premier échec (regression #154)', async () => {
    const redis = fakeRedis();
    const throttle = new LoginThrottleService(redis as never);

    await throttle.recordFailure(EMAIL);
    await throttle.recordFailure(EMAIL);

    expect(redis.expire).toHaveBeenCalledTimes(1);
    expect(redis.expire).toHaveBeenCalledWith(`login:fail:${EMAIL}`, WINDOW_SECONDS);
  });

  it('fail-open : une panne Redis ne verrouille jamais un compte légitime (regression #154)', async () => {
    const redis = fakeRedis();
    redis.get.mockRejectedValueOnce(new Error('redis down'));
    const throttle = new LoginThrottleService(redis as never);

    expect(await throttle.isLocked(EMAIL)).toBe(false);
  });
});

describe('AuthService.login enforces the lock (regression #154)', () => {
  const PASSWORD = 'P@ssw0rd123!';
  let PASSWORD_HASH: string;

  beforeAll(async () => {
    PASSWORD_HASH = await argon2.hash(PASSWORD, { type: argon2.argon2id });
  });

  function build(throttle: LoginThrottleService, user: unknown) {
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue(user),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const tokens = {
      issueTokens: jest.fn().mockResolvedValue({ accessToken: 'at', refreshToken: 'rt', expiresIn: 900 }),
    };
    const mfa = { assertLogin: jest.fn() };
    const config = { get: jest.fn().mockReturnValue(undefined) };
    const service = new AuthService(
      prisma as never,
      tokens as never,
      {} as never,
      config as never,
      {} as never,
      mfa as never,
      throttle as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, prisma, tokens };
  }

  const activeUser = {
    id: 'u1',
    tenantId: 't1',
    role: UserRole.OWNER,
    status: UserStatus.ACTIVE,
    passwordHash: '',
  };

  beforeAll(() => {
    activeUser.passwordHash = PASSWORD_HASH;
  });

  it('a locked account is rejected before any DB lookup or argon2 verify (regression #154)', async () => {
    const redis = fakeRedis();
    const throttle = new LoginThrottleService(redis as never);
    // Amener le compteur au seuil → verrou réel.
    for (let i = 0; i < MAX_FAILURES; i++) await throttle.recordFailure('victim@test.com');

    const { service, prisma } = build(throttle, activeUser);

    await expect(
      service.login({ email: 'Victim@Test.com', password: PASSWORD }),
    ).rejects.toMatchObject({ status: 401 });
    // Pas de lookup ni de hash : vecteurs brute-force / CPU neutralisés.
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('after unlock (reset) a correct login succeeds again (regression #154)', async () => {
    const redis = fakeRedis();
    const throttle = new LoginThrottleService(redis as never);
    for (let i = 0; i < MAX_FAILURES; i++) await throttle.recordFailure('victim@test.com');
    await throttle.reset('victim@test.com');

    const { service, tokens } = build(throttle, activeUser);

    const result = await service.login({ email: 'victim@test.com', password: PASSWORD });
    expect(result).toEqual({ accessToken: 'at', refreshToken: 'rt', expiresIn: 900 });
    expect(tokens.issueTokens).toHaveBeenCalled();
    // Le succès a reset le compteur → plus verrouillé.
    expect(await throttle.isLocked('victim@test.com')).toBe(false);
  });
});
