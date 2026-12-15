import { rm, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { TenantPurgeService } from './tenant-purge.service';

jest.mock('node:fs/promises', () => ({ unlink: jest.fn(), rm: jest.fn() }));
const unlinkMock = unlink as jest.Mock;
const rmMock = rm as jest.Mock;

describe('TenantPurgeService.purgeTenant', () => {
  const calls: string[] = [];
  const deleteManyArgs: Record<string, unknown> = {};

  // Lignes renvoyées par tx.<model>.findMany (relevés faits dans la transaction).
  const findManyRows: Record<string, unknown[]> = {};

  const tx = new Proxy(
    {},
    {
      get: (_t, model: string) => ({
        deleteMany: jest.fn(async (args: unknown) => {
          calls.push(`${model}.deleteMany`);
          deleteManyArgs[model] = args;
          return { count: 2 };
        }),
        delete: jest.fn(async () => {
          calls.push(`${model}.delete`);
          return {};
        }),
        findMany: jest.fn(async () => {
          calls.push(`${model}.findMany`);
          return findManyRows[model] ?? [];
        }),
      }),
    },
  );

  // Les grosses tables (session, voucher) sont vidées hors transaction : findMany
  // renvoie vide d'emblée → la boucle de drainage s'arrête sans rien supprimer.
  const emptyChunkDelegate = {
    findMany: jest.fn(async () => [] as { id: string }[]),
    deleteMany: jest.fn(async () => ({ count: 0 })),
  };

  const prisma = {
    session: emptyChunkDelegate,
    voucher: emptyChunkDelegate,
    $transaction: jest.fn(async (fn: (c: unknown) => Promise<void>) => fn(tx)),
  };
  const routers = {
    listTenantRemotePeers: jest.fn().mockResolvedValue([{ id: 'peer-1' }]),
    teardownRemotePeers: jest.fn().mockResolvedValue(undefined),
  };
  const rgpdExport = { exportTenant: jest.fn().mockResolvedValue('/exports/tenant-t1.json') };
  const radiusSync = { sync: jest.fn().mockResolvedValue(0) };

  beforeEach(() => {
    calls.length = 0;
    for (const k of Object.keys(findManyRows)) delete findManyRows[k];
    for (const k of Object.keys(deleteManyArgs)) delete deleteManyArgs[k];
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation(async (fn: (c: unknown) => Promise<void>) => fn(tx));
    routers.listTenantRemotePeers.mockResolvedValue([{ id: 'peer-1' }]);
    routers.teardownRemotePeers.mockResolvedValue(undefined);
    rgpdExport.exportTenant.mockResolvedValue('/exports/tenant-t1.json');
    radiusSync.sync.mockResolvedValue(0);
    unlinkMock.mockResolvedValue(undefined);
    rmMock.mockResolvedValue(undefined);
  });

  function build() {
    return new TenantPurgeService(prisma as any, routers as any, rgpdExport as any, radiusSync as any);
  }

  const vaultRoot = resolve(process.cwd(), 'private-uploads', 'ticket-vault');

  it('exporte, relève les peers, valide la transaction, puis seulement coupe WireGuard', async () => {
    const order: string[] = [];
    rgpdExport.exportTenant.mockImplementation(async () => {
      order.push('export');
      return '/exports/tenant-t1.json';
    });
    routers.listTenantRemotePeers.mockImplementation(async () => {
      order.push('list-peers');
      return [{ id: 'peer-1' }];
    });
    routers.teardownRemotePeers.mockImplementation(async () => {
      order.push('wg-teardown');
    });
    prisma.$transaction.mockImplementation(async (fn: (c: unknown) => Promise<void>) => {
      await fn(tx);
      order.push('commit');
    });

    const res = await build().purgeTenant('t1');

    expect(order).toEqual(['export', 'list-peers', 'commit', 'wg-teardown']);
    expect(routers.teardownRemotePeers).toHaveBeenCalledWith([{ id: 'peer-1' }]);
    expect(calls[calls.length - 1]).toBe('tenant.delete');
    expect(res.exportPath).toBe('/exports/tenant-t1.json');
  });

  it('retire les commandes en ligne et le compte marchand avant les forfaits, routeurs et tenant qu\'ils référencent', async () => {
    await build().purgeTenant('t1');
    const at = (call: string) => calls.indexOf(call);
    expect(at('ticketOrder.deleteMany')).toBeGreaterThanOrEqual(0);
    expect(at('merchantAccount.deleteMany')).toBeGreaterThanOrEqual(0);
    for (const parent of ['plan.deleteMany', 'router.deleteMany', 'tenant.delete']) {
      expect(at('ticketOrder.deleteMany')).toBeLessThan(at(parent));
    }
    expect(at('merchantAccount.deleteMany')).toBeLessThan(at('tenant.delete'));
  });

  it('non-régression : transaction en échec → WireGuard intact', async () => {
    prisma.$transaction.mockRejectedValue(new Error('FK violation'));

    await expect(build().purgeTenant('t1')).rejects.toThrow('FK violation');

    expect(routers.teardownRemotePeers).not.toHaveBeenCalled();
  });

  it('supprime les enfants FK (ticketMessage, remotePeer, user) avant le tenant', async () => {
    await build().purgeTenant('t1');
    const tenantIdx = calls.indexOf('tenant.delete');
    for (const child of ['ticketMessage.deleteMany', 'remotePeer.deleteMany', 'router.deleteMany', 'user.deleteMany']) {
      expect(calls.indexOf(child)).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf(child)).toBeLessThan(tenantIdx);
    }
    // FK RESTRICT : les sessions de tunnel doivent partir avant leur peer.
    expect(calls.indexOf('remoteTunnelSession.deleteMany')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('remoteTunnelSession.deleteMany')).toBeLessThan(calls.indexOf('remotePeer.deleteMany'));
  });

  it('agrège les compteurs de lignes supprimées par table', async () => {
    const res = await build().purgeTenant('t1');
    expect(res.counts.user).toBe(2);
    expect(res.counts.tenant).toBe(1);
  });

  // Non-régression : un voucher/session inséré entre la pré-purge et la
  // transaction faisait échouer voucherBatch.deleteMany (FK RESTRICT).
  it('revide sessions puis vouchers du tenant DANS la transaction, avant voucherBatch', async () => {
    await build().purgeTenant('t1');
    const iSession = calls.indexOf('session.deleteMany');
    const iVoucher = calls.indexOf('voucher.deleteMany');
    expect(iSession).toBeGreaterThanOrEqual(0);
    expect(iSession).toBeLessThan(iVoucher);
    expect(iVoucher).toBeLessThan(calls.indexOf('voucherBatch.deleteMany'));
    expect(deleteManyArgs.session).toEqual({ where: { tenantId: 't1' } });
    expect(deleteManyArgs.voucher).toEqual({ where: { tenantId: 't1' } });
  });

  // Non-régression : les PasswordResetCode (indexés par e-mail) survivaient à la purge.
  it('supprime les codes de reset des e-mails du tenant avant les utilisateurs', async () => {
    findManyRows.user = [{ email: 'a@x.com' }, { email: 'b@x.com' }];
    const res = await build().purgeTenant('t1');
    expect(deleteManyArgs.passwordResetCode).toEqual({ where: { email: { in: ['a@x.com', 'b@x.com'] } } });
    expect(calls.indexOf('passwordResetCode.deleteMany')).toBeLessThan(calls.indexOf('user.deleteMany'));
    expect(res.counts.passwordResetCode).toBe(2);
  });

  // Non-régression : les fichiers (PDF du coffre, preuves) restaient sur disque.
  it('supprime après le commit les PDF du coffre, les preuves et le dossier coffre du tenant', async () => {
    findManyRows.ticketVault = [{ storagePath: join('private-uploads', 'ticket-vault', 't1', 'a.pdf') }];
    findManyRows.paymentProof = [{ imageUrl: '/private-uploads/proofs/p1.jpg' }];
    const order: string[] = [];
    prisma.$transaction.mockImplementation(async (fn: (c: unknown) => Promise<void>) => {
      await fn(tx);
      order.push('commit');
    });
    unlinkMock.mockImplementation(async () => {
      order.push('unlink');
    });

    await build().purgeTenant('t1');

    expect(order).toEqual(['commit', 'unlink', 'unlink']);
    expect(calls.indexOf('ticketVault.findMany')).toBeLessThan(calls.indexOf('ticketVault.deleteMany'));
    expect(calls.indexOf('paymentProof.findMany')).toBeLessThan(calls.indexOf('paymentProof.deleteMany'));
    expect(unlinkMock).toHaveBeenCalledWith(join(vaultRoot, 't1', 'a.pdf'));
    expect(unlinkMock).toHaveBeenCalledWith(resolve(process.cwd(), 'private-uploads', 'proofs', 'p1.jpg'));
    expect(rmMock).toHaveBeenCalledWith(join(vaultRoot, 't1'), { recursive: true, force: true });
  });

  it('ignore un chemin hors du coffre ou une preuve invalide (anti path traversal)', async () => {
    findManyRows.ticketVault = [
      { storagePath: join('private-uploads', 'ticket-vault', '..', '..', 'etc', 'x.pdf') },
      { storagePath: join('private-uploads', 'ticket-vault', 't1', 'not-a-pdf.txt') },
    ];
    findManyRows.paymentProof = [{ imageUrl: '/private-uploads/proofs/../../secret.jpg.txt' }];

    await build().purgeTenant('t1');

    expect(unlinkMock).not.toHaveBeenCalled();
  });

  it('ne supprime pas de dossier coffre pour un tenantId non conforme', async () => {
    await build().purgeTenant('..');
    expect(rmMock).not.toHaveBeenCalled();
  });

  it('un échec de suppression de fichier est journalisé, jamais propagé', async () => {
    findManyRows.ticketVault = [{ storagePath: join('private-uploads', 'ticket-vault', 't1', 'a.pdf') }];
    unlinkMock.mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));
    rmMock.mockRejectedValue(new Error('busy'));

    await expect(build().purgeTenant('t1')).resolves.toMatchObject({ exportPath: '/exports/tenant-t1.json' });
    expect(radiusSync.sync).toHaveBeenCalled();
  });

  // Non-régression : les blocs NAS des routeurs purgés restaient dans clients.conf.
  it('resynchronise les clients RADIUS après le commit, en best-effort', async () => {
    const order: string[] = [];
    prisma.$transaction.mockImplementation(async (fn: (c: unknown) => Promise<void>) => {
      await fn(tx);
      order.push('commit');
    });
    radiusSync.sync.mockImplementation(async () => {
      order.push('radius-sync');
      throw new Error('spool not writable');
    });

    await expect(build().purgeTenant('t1')).resolves.toBeDefined();
    expect(order).toEqual(['commit', 'radius-sync']);
  });

  it('transaction en échec : ni fichiers supprimés ni sync RADIUS', async () => {
    findManyRows.ticketVault = [{ storagePath: join('private-uploads', 'ticket-vault', 't1', 'a.pdf') }];
    prisma.$transaction.mockImplementation(async (fn: (c: unknown) => Promise<void>) => {
      await fn(tx);
      throw new Error('FK violation');
    });

    await expect(build().purgeTenant('t1')).rejects.toThrow('FK violation');
    expect(unlinkMock).not.toHaveBeenCalled();
    expect(rmMock).not.toHaveBeenCalled();
    expect(radiusSync.sync).not.toHaveBeenCalled();
  });
});

describe('TenantPurgeService.previewPurge', () => {
  const countCalls: string[] = [];
  const mutationCalls: string[] = [];
  const findManyCalls: string[] = [];

  // Toute table ciblée répond count()=3, sauf tenant=1 (la ligne elle-même).
  // Les méthodes mutantes sont présentes mais tracées : le test échoue si l'une
  // est appelée.
  const prisma = new Proxy(
    {},
    {
      get: (_t, model: string) => ({
        count: jest.fn(async () => {
          countCalls.push(model);
          return model === 'tenant' ? 1 : 3;
        }),
        deleteMany: jest.fn(async () => {
          mutationCalls.push(`${model}.deleteMany`);
          return { count: 0 };
        }),
        delete: jest.fn(async () => {
          mutationCalls.push(`${model}.delete`);
          return {};
        }),
        // Lecture autorisée (e-mails pour passwordResetCode), mais tracée.
        findMany: jest.fn(async () => {
          findManyCalls.push(model);
          return [{ email: 'a@x.com' }];
        }),
      }),
    },
  );
  const routers = { listTenantRemotePeers: jest.fn(), teardownRemotePeers: jest.fn() };
  const rgpdExport = { exportTenant: jest.fn() };
  const radiusSync = { sync: jest.fn() };

  beforeEach(() => {
    countCalls.length = 0;
    mutationCalls.length = 0;
    findManyCalls.length = 0;
    jest.clearAllMocks();
  });

  function build() {
    return new TenantPurgeService(prisma as any, routers as any, rgpdExport as any, radiusSync as any);
  }

  it('n\'appelle QUE des count() : aucune mutation, pas de teardown WG, pas d\'export', async () => {
    await build().previewPurge('t1');
    expect(mutationCalls).toEqual([]);
    expect(routers.listTenantRemotePeers).not.toHaveBeenCalled();
    expect(routers.teardownRemotePeers).not.toHaveBeenCalled();
    expect(rgpdExport.exportTenant).not.toHaveBeenCalled();
    expect(radiusSync.sync).not.toHaveBeenCalled();
    expect(findManyCalls).toEqual(['user']);
    expect(countCalls.length).toBeGreaterThan(0);
  });

  it('couvre les mêmes tables que purgeTenant (dont relations) et agrège le total', async () => {
    const res = await build().previewPurge('t1');
    for (const table of ['session', 'voucher', 'ticketMessage', 'remoteTunnelSession', 'remotePeer', 'router', 'refreshToken', 'passwordResetCode', 'user', 'tenant']) {
      expect(countCalls).toContain(table);
    }
    expect(res.counts.user).toBe(3);
    expect(res.counts.tenant).toBe(1);
    expect(res.total).toBe(Object.values(res.counts).reduce((s, n) => s + n, 0));
  });

  it('omet les tables vides (count=0)', async () => {
    const empty = {
      count: jest.fn(async () => 0),
      findMany: jest.fn(async () => []),
    };
    const emptyPrisma = new Proxy({}, { get: () => empty });
    const res = new TenantPurgeService(emptyPrisma as any, routers as any, rgpdExport as any, radiusSync as any);
    const out = await res.previewPurge('t1');
    expect(out.counts).toEqual({});
    expect(out.total).toBe(0);
  });
});
