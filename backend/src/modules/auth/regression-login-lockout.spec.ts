import { UserRole, UserStatus } from '@prisma/client';
import * as argon2 from 'argon2';
import { AuthService } from './auth.service';
import { LoginThrottleService } from './login-throttle.service';

/**
 * Non-régression verrouillage de connexion.
 *
 * PR #154 (origine) : après N échecs, rejet AVANT lookup DB + argon2 (anti
 * épuisement CPU / brute-force), puis déverrouillage au login réussi.
 *
 * Audit 2026-12-13 (durcissement) : le compteur unique par e-mail permettait à
 * un TIERS non authentifié de verrouiller n'importe quel compte (DoS) et
 * bloquait aussi les connexions OAuth. Désormais deux verrous distincts :
 *  - par IP (`login:ip:<ip>`) sur le chemin mot de passe, avant argon2 ;
 *  - par compte MFA (`login:mfa:<email>`), armé seulement après mot de passe
 *    valide + code TOTP faux.
 * INCR+EXPIRE atomiques (eval Lua) : plus de verrou permanent si EXPIRE échoue.
 */

const MAX_FAILURES = 10;
const WINDOW_SECONDS = 15 * 60;
const IP = '203.0.113.7';

/** Faux Redis en mémoire : get/del + eval atomique (incr puis expire si 1er). */
function fakeRedis() {
  const store = new Map<string, string>();
  const ttl = new Map<string, number>();
  return {
    store,
    ttl,
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    eval: jest.fn(async (_lua: string, _n: number, k: string, ttlArg: string) => {
      const n = Number(store.get(k) ?? '0') + 1;
      store.set(k, String(n));
      if (n === 1) ttl.set(k, Number(ttlArg));
      return n;
    }),
    del: jest.fn(async (k: string) => {
      store.delete(k);
      ttl.delete(k);
      return 1;
    }),
  };
}

describe('LoginThrottleService — verrous IP et MFA', () => {
  it('verrou IP : se pose au seuil, se lève au reset', async () => {
    const throttle = new LoginThrottleService(fakeRedis() as never);
    for (let i = 0; i < MAX_FAILURES - 1; i++) await throttle.recordIpFailure(IP);
    expect(await throttle.isIpLocked(IP)).toBe(false);
    await throttle.recordIpFailure(IP);
    expect(await throttle.isIpLocked(IP)).toBe(true);
    await throttle.resetIp(IP);
    expect(await throttle.isIpLocked(IP)).toBe(false);
  });

  it('TTL armé une seule fois, atomiquement avec l’INCR (regression #154 + audit-p2 lockout)', async () => {
    const redis = fakeRedis();
    const throttle = new LoginThrottleService(redis as never);
    await throttle.recordIpFailure(IP);
    await throttle.recordIpFailure(IP);
    // eval (incr+expire) appelé à chaque échec ; TTL fixé une fois à la fenêtre.
    expect(redis.eval).toHaveBeenCalledTimes(2);
    expect(redis.ttl.get('login:ip:203.0.113.7')).toBe(WINDOW_SECONDS);
    expect(redis.store.get('login:ip:203.0.113.7')).toBe('2');
  });

  it('fail-open : une panne Redis ne verrouille jamais (regression #154)', async () => {
    const redis = fakeRedis();
    redis.get.mockRejectedValueOnce(new Error('redis down'));
    const throttle = new LoginThrottleService(redis as never);
    expect(await throttle.isIpLocked(IP)).toBe(false);
  });

  it('verrou MFA keyé par e-mail, indépendant du verrou IP (regression audit-p2 lockout)', async () => {
    const redis = fakeRedis();
    const throttle = new LoginThrottleService(redis as never);
    for (let i = 0; i < MAX_FAILURES; i++) await throttle.recordMfaFailure('victim@test.com');
    expect(await throttle.isMfaLocked('victim@test.com')).toBe(true);
    // Le verrou MFA n'affecte pas le verrou IP et réciproquement.
    expect(await throttle.isIpLocked(IP)).toBe(false);
  });
});

describe('AuthService.login — verrou par IP', () => {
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

  // Compte SANS MFA : assertMfaWithThrottle est un no-op, le test isole le verrou IP.
  const activeUser = {
    id: 'u1',
    tenantId: 't1',
    role: UserRole.OWNER,
    status: UserStatus.ACTIVE,
    passwordHash: '',
    emailVerifiedAt: new Date(),
    totpEnabledAt: null,
    totpSecretEnc: null,
  };

  beforeAll(() => {
    activeUser.passwordHash = PASSWORD_HASH;
  });

  it('une IP verrouillée est rejetée avant tout lookup DB ou argon2 (regression #154)', async () => {
    const throttle = new LoginThrottleService(fakeRedis() as never);
    for (let i = 0; i < MAX_FAILURES; i++) await throttle.recordIpFailure(IP);

    const { service, prisma } = build(throttle, activeUser);

    await expect(
      service.login({ email: 'victim@test.com', password: PASSWORD }, IP),
    ).rejects.toMatchObject({ status: 401 });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('un tiers ne peut PAS verrouiller le compte de la victime : elle se connecte depuis une autre IP (regression audit-p2 lockout)', async () => {
    const throttle = new LoginThrottleService(fakeRedis() as never);
    // L'attaquant martèle de mauvais mots de passe depuis SON IP → son IP se verrouille.
    const attackerIp = '198.51.100.9';
    for (let i = 0; i < MAX_FAILURES; i++) await throttle.recordIpFailure(attackerIp);
    expect(await throttle.isIpLocked(attackerIp)).toBe(true);

    // La victime, depuis une IP propre, se connecte normalement.
    const { service, tokens } = build(throttle, activeUser);
    const res = await service.login({ email: 'victim@test.com', password: PASSWORD }, '192.0.2.50');
    expect(res).toMatchObject({ accessToken: 'at' });
    expect(tokens.issueTokens).toHaveBeenCalled();
  });

  it('les échecs mot de passe n’arment QUE la clé IP, jamais une clé compte (regression audit-p2 lockout)', async () => {
    const redis = fakeRedis();
    const throttle = new LoginThrottleService(redis as never);
    const { service } = build(throttle, null); // user inconnu → échec pré-identité

    await expect(
      service.login({ email: 'victim@test.com', password: 'wrong' }, IP),
    ).rejects.toMatchObject({ status: 401 });

    const keys = [...redis.store.keys()];
    expect(keys).toEqual(['login:ip:203.0.113.7']);
    expect(keys.some((k) => k.startsWith('login:mfa:') || k.startsWith('login:fail:'))).toBe(false);
  });

  it('un login réussi réinitialise le compteur IP (regression #154)', async () => {
    const throttle = new LoginThrottleService(fakeRedis() as never);
    for (let i = 0; i < MAX_FAILURES - 1; i++) await throttle.recordIpFailure(IP);

    const { service } = build(throttle, activeUser);
    await service.login({ email: 'victim@test.com', password: PASSWORD }, IP);

    expect(await throttle.isIpLocked(IP)).toBe(false);
  });
});
