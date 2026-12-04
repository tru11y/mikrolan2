import { createHash } from 'node:crypto';
import { TokenService } from './token.service';
import type { AuthEventsService } from './auth-events.service';

/**
 * Non-régression PR #175/#176 — faux logout hors-ligne.
 *
 * Bug verrouillé : un aléa réseau / état hors-ligne (jeton expiré renvoyé tard,
 * jeton absent ou illisible après reconnexion, double appel offline) ne doit
 * JAMAIS être traité par le backend comme une déconnexion. Côté serveur, cela
 * veut dire :
 *   - un refresh en échec (expiré / inconnu) renvoie 401 mais NE révoque NI la
 *     famille NI les autres sessions ;
 *   - logout ne révoque QUE le jeton présenté, jamais tout le compte.
 * Une régression ici reproduit la déconnexion automatique intempestive en prod.
 */

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const NOW = Date.now();
const FAMILY = 'fam-1';

function record(over: Record<string, unknown> = {}) {
  return {
    id: 'rt-1',
    userId: 'u1',
    family: FAMILY,
    tokenHash: sha('RAW-A'),
    revoked: false,
    rotatedAt: null,
    graceExpiresAt: null,
    createdAt: new Date(NOW - 60_000),
    expiresAt: new Date(NOW + 29 * 86_400_000),
    user: { id: 'u1', tenantId: 't1', role: 'OWNER', status: 'ACTIVE', tenant: { status: 'ACTIVE' } },
    ...over,
  };
}

function setup(found: unknown) {
  const prisma = {
    refreshToken: {
      findUnique: jest.fn().mockResolvedValue(found),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({}),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ tenantId: 't1' }) },
  };
  const jwt = { signAsync: jest.fn().mockResolvedValue('signed-access') };
  const config = {
    get: jest.fn().mockImplementation((k: string) =>
      k === 'JWT_ACCESS_TTL' ? 900 : k === 'JWT_REFRESH_TTL' ? 2592000 : k === 'AUTH_REFRESH_GRACE_SECONDS' ? 120 : 'secret',
    ),
  };
  const events = { record: jest.fn() };
  const service = new TokenService(prisma as never, jwt as never, config as never, events as unknown as AuthEventsService);
  return { service, prisma };
}

/** Révoquer la famille OU tous les jetons de l'utilisateur = déconnexion globale. Interdit ici. */
function expectNoBulkRevoke(prisma: { refreshToken: { updateMany: jest.Mock } }) {
  for (const call of prisma.refreshToken.updateMany.mock.calls) {
    const where = call[0].where as Record<string, unknown>;
    expect(where.family).toBeUndefined();
    expect(where.userId).toBeUndefined();
  }
}

describe('offline / transient refresh is never a logout (regression #175/#176)', () => {
  it('expired refresh returns 401 without revoking the family (regression #175/#176)', async () => {
    const { service, prisma } = setup(
      record({ expiresAt: new Date(NOW - 1_000), createdAt: new Date(NOW - 31 * 86_400_000) }),
    );

    await expect(service.rotate('RAW-A')).rejects.toMatchObject({ status: 401 });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expectNoBulkRevoke(prisma);
  });

  it('unknown/unreadable refresh token returns 401 and touches no session (regression #175/#176)', async () => {
    const { service, prisma } = setup(null);

    await expect(service.rotate('garbage-after-reconnect')).rejects.toMatchObject({ status: 401 });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expectNoBulkRevoke(prisma);
  });
});

describe('logout revokes only the presented token (regression #175/#176)', () => {
  it('logout does not cascade to the whole account (regression #175/#176)', async () => {
    const { service, prisma } = setup({
      userId: 'u1',
      family: FAMILY,
      user: { tenantId: 't1' },
    });

    await service.revoke('RAW-A');

    // Un seul updateMany, ciblé par empreinte du jeton — ni family ni userId.
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(1);
    const where = prisma.refreshToken.updateMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(where.tokenHash).toBe(sha('RAW-A'));
    expect(where.revoked).toBe(false);
    expectNoBulkRevoke(prisma);
  });

  it('logout d’un jeton déjà inconnu reste sans effet de bord (regression #175/#176)', async () => {
    const { service, prisma } = setup(null);

    await expect(service.revoke('RAW-A')).resolves.toBeUndefined();
    // Le updateMany reste borné au tokenHash (count 0), jamais élargi.
    const where = prisma.refreshToken.updateMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(where.tokenHash).toBe(sha('RAW-A'));
    expectNoBulkRevoke(prisma);
  });
});
