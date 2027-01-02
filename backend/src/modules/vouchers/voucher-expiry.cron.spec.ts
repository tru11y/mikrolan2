import { HttpStatus } from '@nestjs/common';
import { ManagementMode } from '@prisma/client';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { VoucherExpiryCron } from './voucher-expiry.cron';

const now = new Date('2026-08-15T12:00:00Z');
const ago = (min: number) => new Date(now.getTime() - min * 60_000);

// Durées distinctes de forfait des lignes simulées (ce que renvoie plan.findMany distinct).
const durationsOf = (rows: unknown[]) => {
  const set = new Set((rows as Array<{ plan: { durationMinutes: number } }>).map((r) => r.plan.durationMinutes));
  return [...set].map((durationMinutes) => ({ durationMinutes }));
};

const remoteRouter = { mode: ManagementMode.REMOTE, deletedAt: null, credEncrypted: 'x', health: 'HEALTHY' };
const roamingOn = (routerId: string, router: Record<string, unknown> = remoteRouter) => ({
  routerId, status: 'ACTIVE', router,
});

beforeEach(() => {
  process.env.VOUCHER_EXPIRY_CUT_MODE = 'on';
});
afterEach(() => {
  delete process.env.VOUCHER_EXPIRY_CUT_MODE;
});

function setup(rows: unknown[], runImpl?: () => Promise<void>) {
  const prisma = {
    voucher: { findMany: jest.fn().mockResolvedValue(rows), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    session: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    plan: { findMany: jest.fn().mockResolvedValue(durationsOf(rows)) },
  };
  const remote = { run: jest.fn(runImpl ?? (async () => undefined)) };
  const eventLog = { success: jest.fn().mockResolvedValue(undefined) };
  const cron = new VoucherExpiryCron(prisma as never, remote as never, eventLog as never);
  return { cron, prisma, remote, eventLog };
}

const row = (over: Record<string, unknown>) => ({
  id: 'v1', code: 'ABC', tenantId: 't1', routerId: 'r1', mikrotikId: '*1', usedAt: ago(100),
  plan: { durationMinutes: 60 }, router: { mode: ManagementMode.REMOTE }, sessions: [roamingOn('r1')],
  ...over,
});

describe('VoucherExpiryCron', () => {
  it('removes expired REMOTE voucher from router then persists expiresAt', async () => {
    const { cron, prisma, remote } = setup([row({})]);
    expect(await cron.run(now)).toBe(1);
    expect(remote.run).toHaveBeenCalledTimes(1);
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { expiresAt: ago(40) } }),
    );
  });

  it('supprime par nom : un .id réattribué à un autre client reste intact', async () => {
    // Le `.id` *1 mémorisé pour ABC désigne maintenant l'utilisateur d'un autre client.
    const replies: Record<string, Array<Record<string, string>>> = {
      '/ip/hotspot/user/print': [{ '.id': '*7', name: 'ABC' }],
      '/ip/hotspot/active/print': [{ '.id': '*9', user: 'ABC' }],
    };
    const command = jest.fn(async (words: string[]) => replies[words[0]!] ?? []);
    const { cron, remote } = setup([row({})]);
    remote.run.mockImplementation((async (_id: string, fn: (c: unknown) => Promise<void>) => fn({ command })) as never);
    expect(await cron.run(now)).toBe(1);
    const removals = command.mock.calls.map(([w]) => w).filter((w) => w[0]!.endsWith('/remove'));
    expect(removals).toEqual([
      ['/ip/hotspot/user/remove', '=.id=*7'],
      ['/ip/hotspot/active/remove', '=.id=*9'],
    ]);
  });

  it('skips vouchers still within duration', async () => {
    const { cron, remote, prisma } = setup([row({ usedAt: ago(10) })]);
    expect(await cron.run(now)).toBe(0);
    expect(remote.run).not.toHaveBeenCalled();
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
  });

  it('LOCAL router: DB only, no router call', async () => {
    const { cron, remote, prisma } = setup([row({ router: { mode: ManagementMode.LOCAL } })]);
    expect(await cron.run(now)).toBe(1);
    expect(remote.run).not.toHaveBeenCalled();
    expect(prisma.voucher.updateMany).toHaveBeenCalled();
  });

  it('router failure: nothing persisted, retried next tick', async () => {
    const { cron, prisma } = setup([row({})], async () => { throw new Error('timeout'); });
    expect(await cron.run(now)).toBe(0);
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
  });

  it('router failure: other vouchers of the same router are skipped this tick (no timeout pile-up)', async () => {
    const rows = [row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c', routerId: 'r2' })];
    const { cron, remote, prisma } = setup(rows, async () => { throw new Error('timeout'); });
    expect(await cron.run(now)).toBe(0);
    // r1 tried once (a), b skipped, r2 tried once (c) -> 2 router calls, not 3
    expect(remote.run).toHaveBeenCalledTimes(2);
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
  });

  it('failed router goes on cooldown, retried only after the delay', async () => {
    const { cron, prisma, remote } = setup([row({})], async () => { throw new Error('timeout'); });
    await cron.run(now);
    await cron.run(new Date(now.getTime() + 60_000));
    expect(prisma.voucher.findMany.mock.calls[1][0].where.routerId).toEqual({ notIn: ['r1'] });
    remote.run.mockImplementation(async () => undefined);
    await cron.run(new Date(now.getTime() + 16 * 60_000));
    expect(prisma.voucher.findMany.mock.calls[2][0].where.routerId).toEqual({ notIn: [] });
  });

  it('success on a router clears its cooldown', async () => {
    let fail = true;
    const { cron, prisma } = setup([row({})], async () => { if (fail) throw new Error('x'); });
    await cron.run(now);
    fail = false;
    expect(await cron.run(new Date(now.getTime() + 16 * 60_000))).toBe(1);
    await cron.run(new Date(now.getTime() + 17 * 60_000));
    expect(prisma.voucher.findMany.mock.calls[2][0].where.routerId).toEqual({ notIn: [] });
  });

  it('query excludes offline / credential-less REMOTE routers but keeps LOCAL and DEGRADED (sonde)', async () => {
    const { cron, prisma } = setup([row({ usedAt: ago(10) })]);
    await cron.run(now);
    const where = prisma.voucher.findMany.mock.calls[0][0].where;
    expect(where.router.deletedAt).toBeNull();
    expect(where.router.OR).toEqual([
      { mode: ManagementMode.LOCAL },
      { mode: ManagementMode.REMOTE, credEncrypted: { not: null }, health: { not: 'OFFLINE' } },
    ]);
  });

  it('coupe aussi le routeur où le ticket est connecté en roaming', async () => {
    const sessions = [roamingOn('r2')];
    const { cron, remote } = setup([row({ code: 'ABC', sessions })]);
    expect(await cron.run(now)).toBe(1);
    expect(remote.run.mock.calls.map((c: unknown[]) => c[0])).toEqual(['r1', 'r2']);
  });

  it('roaming non pilotable : ignoré, l’échéance est actée sur le routeur d’origine', async () => {
    const sessions = [roamingOn('r2', { ...remoteRouter, credEncrypted: null }), roamingOn('r3', { ...remoteRouter, health: 'OFFLINE' })];
    const { cron, remote } = setup([row({ sessions })]);
    expect(await cron.run(now)).toBe(1);
    expect(remote.run.mock.calls.map((c: unknown[]) => c[0])).toEqual(['r1']);
  });

  it('ticket sans utilisateur ni session sur son routeur : acté sans appel routeur', async () => {
    const { cron, remote } = setup([row({ mikrotikId: null, sessions: [] })]);
    expect(await cron.run(now)).toBe(1);
    expect(remote.run).not.toHaveBeenCalled();
  });

  it('roaming en panne : le ticket attend la fin de la pause au lieu de revenir chaque minute', async () => {
    const { cron, remote, prisma } = setup([row({ sessions: [roamingOn('r2')] })]);
    remote.run.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('timeout'));
    await cron.run(now);
    await cron.run(new Date(now.getTime() + 60_000));
    expect(prisma.voucher.findMany.mock.calls[1][0].where.id.notIn).toEqual(['v1']);
  });

  it('un routeur en panne n’empêche pas la coupure des autres, sans acter l’échéance', async () => {
    const sessions = [roamingOn('r2')];
    const { cron, remote, prisma } = setup([row({ sessions })]);
    remote.run.mockRejectedValueOnce(new Error('timeout'));
    expect(await cron.run(now)).toBe(0);
    expect(remote.run).toHaveBeenCalledTimes(2);
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
  });

  it('erreur Prisma : pas de cooldown, retenté au passage suivant', async () => {
    const error = Object.assign(new Error('pool timeout'), { name: 'PrismaClientKnownRequestError' });
    const { cron, remote } = setup([row({})], async () => { throw error; });
    await cron.run(now);
    await cron.run(new Date(now.getTime() + 60_000));
    expect(remote.run).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['supprimé', { mode: ManagementMode.REMOTE, deletedAt: now }],
    ['local', { mode: ManagementMode.LOCAL, deletedAt: null }],
  ])('routeur de roaming %s : ignoré, l’échéance est actée', async (_label, router) => {
    const { cron, remote } = setup([row({ sessions: [roamingOn('r2', router)] })]);
    expect(await cron.run(now)).toBe(1);
    expect(remote.run.mock.calls.map((c: unknown[]) => c[0])).toEqual(['r1']);
  });

  it('commande refusée pour un ticket : les autres tickets du routeur passent', async () => {
    const { cron, prisma, remote } = setup([row({ id: 'a' }), row({ id: 'b' })]);
    remote.run.mockRejectedValueOnce(
      new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.ROUTER_COMMAND_REFUSED, 'refus'),
    );
    expect(await cron.run(now)).toBe(1);
    await cron.run(new Date(now.getTime() + 60_000));
    expect(prisma.voucher.findMany.mock.calls[1][0].where.id).toEqual({ notIn: ['a'] });
    expect(prisma.voucher.findMany.mock.calls[1][0].where.routerId).toEqual({ notIn: [] });
  });

  it('ticket en erreur inattendue : le suivant est quand même traité', async () => {
    const broken = row({ id: 'a', sessions: null });
    const { cron } = setup([broken, row({ id: 'b' })]);
    expect(await cron.run(now)).toBe(1);
  });

  it('interrupteur absent : la coupure est active', async () => {
    delete process.env.VOUCHER_EXPIRY_CUT_MODE;
    const { cron, remote } = setup([row({})]);
    expect(await cron.run(now)).toBe(1);
    expect(remote.run).toHaveBeenCalled();
  });

  it.each(['dry', 'ON', 'off'])('interrupteur %s : ni routeur ni écriture', async (value) => {
    process.env.VOUCHER_EXPIRY_CUT_MODE = value;
    const { cron, remote, prisma, eventLog } = setup([row({})]);
    expect(await cron.run(now)).toBe(0);
    expect(await cron.enforceExpiry()).toBe(0);
    expect(remote.run).not.toHaveBeenCalled();
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
    expect(prisma.session.updateMany).not.toHaveBeenCalled();
    expect(eventLog.success).not.toHaveBeenCalled();
  });

  describe('starvation : les expirés ne restent pas derrière des tickets non expirés', () => {
    interface Row { id: string; tenantId: string; routerId: string; mikrotikId: string; usedAt: Date; expiresAt: Date | null; plan: { durationMinutes: number }; router: { mode: ManagementMode }; sessions: unknown[] }
    type Clause = { plan: { durationMinutes: number }; usedAt: { lte: Date } };

    // Base simulée qui applique réellement where / orderBy / take, comme PostgreSQL.
    function fakeDb(rows: Row[], runImpl: () => Promise<void> = async () => undefined) {
      const prisma = {
        plan: { findMany: jest.fn().mockResolvedValue(durationsOf(rows)) },
        voucher: {
          findMany: jest.fn(async (args: { where: { OR: Clause[]; routerId: { notIn: string[] } }; take: number }) => {
            const { OR, routerId } = args.where;
            return rows
              .filter((r) => r.expiresAt === null && !routerId.notIn.includes(r.routerId))
              .filter((r) => OR.some((c) => r.plan.durationMinutes === c.plan.durationMinutes && r.usedAt.getTime() <= c.usedAt.lte.getTime()))
              .sort((a, b) => a.usedAt.getTime() - b.usedAt.getTime())
              .slice(0, args.take);
          }),
          updateMany: jest.fn(async (args: { where: { id: string }; data: { expiresAt: Date } }) => {
            const r = rows.find((x) => x.id === args.where.id);
            if (r) r.expiresAt = args.data.expiresAt;
            return { count: r ? 1 : 0 };
          }),
        },
        session: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      };
      const remote = { run: jest.fn(runImpl) };
      const eventLog = { success: jest.fn().mockResolvedValue(undefined) };
      const cron = new VoucherExpiryCron(prisma as never, remote as never, eventLog as never);
      return { cron, prisma, remote };
    }

    const mk = (id: string, usedAgoMin: number, durationMinutes: number, routerId = 'r1'): Row => ({
      id, tenantId: 't1', routerId, mikrotikId: `*${id}`, usedAt: ago(usedAgoMin), expiresAt: null,
      plan: { durationMinutes }, router: { mode: ManagementMode.REMOTE }, sessions: [],
    });

    // 500 tickets de 3 jours utilisés il y a 2 à 3 jours (non expirés, plus anciens), puis
    // 100 tickets de 60 min utilisés il y a 2 h (expirés) : rang SQL > 500.
    const nonExpired = (n: number) => Array.from({ length: n }, (_, i) => mk(`n${i}`, 2 * 24 * 60 + i, 4320));
    const expired = (n: number) => Array.from({ length: n }, (_, i) => mk(`e${i}`, 120 + (i % 10), 60));

    it('500 non expirés + 100 expirés au-delà du rang 200 : les 100 expirés sont traités', async () => {
      const rows = [...nonExpired(500), ...expired(100)];
      const { cron } = fakeDb(rows);
      expect(await cron.run(now)).toBe(100);
      expect(rows.filter((r) => r.id.startsWith('e')).every((r) => r.expiresAt !== null)).toBe(true);
      expect(rows.filter((r) => r.id.startsWith('n')).every((r) => r.expiresAt === null)).toBe(true);
    });

    it('la taille de lot reste 200 : 300 expirés = 200 puis 100 au passage suivant', async () => {
      const rows = [...nonExpired(500), ...expired(300)];
      const { cron } = fakeDb(rows);
      expect(await cron.run(now)).toBe(200);
      expect(await cron.run(now)).toBe(100);
      expect(await cron.run(now)).toBe(0);
    });

    it('aucun forfait enregistré : rien à faire, aucune requête de tickets', async () => {
      const { cron, prisma } = fakeDb([]);
      expect(await cron.run(now)).toBe(0);
      expect(prisma.voucher.findMany).not.toHaveBeenCalled();
    });

    it('la requête borne chaque durée de forfait par now - durée', async () => {
      const rows = [mk('a', 10, 60), mk('b', 10, 4320)];
      const { cron, prisma } = fakeDb(rows);
      await cron.run(now);
      const where = prisma.voucher.findMany.mock.calls[0]![0].where;
      expect(where.OR).toEqual(
        expect.arrayContaining([
          { plan: { durationMinutes: 60 }, usedAt: { lte: ago(60) } },
          { plan: { durationMinutes: 4320 }, usedAt: { lte: ago(4320) } },
        ]),
      );
    });

    describe('non-régression volumes', () => {
      const done = (rows: Row[], prefix: string) =>
        rows.filter((r) => r.id.startsWith(prefix)).every((r) => r.expiresAt !== null);

      it('300 valides devant 500 expirés : 200 + 200 + 100 sur passages successifs, puis plus rien', async () => {
        const rows = [...nonExpired(300), ...expired(500)];
        const { cron } = fakeDb(rows);
        expect(await cron.run(now)).toBe(200);
        expect(await cron.run(now)).toBe(200);
        expect(await cron.run(now)).toBe(100);
        expect(await cron.run(now)).toBe(0);
        expect(done(rows, 'e')).toBe(true);
        expect(rows.filter((r) => r.id.startsWith('n')).every((r) => r.expiresAt === null)).toBe(true);
      });

      it('lot plein : exactement 200 expirés = 1 passage, le suivant est vide', async () => {
        const rows = [...nonExpired(300), ...expired(200)];
        const { cron } = fakeDb(rows);
        expect(await cron.run(now)).toBe(200);
        expect(await cron.run(now)).toBe(0);
      });

      it('1000 expirés : arriéré résorbé en 5 passages de 200, aucun doublon de traitement', async () => {
        const rows = [...nonExpired(500), ...expired(1000)];
        const { cron, remote } = fakeDb(rows);
        for (let i = 0; i < 5; i += 1) expect(await cron.run(now)).toBe(200);
        expect(await cron.run(now)).toBe(0);
        expect(done(rows, 'e')).toBe(true);
        expect(remote.run).toHaveBeenCalledTimes(1000);
      });

      it('250 échecs permanents sur un routeur : terminaison garantie, 1 seul appel routeur par passage', async () => {
        const bad = Array.from({ length: 250 }, (_, i) => mk(`bad${i}`, 600 + i, 60, 'r1'));
        const good = Array.from({ length: 50 }, (_, i) => mk(`e${i}`, 120 + i, 60, 'r2'));
        const rows = [...bad, ...good];
        const { cron, remote } = fakeDb(rows, async () => {
          throw new Error('timeout');
        });
        // r1 échoue en premier (tickets les plus anciens) : un seul appel, puis cooldown.
        expect(await cron.run(now)).toBe(0);
        expect(remote.run).toHaveBeenCalledTimes(1);
        // passage suivant : r1 exclu, r2 traité (échoue aussi ici -> 1 appel), pas de boucle.
        await cron.run(new Date(now.getTime() + 60_000));
        expect(remote.run).toHaveBeenCalledTimes(2);
        expect(rows.every((r) => r.expiresAt === null)).toBe(true);
      });

      it('routeur en échec permanent : r2 sain finit traité pendant que r1 reste en cooldown', async () => {
        const bad = Array.from({ length: 250 }, (_, i) => mk(`bad${i}`, 600 + i, 60, 'r1'));
        const good = Array.from({ length: 50 }, (_, i) => mk(`e${i}`, 120 + i, 60, 'r2'));
        const rows = [...bad, ...good];
        const { cron, remote } = fakeDb(rows, async () => {
          throw new Error('timeout');
        });
        remote.run.mockImplementation(async () => {
          // échec uniquement pour r1 : r2 réussit
        });
        remote.run.mockRejectedValueOnce(new Error('timeout')); // 1er appel = r1
        await cron.run(now);
        expect(await cron.run(new Date(now.getTime() + 60_000))).toBe(50);
        expect(done(rows, 'e')).toBe(true);
        expect(rows.filter((r) => r.id.startsWith('bad')).every((r) => r.expiresAt === null)).toBe(true);
      });

      it('cooldown 15 min : exclu à 14 min 59, retenté à 15 min pile', async () => {
        const rows = [mk('a', 120, 60)];
        const { cron, prisma, remote } = fakeDb(rows, async () => {
          throw new Error('timeout');
        });
        await cron.run(now);
        expect(remote.run).toHaveBeenCalledTimes(1);
        await cron.run(new Date(now.getTime() + 14 * 60_000 + 59_000));
        expect(remote.run).toHaveBeenCalledTimes(1);
        expect(prisma.voucher.findMany.mock.calls.at(-1)![0].where.routerId).toEqual({ notIn: ['r1'] });
        await cron.run(new Date(now.getTime() + 15 * 60_000));
        expect(remote.run).toHaveBeenCalledTimes(2);
      });

      it('aucun routeur sain : un échec par routeur au maximum par passage (pas de boucle infinie)', async () => {
        const rows = Array.from({ length: 400 }, (_, i) => mk(`e${i}`, 120 + i, 60, `r${i % 10}`));
        const { cron, remote } = fakeDb(rows, async () => {
          throw new Error('down');
        });
        expect(await cron.run(now)).toBe(0);
        expect(remote.run.mock.calls.length).toBeLessThanOrEqual(10);
      });
    });
  });
});
