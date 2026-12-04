import { RadiusReconcileCron } from './radius-reconcile.cron';
import { AuditAction, ManagementMode } from '@prisma/client';

type Member = { routerId: string; radiusReadyAt: Date | null };
type PendingMember = {
  id: string;
  routerId: string;
  tenantId: string;
  radiusReadyAt: null;
  radiusLastAttemptAt: Date | null;
  radiusAttempts: number;
  router: { mode: ManagementMode };
};

// staleUp  : vouchers de membres READY restés radiusDistributable=false (montée attendue).
// staleDown: vouchers de membres PENDING restés radiusDistributable=true (descente attendue).
// pendingMembers : membres PENDING candidats à l'auto-provisioning (passe de retry).
function makeCron(opts: {
  radiusEnabled?: boolean;
  links?: {
    id: string;
    tenantId: string;
    members: Member[];
    staleUp?: number;
    staleDown?: number;
    pendingMembers?: PendingMember[];
  }[];
  syncRejects?: boolean;
  peerActive?: boolean;
  provisionResult?: boolean | boolean[];
  claimCount?: number;
}) {
  const links = opts.links ?? [];
  const byId = new Map(links.map((l) => [l.id, l]));

  const countFor = (where: any): number => {
    const l = byId.get(where.linkId);
    if (!l) return 0;
    return where.radiusDistributable === false ? (l.staleUp ?? 0) : (l.staleDown ?? 0);
  };

  const prisma = {
    routerLink: {
      // Discrimine la requête d'auto-provisioning (select.routers.where présent,
      // filtre radiusReadyAt=null) de celle de détection de divergence.
      findMany: jest.fn(({ select }: any) =>
        Promise.resolve(
          select?.routers?.where !== undefined
            ? links.map((l) => ({ id: l.id, routers: l.pendingMembers ?? [] }))
            : links.map((l) => ({ id: l.id, tenantId: l.tenantId, routers: l.members })),
        ),
      ),
    },
    routerLinkMember: {
      updateMany: jest.fn().mockResolvedValue({ count: opts.claimCount ?? 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
    remotePeer: {
      findFirst: jest
        .fn()
        .mockResolvedValue(opts.peerActive === false ? null : { id: 'peer-1' }),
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

  const provision = Array.isArray(opts.provisionResult)
    ? (() => {
        const seq = [...opts.provisionResult];
        return jest.fn(() => Promise.resolve(seq.shift() ?? false));
      })()
    : jest.fn().mockResolvedValue(opts.provisionResult ?? true);
  const routerLinks = {
    provisionMember: provision,
    radiusProvisionContext: jest
      .fn()
      .mockReturnValue({ server: '10.20.0.1', interimUpdate: '30s' }),
  };
  const alerts = { emit: jest.fn().mockResolvedValue(true) };

  const cron = new RadiusReconcileCron(
    prisma as any,
    config as any,
    clientsSync as any,
    eventLog as any,
    routerLinks as any,
    alerts as any,
  );
  return { cron, prisma, config, clientsSync, eventLog, routerLinks, alerts };
}

const ready = (routerId: string): Member => ({ routerId, radiusReadyAt: new Date() });
const notReady = (routerId: string): Member => ({ routerId, radiusReadyAt: null });

function pending(
  id: string,
  routerId: string,
  extra: Partial<PendingMember> = {},
): PendingMember {
  return {
    id,
    routerId,
    tenantId: 't1',
    radiusReadyAt: null,
    radiusLastAttemptAt: null,
    radiusAttempts: 0,
    router: { mode: ManagementMode.REMOTE },
    ...extra,
  };
}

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
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
    expect(eventLog.success).not.toHaveBeenCalled();
  });
});

describe('RadiusReconcileCron — auto-provisioning des membres PENDING', () => {
  it('retry réussi → provisionMember + reset des tentatives + push clients.conf', async () => {
    const { cron, routerLinks, prisma, clientsSync } = makeCron({
      links: [
        { id: 'l1', tenantId: 't1', members: [ready('r1')], pendingMembers: [pending('m1', 'r1')] },
      ],
      provisionResult: true,
    });
    await cron.reconcile();
    expect(routerLinks.provisionMember).toHaveBeenCalledWith(
      'l1',
      { id: 'm1', routerId: 'r1', radiusReadyAt: null },
      { server: '10.20.0.1', interimUpdate: '30s' },
    );
    expect(prisma.routerLinkMember.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { radiusAttempts: 0, radiusLastErrorCode: null },
    });
    expect(clientsSync.sync).toHaveBeenCalled();
  });

  it('backoff respecté → pas de nouvelle tentative avant l’échéance', async () => {
    const recent = new Date(Date.now() - 60 * 1000); // 1 min, mais délai attendu = 2^3 min
    const { cron, routerLinks, prisma } = makeCron({
      links: [
        {
          id: 'l1',
          tenantId: 't1',
          members: [notReady('r1')],
          pendingMembers: [
            pending('m1', 'r1', { radiusLastAttemptAt: recent, radiusAttempts: 3 }),
          ],
        },
      ],
    });
    await cron.reconcile();
    expect(routerLinks.provisionMember).not.toHaveBeenCalled();
    // Pas de claim compare-and-set tant que le backoff n'est pas échu.
    expect(prisma.routerLinkMember.updateMany).not.toHaveBeenCalled();
  });

  it('peer WireGuard inactif → aucune tentative', async () => {
    const { cron, routerLinks } = makeCron({
      links: [
        { id: 'l1', tenantId: 't1', members: [notReady('r1')], pendingMembers: [pending('m1', 'r1')] },
      ],
      peerActive: false,
    });
    await cron.reconcile();
    expect(routerLinks.provisionMember).not.toHaveBeenCalled();
  });

  it('l’échec d’un membre n’empêche pas de traiter les autres', async () => {
    const { cron, routerLinks } = makeCron({
      links: [
        {
          id: 'l1',
          tenantId: 't1',
          members: [notReady('r1'), notReady('r2')],
          pendingMembers: [pending('m1', 'r1'), pending('m2', 'r2')],
        },
      ],
      provisionResult: [false, true],
    });
    await cron.reconcile();
    expect(routerLinks.provisionMember).toHaveBeenCalledTimes(2);
  });

  it('alerte après N échecs consécutifs (dédupliquée par membre)', async () => {
    const { cron, alerts, prisma } = makeCron({
      links: [
        {
          id: 'l1',
          tenantId: 't1',
          members: [notReady('r1')],
          pendingMembers: [
            pending('m1', 'r1', { radiusAttempts: 4, radiusLastAttemptAt: new Date(0) }),
          ],
        },
      ],
      provisionResult: false,
    });
    await cron.reconcile();
    expect(prisma.routerLinkMember.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: expect.objectContaining({ radiusAttempts: 5 }),
    });
    expect(alerts.emit).toHaveBeenCalledWith(
      'radius.auto-provision-failed:m1',
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ linkId: 'l1', routerId: 'r1', attempts: 5 }),
    );
  });

  it('compare-and-set empêche la double tentative (claim perdu)', async () => {
    const { cron, routerLinks } = makeCron({
      links: [
        { id: 'l1', tenantId: 't1', members: [notReady('r1')], pendingMembers: [pending('m1', 'r1')] },
      ],
      claimCount: 0,
    });
    await cron.reconcile();
    expect(routerLinks.provisionMember).not.toHaveBeenCalled();
  });
});
