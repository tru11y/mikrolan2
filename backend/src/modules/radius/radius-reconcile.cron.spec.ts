import { RadiusReconcileCron } from './radius-reconcile.cron';
import { AuditAction } from '@prisma/client';

type Member = { routerId: string; radiusReadyAt: Date | null };

// staleUp  : vouchers de membres READY restés radiusDistributable=false (montée attendue).
// staleDown: vouchers de membres PENDING restés radiusDistributable=true (descente attendue).
function makeCron(opts: {
  radiusEnabled?: boolean;
  links?: { id: string; tenantId: string; members: Member[]; staleUp?: number; staleDown?: number }[];
  syncRejects?: boolean;
}) {
  const links = opts.links ?? [];
  const byId = new Map(links.map((l) => [l.id, l]));

  // Discrimine montée (where.radiusDistributable=false) vs descente (=true).
  const countFor = (where: any): number => {
    const l = byId.get(where.linkId);
    if (!l) return 0;
    return where.radiusDistributable === false ? (l.staleUp ?? 0) : (l.staleDown ?? 0);
  };

  const prisma = {
    routerLink: {
      findMany: jest.fn().mockResolvedValue(
        links.map((l) => ({ id: l.id, tenantId: l.tenantId, routers: l.members })),
      ),
    },
    voucher: {
      count: jest.fn(({ where }: any) => Promise.resolve(countFor(where))),
      updateMany: jest.fn(({ where }: any) => Promise.resolve({ count: countFor(where) })),
    },
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'RADIUS_ENABLED' ? (opts.radiusEnabled ?? true) : undefined,
    ),
  };
  const clientsSync = {
    sync: opts.syncRejects
      ? jest.fn().mockRejectedValue(new Error('spool down'))
      : jest.fn().mockResolvedValue(1),
  };
  const eventLog = { success: jest.fn().mockResolvedValue(undefined) };

  const cron = new RadiusReconcileCron(
    prisma as any,
    config as any,
    clientsSync as any,
    eventLog as any,
  );
  return { cron, prisma, config, clientsSync, eventLog };
}

const ready = (routerId: string): Member => ({ routerId, radiusReadyAt: new Date() });
const notReady = (routerId: string): Member => ({ routerId, radiusReadyAt: null });

describe('RadiusReconcileCron', () => {
  it('no-op si RADIUS_ENABLED=false', async () => {
    const { cron, clientsSync, prisma } = makeCron({ radiusEnabled: false });
    await cron.reconcile();
    expect(prisma.routerLink.findMany).not.toHaveBeenCalled();
    expect(clientsSync.sync).not.toHaveBeenCalled();
  });

  it('montée : membre READY avec vouchers restés false → resync + vouchers distribuables + audit', async () => {
    const { cron, clientsSync, prisma, eventLog } = makeCron({
      links: [{ id: 'l1', tenantId: 't1', members: [ready('r1'), ready('r2')], staleUp: 3 }],
    });
    await cron.reconcile();
    expect(clientsSync.sync).toHaveBeenCalledTimes(1);
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'l1', routerId: { in: ['r1', 'r2'] }, radiusDistributable: false },
      data: { radiusDistributable: true },
    });
    expect(eventLog.success).toHaveBeenCalledWith(
      AuditAction.PROVISION,
      'RouterLink',
      'l1',
      expect.objectContaining({ op: 'reconcile', up: 3 }),
      expect.objectContaining({ tenantId: 't1' }),
    );
  });

  it('descente : membre PENDING avec vouchers restés true → corrigés false (même sans push)', async () => {
    const { cron, clientsSync, prisma, eventLog } = makeCron({
      links: [{ id: 'l1', tenantId: 't1', members: [ready('r1'), notReady('r2')], staleDown: 4 }],
    });
    await cron.reconcile();
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'l1', routerId: { in: ['r2'] }, radiusDistributable: true },
      data: { radiusDistributable: false },
    });
    expect(eventLog.success).toHaveBeenCalledWith(
      AuditAction.PROVISION,
      'RouterLink',
      'l1',
      expect.objectContaining({ op: 'reconcile', down: 4 }),
      expect.objectContaining({ tenantId: 't1' }),
    );
    void clientsSync;
  });

  it('pas de divergence (membre READY, aucun voucher en retard) → aucune action', async () => {
    const { cron, clientsSync, prisma } = makeCron({
      links: [{ id: 'l1', tenantId: 't1', members: [ready('r1')], staleUp: 0, staleDown: 0 }],
    });
    await cron.reconcile();
    expect(clientsSync.sync).not.toHaveBeenCalled();
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
  });

  it('resync en échec → montée NON appliquée (fail-closed), pas d’audit succès', async () => {
    const { cron, clientsSync, prisma, eventLog } = makeCron({
      links: [{ id: 'l1', tenantId: 't1', members: [ready('r1')], staleUp: 2 }],
      syncRejects: true,
    });
    await cron.reconcile();
    expect(clientsSync.sync).toHaveBeenCalledTimes(1);
    // Montée bloquée : aucune mise à distribuable sans push réussi.
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
    expect(eventLog.success).not.toHaveBeenCalled();
  });
});
