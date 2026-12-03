import { RadiusReconcileCron } from './radius-reconcile.cron';
import { AuditAction, RouterLinkAuthMode, RouterLinkStatus } from '@prisma/client';

type Member = { radiusReadyAt: Date | null };

function makeCron(opts: {
  radiusEnabled?: boolean;
  links?: { id: string; tenantId: string; members: Member[]; staleVouchers: number }[];
  syncRejects?: boolean;
}) {
  const links = opts.links ?? [];
  const byId = new Map(links.map((l) => [l.id, l]));

  const prisma = {
    routerLink: {
      findMany: jest.fn().mockResolvedValue(
        links.map((l) => ({ id: l.id, tenantId: l.tenantId })),
      ),
    },
    routerLinkMember: {
      count: jest.fn(({ where }: any) => {
        const l = byId.get(where.linkId);
        if (!l) return Promise.resolve(0);
        const n = where.radiusReadyAt
          ? l.members.filter((m) => m.radiusReadyAt !== null).length
          : l.members.length;
        return Promise.resolve(n);
      }),
    },
    voucher: {
      count: jest.fn(({ where }: any) =>
        Promise.resolve(byId.get(where.linkId)?.staleVouchers ?? 0),
      ),
      updateMany: jest.fn(({ where }: any) =>
        Promise.resolve({ count: byId.get(where.linkId)?.staleVouchers ?? 0 }),
      ),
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

const ready = (): Member => ({ radiusReadyAt: new Date() });
const notReady = (): Member => ({ radiusReadyAt: null });

describe('RadiusReconcileCron', () => {
  it('no-op si RADIUS_ENABLED=false', async () => {
    const { cron, clientsSync, prisma } = makeCron({ radiusEnabled: false });
    await cron.reconcile();
    expect(prisma.routerLink.findMany).not.toHaveBeenCalled();
    expect(clientsSync.sync).not.toHaveBeenCalled();
  });

  it('divergence détectée (tous prêts, vouchers non distribuables) → resync + vouchers distribuables + audit', async () => {
    const { cron, clientsSync, prisma, eventLog } = makeCron({
      links: [{ id: 'l1', tenantId: 't1', members: [ready(), ready()], staleVouchers: 3 }],
    });
    await cron.reconcile();
    expect(clientsSync.sync).toHaveBeenCalledTimes(1);
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'l1', radiusDistributable: false },
      data: { radiusDistributable: true },
    });
    expect(eventLog.success).toHaveBeenCalledWith(
      AuditAction.PROVISION,
      'RouterLink',
      'l1',
      expect.objectContaining({ op: 'reconcile', total: 2, ready: 2 }),
      expect.objectContaining({ tenantId: 't1' }),
    );
  });

  it('pas de divergence (tous prêts, aucun voucher en retard) → aucune action', async () => {
    const { cron, clientsSync, prisma } = makeCron({
      links: [{ id: 'l1', tenantId: 't1', members: [ready(), ready()], staleVouchers: 0 }],
    });
    await cron.reconcile();
    expect(clientsSync.sync).not.toHaveBeenCalled();
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
  });

  it('un membre non prêt → pas de divergence, aucun resync', async () => {
    const { cron, clientsSync, prisma } = makeCron({
      links: [{ id: 'l1', tenantId: 't1', members: [ready(), notReady()], staleVouchers: 5 }],
    });
    await cron.reconcile();
    expect(clientsSync.sync).not.toHaveBeenCalled();
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
  });

  it('resync en échec → vouchers laissés non distribuables (fail-closed), pas d’audit succès', async () => {
    const { cron, clientsSync, prisma, eventLog } = makeCron({
      links: [{ id: 'l1', tenantId: 't1', members: [ready()], staleVouchers: 2 }],
      syncRejects: true,
    });
    await cron.reconcile();
    expect(clientsSync.sync).toHaveBeenCalledTimes(1);
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
    expect(eventLog.success).not.toHaveBeenCalled();
  });
});
