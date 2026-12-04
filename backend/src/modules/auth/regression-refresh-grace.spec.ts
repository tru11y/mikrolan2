import { createHash } from 'node:crypto';
import { TokenService } from './token.service';
import type { AuthEventsService } from './auth-events.service';

/**
 * Non-régression PR #153 — fenêtre de grâce du refresh token.
 *
 * Bug verrouillé : un refresh rejoué pendant la fenêtre de grâce (réponse HTTP
 * perdue, double requête, rotation concurrente entre deux onglets/appareils)
 * ne doit JAMAIS déconnecter l'utilisateur. Le serveur doit réémettre des
 * jetons valides et NE PAS révoquer la famille. Toute régression ici fait
 * sauter les sessions en prod au moindre aléa réseau.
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

interface Opts {
  claimCount?: number;
  successor?: { createdAt: Date; revoked?: boolean } | null;
  fresh?: unknown;
  grace?: number;
}

function setup(found: unknown, opts: Opts = {}) {
  const findUnique = jest.fn();
  findUnique.mockResolvedValue(found);
  if (opts.fresh !== undefined) findUnique.mockResolvedValueOnce(found).mockResolvedValueOnce(opts.fresh);
  const prisma = {
    refreshToken: {
      findUnique,
      findFirst: jest.fn().mockResolvedValue(opts.successor ?? null),
      updateMany: jest.fn().mockImplementation(({ where }: { where: { id?: string; family?: string } }) =>
        Promise.resolve({ count: where.id ? (opts.claimCount ?? 1) : 2 }),
      ),
      create: jest.fn().mockResolvedValue({}),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ tenantId: 't1' }) },
  };
  const jwt = { signAsync: jest.fn().mockResolvedValue('signed-access') };
  const grace = opts.grace ?? 120;
  const config = {
    get: jest.fn().mockImplementation((k: string) =>
      k === 'JWT_ACCESS_TTL' ? 900 : k === 'JWT_REFRESH_TTL' ? 2592000 : k === 'AUTH_REFRESH_GRACE_SECONDS' ? grace : 'secret',
    ),
  };
  const events = { record: jest.fn() };
  const service = new TokenService(prisma as never, jwt as never, config as never, events as unknown as AuthEventsService);
  return { service, prisma, events };
}

/** La révocation de famille = déconnexion de toutes les sessions. On vérifie qu'elle n'arrive PAS. */
function expectFamilyNotRevoked(prisma: { refreshToken: { updateMany: jest.Mock } }) {
  expect(prisma.refreshToken.updateMany).not.toHaveBeenCalledWith(
    expect.objectContaining({ where: { family: FAMILY, revoked: false } }),
  );
}

describe('refresh grace period (regression #153)', () => {
  it('refresh grace period does not log out — réponse perdue, successeur non consommé (regression #153)', async () => {
    const { service, prisma } = setup(
      record({ revoked: true, graceExpiresAt: new Date(NOW + 90_000) }),
      { successor: { createdAt: new Date(NOW - 4_000), revoked: false } },
    );

    const next = await service.rotate('RAW-A');

    // Jetons réémis : la session survit.
    expect(next.accessToken).toBe('signed-access');
    expect(next.refreshToken).toEqual(expect.any(String));
    expectFamilyNotRevoked(prisma);
  });

  it('refresh grace period does not log out — deux refresh concurrents, le perdant garde sa session (regression #153)', async () => {
    const fresh = record({ revoked: true, graceExpiresAt: new Date(NOW + 90_000) });
    const { service, prisma } = setup(record(), {
      claimCount: 0, // perdant de la rotation atomique concurrente
      fresh,
      successor: { createdAt: new Date(NOW - 500), revoked: false },
    });

    const next = await service.rotate('RAW-A');

    expect(next.accessToken).toBe('signed-access');
    expectFamilyNotRevoked(prisma);
  });

  it('refresh grace period does not log out — rejeu à la toute fin de fenêtre encore toléré (regression #153)', async () => {
    const { service, prisma } = setup(
      record({ revoked: true, graceExpiresAt: new Date(NOW + 1_000) }),
      { successor: { createdAt: new Date(NOW - 1_000), revoked: false } },
    );

    await expect(service.rotate('RAW-A')).resolves.toMatchObject({ accessToken: 'signed-access' });
    expectFamilyNotRevoked(prisma);
  });

  it('garde-fou : hors de la grâce, un vrai rejeu révoque bien la famille (le filet #153 reste borné)', async () => {
    const { service, prisma } = setup(
      record({ revoked: true, graceExpiresAt: new Date(NOW - 86_400_000) }),
      { successor: { createdAt: new Date(NOW - 3 * 86_400_000), revoked: false } },
    );

    await expect(service.rotate('RAW-A')).rejects.toMatchObject({ status: 401 });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { family: FAMILY, revoked: false } }),
    );
  });
});
