import { join, resolve } from 'node:path';
import { makeEventLogStub } from '../../common/testing/event-log.stub';
import { HttpException } from '@nestjs/common';
import { ManagementMode, Prisma } from '@prisma/client';
import { UserRole } from '@prisma/client';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getTenantContext } from '../../common/context/tenant-context';
import { RoutersService } from './routers.service';
import { RoutersController } from './routers.controller';
import { RolesGuard } from '../../common/guards/roles.guard';
import { createRouterSchema, updateRouterSchema } from './dto/router.schemas';

jest.mock('node:fs/promises', () => ({
  ...jest.requireActual('node:fs/promises'),
  rm: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../common/routeros/routeros-api.client', () => ({
  ...jest.requireActual('../../common/routeros/routeros-api.client'),
  withRouterOsApi: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../common/context/tenant-context', () => ({
  getTenantContext: jest.fn(() => ({
    tenantId: 'tenant-1',
    userId: 'user-1',
    role: 'ADMIN',
  })),
}));

function makePrisma() {
  const prisma = {
    router: {
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      delete: jest.fn(),
    },
    remotePeer: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn() },
    plan: { deleteMany: jest.fn() },
    voucher: { deleteMany: jest.fn() },
    session: { deleteMany: jest.fn() },
    ticketOrder: { count: jest.fn().mockResolvedValue(0) },
    auditLog: { create: jest.fn(), deleteMany: jest.fn() },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
  };
  // Le tx par défaut délègue aux mocks racine et couvre tous les modèles touchés
  // par hardCleanup (création/cleanup stale + suppression sans override explicite).
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      $executeRaw: prisma.$executeRaw,
      $queryRaw: jest.fn().mockResolvedValue([]),
      routerLinkMember: { deleteMany: jest.fn() },
      ticketVerifierAssignment: { deleteMany: jest.fn() },
      session: { deleteMany: jest.fn() },
      ticketOrder: { deleteMany: jest.fn() },
      voucher: { deleteMany: jest.fn() },
      ticketVault: { findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn() },
      voucherBatch: { deleteMany: jest.fn() },
      plan: { deleteMany: jest.fn() },
      notification: { deleteMany: jest.fn() },
      routerTelemetry: { deleteMany: jest.fn() },
      remoteTunnelSession: { deleteMany: jest.fn() },
      remotePeer: { deleteMany: jest.fn(), delete: jest.fn() },
      auditLog: { deleteMany: jest.fn() },
      router: { create: prisma.router.create, count: prisma.router.count, delete: jest.fn() },
    }),
  );
  return prisma as unknown;
}

function makeCrypto() {
  return { encrypt: jest.fn(() => 'encrypted'), decrypt: jest.fn() } as unknown;
}

function makeSubs() {
  return {
    isRemoteAllowed: jest.fn().mockResolvedValue(true),
    getEntitlement: jest.fn().mockResolvedValue({ routerLimit: null }),
  } as unknown;
}

function makeWg() {
  return { removePeer: jest.fn().mockResolvedValue(undefined), removeDnat: jest.fn().mockResolvedValue(undefined) } as unknown;
}

function makeService() {
  const prisma = makePrisma() as any;
  const crypto = makeCrypto() as any;
  const subs = makeSubs() as any;
  const wg = makeWg() as any;
  const eventLog = makeEventLogStub();
  const tunnelRegistry = { closeByPeer: jest.fn() } as any;
  const routerLinks = {
    planRouterRemoval: jest.fn().mockResolvedValue({ needsSync: false, activeLinkIds: [], disableOnDevice: false }),
    syncAfterRouterRemoval: jest.fn().mockResolvedValue(undefined),
  } as any;
  const gateway = { forget: jest.fn() } as any;
  return {
    service: new RoutersService(prisma, crypto, subs, wg, eventLog as any, tunnelRegistry, routerLinks, gateway),
    gateway,
    routerLinks,
    prisma,
    subs,
    crypto,
    wg,
    eventLog,
    tunnelRegistry,
  };
}

const PEER = {
  id: 'peer-1',
  routerId: 'r1',
  tenantId: 'tenant-1',
  wgPublicKey: 'pubkey-abc',
  wgIp: '10.8.0.2',
  allocatedPort: 40000,
  webfigPort: 80,
  sshPort: 22,
  winboxPort: 8291,
  accessSourceIp: '203.0.113.5',
};

const ROUTER = {
  id: 'r1',
  identity: 'MikroTik-01',
  alias: 'Café',
  model: 'RB750',
  localAddress: '192.168.88.1',
  mode: ManagementMode.LOCAL,
  health: 'UNKNOWN',
  lastHeartbeat: null,
  ticketTemplate: null,
  pushNotifications: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const routerOsApi = jest.requireMock('../../common/routeros/routeros-api.client') as { withRouterOsApi: jest.Mock };

beforeEach(() => {
  routerOsApi.withRouterOsApi.mockReset().mockResolvedValue(undefined);
});

describe('RoutersService', () => {
  describe('findAll', () => {
    it('returns all non-deleted routers', async () => {
      const { service, prisma } = makeService();
      prisma.router.findMany.mockResolvedValue([ROUTER]);

      const result = await service.findAll();

      expect(result).toHaveLength(1);
      expect(result[0].identity).toBe('MikroTik-01');
    });
  });

  describe('findOne', () => {
    it('returns a router', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);

      const result = await service.findOne('r1');
      expect(result.alias).toBe('Café');
    });

    it('throws 404 if not found', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(null);

      await expect(service.findOne('bad')).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('create', () => {
    it('creates a LOCAL router', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(null);
      prisma.router.create.mockResolvedValue(ROUTER);

      const result = await service.create({
        identity: 'MikroTik-01',
        localAddress: '192.168.88.1',
        mode: ManagementMode.LOCAL,
      });

      expect(result.identity).toBe('MikroTik-01');
    });

    it('throws ConflictException on duplicate identity', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(null);
      const err = new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: '5',
      });
      prisma.router.create.mockRejectedValue(err);

      await expect(
        service.create({
          identity: 'MikroTik-01',
          localAddress: '192.168.88.1',
          mode: ManagementMode.LOCAL,
        }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('non-régression : purge un ancien routeur soft-deleted de même identité avant de créer', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue({ id: 'stale-1' });
      prisma.router.create.mockResolvedValue({ ...ROUTER, credEncrypted: null });
      const deleted: unknown[] = [];
      const createTx = prisma.$transaction.getMockImplementation();
      prisma.$transaction
        .mockImplementationOnce(async (fn: any) =>
          fn({
            $queryRaw: jest.fn(),
            routerLinkMember: { deleteMany: jest.fn() },
            ticketVerifierAssignment: { deleteMany: jest.fn() },
            session: { deleteMany: jest.fn() },
            ticketOrder: { deleteMany: jest.fn() },
            voucher: { deleteMany: jest.fn() },
            ticketVault: { findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn() },
            voucherBatch: { deleteMany: jest.fn() },
            plan: { deleteMany: jest.fn() },
            notification: { deleteMany: jest.fn() },
            routerTelemetry: { deleteMany: jest.fn() },
            router: { delete: jest.fn(async (args: unknown) => { deleted.push(args); }) },
          }),
        )
        .mockImplementation(createTx);

      await service.create({ identity: 'MikroTik-01', localAddress: '192.168.88.1', mode: ManagementMode.LOCAL });

      expect(prisma.router.findFirst).toHaveBeenCalledWith({
        where: { identity: 'MikroTik-01', tenantId: 'tenant-1', deletedAt: { not: null } },
        select: { id: true },
      });
      expect(deleted).toEqual([{ where: { id: 'stale-1' } }]);
      expect(prisma.router.create).toHaveBeenCalled();
    });

    it('enforces router limit', async () => {
      const { service, prisma, subs } = makeService();
      subs.getEntitlement.mockResolvedValue({ routerLimit: 3 });
      prisma.router.count.mockResolvedValue(3);

      await expect(
        service.create({
          identity: 'New',
          localAddress: '192.168.88.2',
          mode: ManagementMode.LOCAL,
        }),
      ).rejects.toThrow(HttpException);
    });

    it('non-régression : le quota est compté sous verrou advisory du tenant, dans la transaction', async () => {
      const { service, prisma, subs } = makeService();
      subs.getEntitlement.mockResolvedValue({ routerLimit: 3 });
      prisma.router.create.mockResolvedValue(ROUTER);
      const order: string[] = [];
      prisma.$executeRaw.mockImplementation(async () => { order.push('lock'); return 1; });
      prisma.router.count.mockImplementation(async () => { order.push('count'); return 2; });
      prisma.router.create.mockImplementation(async () => { order.push('create'); return ROUTER; });

      await service.create({ identity: 'New', localAddress: '192.168.88.2' });

      const sql = prisma.$executeRaw.mock.calls[0][0] as Prisma.Sql;
      expect(sql.strings.join('')).toContain('pg_advisory_xact_lock');
      expect(sql.values).toContain('tenant-1');
      expect(order).toEqual(['lock', 'count', 'create']);
    });

    it('non-régression : deux créations simultanées ne dépassent pas la formule', async () => {
      const { service, prisma, subs } = makeService();
      subs.getEntitlement.mockResolvedValue({ routerLimit: 1 });
      // Base simulée : le verrou advisory sérialise les transactions jusqu'au commit.
      const rows: string[] = [];
      let lockTail: Promise<void> = Promise.resolve();
      prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
        let release = () => {};
        const tx = {
          $executeRaw: async () => {
            const previous = lockTail;
            lockTail = new Promise<void>((r) => { release = r; });
            await previous;
            return 1;
          },
          router: {
            count: async () => { await new Promise((r) => setImmediate(r)); return rows.length; },
            create: async ({ data }: { data: { identity: string } }) => { rows.push(data.identity); return { ...ROUTER, identity: data.identity }; },
          },
        };
        try {
          return await fn(tx);
        } finally {
          release();
        }
      });

      const results = await Promise.allSettled([
        service.create({ identity: 'A' }),
        service.create({ identity: 'B' }),
      ]);

      expect(rows).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    });

    it('formule illimitée → pas de verrou ni de comptage', async () => {
      const { service, prisma } = makeService();
      prisma.router.create.mockResolvedValue(ROUTER);

      await service.create({ identity: 'New' });

      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.router.count).not.toHaveBeenCalled();
    });

    it('non-régression : sans tenant → 400, aucune lecture ni création', async () => {
      (getTenantContext as jest.Mock).mockReturnValueOnce({ tenantId: undefined, userId: 'sa', role: 'SUPER_ADMIN' });
      const { service, prisma } = makeService();

      await expect(service.create({ identity: 'New' })).rejects.toMatchObject({ status: 400 });
      expect(prisma.router.findFirst).not.toHaveBeenCalled();
      expect(prisma.router.create).not.toHaveBeenCalled();
    });

    it('non-régression : mode REMOTE demandé à la création → ignoré, routeur LOCAL, pas de 400', async () => {
      const { service, prisma, subs } = makeService();
      subs.isRemoteAllowed.mockResolvedValue(false);
      prisma.router.create.mockResolvedValue(ROUTER);

      await service.create({ identity: 'Remote-01', localAddress: '10.0.0.1', mode: ManagementMode.REMOTE });

      expect('mode' in prisma.router.create.mock.calls[0][0].data).toBe(false);
    });
  });

  describe('createRouterSchema / updateRouterSchema — compat clients', () => {
    it('accepte encore `mode` (anciennes APK, console web)', () => {
      expect(createRouterSchema.safeParse({ identity: 'R1', mode: 'LOCAL' }).success).toBe(true);
      expect(createRouterSchema.safeParse({ identity: 'R1', mode: 'REMOTE' }).success).toBe(true);
      expect(updateRouterSchema.safeParse({ mode: 'REMOTE' }).success).toBe(true);
    });
  });

  describe('update', () => {
    it('updates alias', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      prisma.router.update.mockResolvedValue({});

      const updated = { ...ROUTER, alias: 'New Alias' };
      prisma.router.findFirst
        .mockResolvedValueOnce(ROUTER)
        .mockResolvedValueOnce(updated);

      await service.update('r1', { alias: 'New Alias' });
      expect(prisma.router.update).toHaveBeenCalled();
    });

    it.each([ManagementMode.REMOTE, ManagementMode.LOCAL])(
      'non-régression : mode %s envoyé par le tenant → ignoré (piloté par l’accès distant)',
      async (mode) => {
        const { service, prisma } = makeService();
        prisma.router.findFirst.mockResolvedValue(ROUTER);
        prisma.router.update.mockResolvedValue({});

        await service.update('r1', { alias: 'A', mode });

        expect('mode' in prisma.router.update.mock.calls[0][0].data).toBe(false);
      },
    );
  });

  describe('remove', () => {
    function makeTx(calls: string[], opts: { failOn?: string; vaults?: { storagePath: string }[] } = {}) {
      const step = (name: string) =>
        jest.fn(async (..._args: unknown[]) => {
          if (opts.failOn === name) throw new Error(`FK violation on ${name}`);
          calls.push(name);
        });
      return {
        $queryRaw: step('lock'),
        routerLinkMember: { deleteMany: step('routerLinkMember') },
        ticketVerifierAssignment: { deleteMany: step('ticketVerifierAssignment') },
        session: { deleteMany: step('session') },
        ticketOrder: { deleteMany: step('ticketOrder') },
        voucher: { deleteMany: step('voucher') },
        ticketVault: {
          findMany: jest.fn().mockResolvedValue(opts.vaults ?? []),
          deleteMany: step('ticketVault'),
        },
        voucherBatch: { deleteMany: step('voucherBatch') },
        plan: { deleteMany: step('plan') },
        notification: { deleteMany: step('notification') },
        routerTelemetry: { deleteMany: step('routerTelemetry') },
        remoteTunnelSession: { deleteMany: step('remoteTunnelSession') },
        remotePeer: { delete: step('remotePeer') },
        router: { delete: step('router') },
      };
    }

    it('deletes routerTelemetry before router to avoid FK violation', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      const txCalls: string[] = [];
      prisma.$transaction.mockImplementation(async (fn: any) => fn(makeTx(txCalls)));

      await service.remove('r1');

      expect(txCalls.indexOf('routerTelemetry')).toBeGreaterThanOrEqual(0);
      expect(txCalls.indexOf('routerTelemetry')).toBeLessThan(txCalls.indexOf('router'));
    });

    it('non-régression : purge les PDF archivés (TicketVault) avant leurs lots', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      const txCalls: string[] = [];
      const tx = makeTx(txCalls);
      prisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

      await service.remove('r1');

      expect(tx.ticketVault.deleteMany).toHaveBeenCalledWith({ where: { batch: { routerId: 'r1' } } });
      expect(txCalls.indexOf('ticketVault')).toBeLessThan(txCalls.indexOf('voucherBatch'));
    });

    it('non-régression : purge aussi les sessions ouvertes sur un autre routeur du lien', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      const txCalls: string[] = [];
      const tx = makeTx(txCalls);
      prisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

      await service.remove('r1');

      expect(tx.session.deleteMany).toHaveBeenCalledWith({
        where: { OR: [{ routerId: 'r1' }, { voucher: { routerId: 'r1' } }] },
      });
      expect(txCalls.indexOf('session')).toBeLessThan(txCalls.indexOf('voucher'));
    });

    it('non-régression : le tunnel n’est coupé qu’après la validation en base', async () => {
      const { service, prisma, wg, tunnelRegistry } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      prisma.remotePeer.findFirst.mockResolvedValue(PEER);
      const order: string[] = [];
      prisma.$transaction.mockImplementation(async (fn: any) => {
        const result = await fn(makeTx([]));
        order.push('commit');
        return result;
      });
      tunnelRegistry.closeByPeer.mockImplementation(() => { order.push('closeByPeer'); });
      wg.removePeer.mockImplementation(async () => { order.push('removePeer'); });

      await service.remove('r1');

      expect(order).toEqual(['commit', 'closeByPeer', 'removePeer']);
    });

    it('non-régression : libère l’entrée du cache live après le commit', async () => {
      const { service, prisma, gateway } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      const order: string[] = [];
      prisma.$transaction.mockImplementation(async (fn: any) => {
        const result = await fn(makeTx([]));
        order.push('commit');
        return result;
      });
      gateway.forget.mockImplementation(() => { order.push('forget'); });

      await service.remove('r1');

      expect(gateway.forget).toHaveBeenCalledWith('r1');
      expect(order).toEqual(['commit', 'forget']);
    });

    it('non-régression : transaction en échec → tunnel intact, aucun effet système', async () => {
      const { service, prisma, wg, tunnelRegistry, routerLinks, gateway } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      prisma.remotePeer.findFirst.mockResolvedValue(PEER);
      prisma.$transaction.mockImplementation(async (fn: any) => fn(makeTx([], { failOn: 'voucher' })));

      await expect(service.remove('r1')).rejects.toThrow('FK violation');

      expect(tunnelRegistry.closeByPeer).not.toHaveBeenCalled();
      expect(wg.removePeer).not.toHaveBeenCalled();
      expect(wg.removeDnat).not.toHaveBeenCalled();
      expect(routerLinks.syncAfterRouterRemoval).not.toHaveBeenCalled();
      expect(gateway.forget).not.toHaveBeenCalled();
    });

    it('non-régression : démonte le RADIUS après le commit (appareil, tunnel, puis clients.conf)', async () => {
      const { service, prisma, routerLinks, wg, crypto } = makeService();
      prisma.router.findFirst.mockResolvedValue({ ...ROUTER, credEncrypted: 'enc' });
      prisma.remotePeer.findFirst.mockResolvedValue({ ...PEER, status: 'ACTIVE' });
      crypto.decrypt.mockReturnValue(JSON.stringify({ username: 'admin', password: 'pw' }));
      const plan = { needsSync: true, activeLinkIds: ['link-1'], disableOnDevice: true };
      const order: string[] = [];
      routerLinks.planRouterRemoval.mockImplementation(async () => { order.push('plan'); return plan; });
      routerLinks.syncAfterRouterRemoval.mockImplementation(async () => { order.push('sync'); });
      routerOsApi.withRouterOsApi.mockImplementation(async () => { order.push('device'); });
      wg.removePeer.mockImplementation(async () => { order.push('removePeer'); });
      prisma.$transaction.mockImplementation(async (fn: any) => {
        const result = await fn(makeTx([]));
        order.push('commit');
        return result;
      });

      await service.remove('r1');

      expect(routerLinks.planRouterRemoval).toHaveBeenCalledWith('r1');
      expect(routerOsApi.withRouterOsApi).toHaveBeenCalledWith(
        expect.objectContaining({ host: PEER.wgIp, port: 8728, username: 'admin', password: 'pw' }),
        expect.any(Function),
      );
      expect(routerLinks.syncAfterRouterRemoval).toHaveBeenCalledWith(plan);
      // L'appareil est joint par le tunnel : forcément avant de retirer le peer.
      expect(order).toEqual(['plan', 'commit', 'device', 'removePeer', 'sync']);
    });

    it('non-régression : transaction en échec → use-radius jamais coupé sur l’appareil', async () => {
      const { service, prisma, routerLinks } = makeService();
      prisma.router.findFirst.mockResolvedValue({ ...ROUTER, credEncrypted: 'enc' });
      prisma.remotePeer.findFirst.mockResolvedValue({ ...PEER, status: 'ACTIVE' });
      routerLinks.planRouterRemoval.mockResolvedValue({ needsSync: true, activeLinkIds: ['link-1'], disableOnDevice: true });
      prisma.$transaction.mockImplementation(async (fn: any) => fn(makeTx([], { failOn: 'voucher' })));

      await expect(service.remove('r1')).rejects.toThrow('FK violation');

      expect(routerOsApi.withRouterOsApi).not.toHaveBeenCalled();
    });

    it('appareil injoignable : la suppression aboutit quand même', async () => {
      const { service, prisma, routerLinks, crypto } = makeService();
      prisma.router.findFirst.mockResolvedValue({ ...ROUTER, credEncrypted: 'enc' });
      prisma.remotePeer.findFirst.mockResolvedValue({ ...PEER, status: 'ACTIVE' });
      crypto.decrypt.mockReturnValue(JSON.stringify({ username: 'admin', password: 'pw' }));
      routerLinks.planRouterRemoval.mockResolvedValue({ needsSync: true, activeLinkIds: ['link-1'], disableOnDevice: true });
      routerOsApi.withRouterOsApi.mockRejectedValue(new Error('timeout'));
      prisma.$transaction.mockImplementation(async (fn: any) => fn(makeTx([])));

      await expect(service.remove('r1')).resolves.toEqual({ deleted: true });
      expect(routerLinks.syncAfterRouterRemoval).toHaveBeenCalled();
    });

    it('non-régression : verrouille les lignes parentes avant toute suppression (insertions concurrentes)', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      prisma.remotePeer.findFirst.mockResolvedValue(PEER);
      const txCalls: string[] = [];
      const tx = makeTx(txCalls);
      prisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

      await service.remove('r1');

      // Router, RemotePeer, Voucher, VoucherBatch.
      expect(txCalls.slice(0, 4)).toEqual(['lock', 'lock', 'lock', 'lock']);
      const sql = (tx.$queryRaw.mock.calls as unknown[][]).map((c) => (c[0] as string[]).join('?'));
      expect(sql[0]).toContain('"Router"');
      expect(sql.every((q) => q.includes('FOR UPDATE'))).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000, timeout: 60_000 });
    });

    it('un échec du plan RADIUS ne bloque pas la suppression et force un resync', async () => {
      const { service, prisma, routerLinks } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      routerLinks.planRouterRemoval.mockRejectedValue(new Error('db down'));
      routerLinks.syncAfterRouterRemoval.mockRejectedValue(new Error('spool failed'));
      prisma.$transaction.mockImplementation(async (fn: any) => fn(makeTx([])));

      await expect(service.remove('r1')).resolves.toEqual({ deleted: true });
      expect(routerLinks.syncAfterRouterRemoval).toHaveBeenCalledWith({ needsSync: true, activeLinkIds: [], disableOnDevice: false });
    });

    it('ne supprime jamais un fichier hors du coffre', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      prisma.$transaction.mockImplementation(async (fn: any) =>
        fn(makeTx([], { vaults: [{ storagePath: '../../etc/passwd' }] })),
      );
      const fsp = jest.requireMock('node:fs/promises') as { rm: jest.Mock };
      fsp.rm.mockClear();

      await service.remove('r1');

      expect(fsp.rm).not.toHaveBeenCalled();
    });

    it('supprime les fichiers PDF du coffre après le commit', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      const storagePath = join('private-uploads', 'ticket-vault', 'tenant-1', 'a.pdf');
      prisma.$transaction.mockImplementation(async (fn: any) => fn(makeTx([], { vaults: [{ storagePath }] })));
      const fsp = jest.requireMock('node:fs/promises') as { rm: jest.Mock };

      await service.remove('r1');

      expect(fsp.rm).toHaveBeenCalledWith(resolve(process.cwd(), storagePath), { force: true });
    });
  });

  describe('remove — achats en ligne en cours', () => {
    it('refuse tant qu\'une commande est payée ou en cours de paiement, sans rien supprimer', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      prisma.ticketOrder.count.mockResolvedValue(1);

      await expect(service.remove('r1')).rejects.toMatchObject({
        errorCode: 'ROUTER_HAS_PENDING_ORDERS',
      });
      expect(prisma.ticketOrder.count.mock.calls[0][0].where).toEqual({
        routerId: 'r1',
        OR: [{ status: 'PAID' }, { status: 'PENDING', providerPaymentId: { not: null } }],
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('supprime quand il ne reste que des commandes closes', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);

      await expect(service.remove('r1')).resolves.toEqual({ deleted: true });
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('le support peut supprimer malgré une commande en cours', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(ROUTER);
      prisma.ticketOrder.count.mockResolvedValue(1);

      await expect(service.removeForAdmin('tenant-1', 'r1')).resolves.toEqual({ deleted: true });
    });
  });

  describe('teardownRemotePeers — teardown WireGuard réel', () => {
    it('retire le peer de l’interface wg vivante (miroir de addPeer) après closeByPeer', async () => {
      const { service, wg, tunnelRegistry } = makeService();
      const order: string[] = [];
      tunnelRegistry.closeByPeer.mockImplementation(() => order.push('closeByPeer'));
      wg.removePeer.mockImplementation(async () => { order.push('removePeer'); });

      await service.teardownRemotePeers([PEER as any]);

      expect(tunnelRegistry.closeByPeer).toHaveBeenCalledWith('peer-1', 'REVOKED');
      expect(wg.removePeer).toHaveBeenCalledWith('pubkey-abc');
      expect(wg.removeDnat).toHaveBeenCalled();
      expect(order).toEqual(['closeByPeer', 'removePeer']);
    });

    it('idempotent : peer déjà absent (removePeer échoue) → pas d’exception, échec journalisé', async () => {
      const { service, wg, eventLog } = makeService();
      wg.removePeer.mockRejectedValue(new Error('peer not found'));

      await expect(service.teardownRemotePeers([PEER as any])).resolves.toBeUndefined();
      expect(eventLog.warning).toHaveBeenCalled();
    });
  });
});

describe('RoutersService — credentials RouterOS côté serveur', () => {
  const CREDS = { username: 'admin', password: 'S3cret-pass!' };

  it('création avec credentials → credEncrypted chiffré, jamais de plaintext en base', async () => {
    const { service, prisma, crypto } = makeService();
    prisma.router.findFirst.mockResolvedValue(null);
    prisma.router.create.mockResolvedValue({ ...ROUTER, credEncrypted: 'encrypted' });

    const result = await service.create({
      identity: 'MikroTik-01',
      localAddress: '192.168.88.1',
      mode: ManagementMode.LOCAL,
      credentials: CREDS,
    });

    expect(crypto.encrypt).toHaveBeenCalledWith(JSON.stringify(CREDS));
    const written = prisma.router.create.mock.calls[0][0];
    expect(written.data.credEncrypted).toBe('encrypted');
    expect(JSON.stringify(written)).not.toContain(CREDS.password);
    expect(result.hasCredentials).toBe(true);
    expect(JSON.stringify(result)).not.toContain(CREDS.password);
    expect('credEncrypted' in result).toBe(false);
  });

  it('routeur sans credentials → hasCredentials=false', async () => {
    const { service, prisma } = makeService();
    prisma.router.findFirst.mockResolvedValue({ ...ROUTER, credEncrypted: null });

    expect((await service.findOne('r1')).hasCredentials).toBe(false);
  });

  it('findAll/findOne ne renvoient jamais credEncrypted', async () => {
    const { service, prisma } = makeService();
    prisma.router.findMany.mockResolvedValue([{ ...ROUTER, credEncrypted: 'blob' }]);
    prisma.router.findFirst.mockResolvedValue({ ...ROUTER, credEncrypted: 'blob' });

    const [listed] = await service.findAll();
    const one = await service.findOne('r1');
    for (const r of [listed, one]) {
      expect('credEncrypted' in r).toBe(false);
      expect(r.hasCredentials).toBe(true);
    }
  });

  it('reconfiguration → credEncrypted remplacé par le nouveau chiffré', async () => {
    const { service, prisma, crypto } = makeService();
    crypto.encrypt.mockReturnValue('encrypted-v2');
    prisma.router.findFirst.mockResolvedValue({ ...ROUTER, credEncrypted: 'encrypted-v2' });
    prisma.router.update.mockResolvedValue({});

    await service.update('r1', { credentials: CREDS });

    const data = prisma.router.update.mock.calls[0][0].data;
    expect(data.credEncrypted).toBe('encrypted-v2');
    expect(JSON.stringify(data)).not.toContain(CREDS.password);
  });

  it('credentials: null → efface credEncrypted', async () => {
    const { service, prisma } = makeService();
    prisma.router.findFirst.mockResolvedValue({ ...ROUTER, credEncrypted: null });
    prisma.router.update.mockResolvedValue({});

    await service.update('r1', { credentials: null });

    expect(prisma.router.update.mock.calls[0][0].data.credEncrypted).toBeNull();
  });

  it('routeur d’un autre tenant (invisible) → 404, aucune écriture ni lecture de secret', async () => {
    const { service, prisma, crypto } = makeService();
    prisma.router.findFirst.mockResolvedValue(null);

    await expect(service.update('other', { credentials: CREDS })).rejects.toMatchObject({ status: 404 });
    await expect(service.getCredentials('other')).rejects.toMatchObject({ status: 404 });
    expect(prisma.router.update).not.toHaveBeenCalled();
    expect(crypto.decrypt).not.toHaveBeenCalled();
  });
});

describe('GET /routers/:id/credentials — restauration LAN (ADMIN)', () => {
  const SECRET = { username: 'admin', password: 'S3cret-pass!' };

  function ctxFor(role: UserRole): ExecutionContext {
    return {
      getHandler: () => RoutersController.prototype.getCredentials,
      getClass: () => RoutersController,
      switchToHttp: () => ({ getRequest: () => ({ user: { role, tenantId: 'tenant-1' } }) }),
    } as unknown as ExecutionContext;
  }

  it('ADMIN du bon tenant → accès autorisé, secret renvoyé, lecture filtrée par tenantId', async () => {
    const guard = new RolesGuard(new Reflector());
    expect(guard.canActivate(ctxFor(UserRole.ADMIN))).toBe(true);
    expect(guard.canActivate(ctxFor(UserRole.OWNER))).toBe(true);

    const { service, prisma, crypto } = makeService();
    crypto.decrypt.mockReturnValue(JSON.stringify(SECRET));
    prisma.router.findFirst.mockResolvedValue({ id: 'r1', credEncrypted: 'blob', localAddress: '192.168.88.1:8728' });

    const res = await service.getCredentials('r1');

    expect(res).toEqual({ ...SECRET, host: '192.168.88.1:8728' });
    expect(prisma.router.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'r1', tenantId: 'tenant-1' });
  });

  it('utilisateur non ADMIN (MEMBER) → refusé', () => {
    const guard = new RolesGuard(new Reflector());
    expect(() => guard.canActivate(ctxFor(UserRole.MEMBER))).toThrow();
  });

  it('ADMIN d’un autre tenant → 404, aucun déchiffrement ni audit', async () => {
    const { service, prisma, crypto, eventLog } = makeService();
    prisma.router.findFirst.mockResolvedValue(null);

    await expect(service.getCredentials('foreign')).rejects.toMatchObject({ status: 404 });
    expect(crypto.decrypt).not.toHaveBeenCalled();
    expect(eventLog.emit).not.toHaveBeenCalled();
  });

  it('SUPER_ADMIN sans tenant → 404, aucune lecture ni déchiffrement ni audit', async () => {
    (getTenantContext as jest.Mock).mockReturnValueOnce({ tenantId: undefined, userId: 'sa', role: 'SUPER_ADMIN' });
    const { service, prisma, crypto, eventLog } = makeService();
    prisma.router.findFirst.mockResolvedValue({ id: 'r1', credEncrypted: 'blob', localAddress: null });

    await expect(service.getCredentials('r1')).rejects.toMatchObject({ status: 404 });
    expect(prisma.router.findFirst).not.toHaveBeenCalled();
    expect(crypto.decrypt).not.toHaveBeenCalled();
    expect(eventLog.emit).not.toHaveBeenCalled();
  });

  it('lecture réussie → audit DOWNLOAD créé', async () => {
    const { service, prisma, crypto, eventLog } = makeService();
    crypto.decrypt.mockReturnValue(JSON.stringify(SECRET));
    prisma.router.findFirst.mockResolvedValue({ id: 'r1', credEncrypted: 'blob', localAddress: null });

    await service.getCredentials('r1');

    expect(eventLog.emit).toHaveBeenCalledTimes(1);
    expect(eventLog.emit.mock.calls[0][0]).toMatchObject({
      action: 'DOWNLOAD',
      entityType: 'Router',
      entityId: 'r1',
      outcome: 'SUCCESS',
    });
  });

  it('l’audit ne contient jamais le password ni le username', async () => {
    const { service, prisma, crypto, eventLog } = makeService();
    crypto.decrypt.mockReturnValue(JSON.stringify(SECRET));
    prisma.router.findFirst.mockResolvedValue({ id: 'r1', credEncrypted: 'blob', localAddress: null });

    await service.getCredentials('r1');

    const logged = JSON.stringify(eventLog.emit.mock.calls);
    expect(logged).not.toContain(SECRET.password);
    expect(logged).not.toContain(SECRET.username);
  });

  it('routeur sans identifiants → null explicite, sans audit', async () => {
    const { service, prisma, crypto, eventLog } = makeService();
    prisma.router.findFirst.mockResolvedValue({ id: 'r1', credEncrypted: null, localAddress: null });

    await expect(service.getCredentials('r1')).resolves.toBeNull();
    expect(crypto.decrypt).not.toHaveBeenCalled();
    expect(eventLog.emit).not.toHaveBeenCalled();
  });
});
