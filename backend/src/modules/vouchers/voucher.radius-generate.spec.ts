import { ManagementMode, RouterLinkAuthMode, RouterLinkStatus, VoucherStatus } from '@prisma/client';
import { makeEventLogStub } from '../../common/testing/event-log.stub';
import * as hotspotOps from '../../common/routeros/hotspot.ops';
import { VoucherService } from './voucher.service';

jest.mock('../../common/context/tenant-context', () => ({
  getTenantContext: jest.fn(() => ({ tenantId: 'tenant-1', userId: 'user-1', role: 'ADMIN' })),
}));

jest.mock('../../common/routeros/hotspot.ops', () => ({
  addHotspotUser: jest.fn(),
  ensureUserProfile: jest.fn(),
  removeHotspotUser: jest.fn(),
  removeActive: jest.fn(),
}));

const PLAN = {
  id: 'plan-1', userProfile: 'p1', durationMinutes: 60, dataLimitMb: null,
  downloadKbps: null, uploadKbps: null, sharedUsers: 1, codePrefix: null,
  codeLength: 8, codeFormat: 'ALPHANUMERIC',
};

function createdRows(n: number, distributable: boolean) {
  return Array.from({ length: n }, (_, i) => ({
    id: `v-${i}`, code: `CODE${i}`, password: `CODE${i}`,
    mikrotikId: null, radiusDistributable: distributable,
    link: { authMode: RouterLinkAuthMode.RADIUS },
    status: VoucherStatus.GENERATED, planId: 'plan-1', routerId: 'router-1',
    batchId: 'batch-1', expiresAt: null, usedAt: null, createdAt: new Date(),
  }));
}

// issuerReady : le routeur émetteur (router-1) est-il provisionné (radiusReadyAt) ?
// pendingPeers : identités des AUTRES membres PENDING du lien.
function makePrisma(opts: { issuerReady: boolean; pendingPeers?: string[] }) {
  const pendingPeers = opts.pendingPeers ?? [];
  // Liste des membres PENDING (émetteur inclus s'il n'est pas prêt) renvoyée par findMany.
  const pending = [
    ...(opts.issuerReady ? [] : [{ routerId: 'router-1', router: { identity: 'RB-EMETTEUR' } }]),
    ...pendingPeers.map((identity, i) => ({ routerId: `peer-${i}`, router: { identity } })),
  ];
  return {
    router: { findFirst: jest.fn().mockResolvedValue({ id: 'router-1', mode: ManagementMode.REMOTE }) },
    plan: { findFirst: jest.fn().mockResolvedValue(PLAN) },
    remotePeer: { findFirst: jest.fn() },
    routerLinkMember: {
      findFirst: jest.fn().mockResolvedValue({
        linkId: 'link-1',
        radiusReadyAt: opts.issuerReady ? new Date() : null,
      }),
      findMany: jest.fn().mockResolvedValue(pending),
    },
    voucher: {
      findMany: jest.fn(async (args: { select?: Record<string, unknown> }) =>
        args.select?.password ? createdRows(2, opts.issuerReady) : [],
      ),
      createMany: jest.fn().mockResolvedValue({ count: 2 }),
      updateMany: jest.fn(),
    },
    voucherBatch: {
      findFirst: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'batch-1', seq: 9 }),
      update: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue({ status: 'COMPLETED', generated: 2 }),
    },
  };
}

function build(prisma: unknown, remote: unknown) {
  return new VoucherService(
    prisma as any,
    remote as any,
    makeEventLogStub() as any,
    { get: (k: string) => (k === 'RADIUS_ENABLED' ? true : 30) } as any,
  );
}

beforeEach(() => jest.clearAllMocks());

describe('doGenerate — mode RADIUS', () => {
  it('ne pousse rien sur le routeur (0 remote.run / addHotspotUser / ensureUserProfile)', async () => {
    const prisma = makePrisma({ issuerReady: true });
    const remote = { run: jest.fn() };
    const res = (await build(prisma, remote).generate('router-1', { planId: 'plan-1', quantity: 2 } as any)) as any;

    expect(remote.run).not.toHaveBeenCalled();
    expect(hotspotOps.addHotspotUser).not.toHaveBeenCalled();
    expect(hotspotOps.ensureUserProfile).not.toHaveBeenCalled();
    expect(res.push).toBeUndefined();
  });

  it('émetteur prêt → vouchers distribuables (radiusDistributable=true), mikrotikId null', async () => {
    const prisma = makePrisma({ issuerReady: true });
    const res = (await build(prisma, { run: jest.fn() }).generate('router-1', { planId: 'plan-1', quantity: 2 } as any)) as any;

    expect(prisma.voucher.createMany).toHaveBeenCalledTimes(1);
    const data = prisma.voucher.createMany.mock.calls[0][0].data;
    expect(data).toHaveLength(2);
    for (const row of data) {
      expect(row.linkId).toBe('link-1');
      expect(row.radiusDistributable).toBe(true);
      expect(row.mikrotikId).toBeUndefined(); // jamais poussé → reste null (défaut colonne)
    }
    expect(prisma.voucherBatch.create.mock.calls[0][0].data.pushedByServer).toBe(true);
    expect(res.distributionBlock).toBeUndefined();
    expect(res.distributionWarning).toBeUndefined();
  });

  it('émetteur PENDING → blocage nommant l’émetteur, aucun ticket distribuable', async () => {
    const prisma = makePrisma({ issuerReady: false });
    const res = (await build(prisma, { run: jest.fn() }).generate('router-1', { planId: 'plan-1', quantity: 2 } as any)) as any;

    const data = prisma.voucher.createMany.mock.calls[0][0].data;
    expect(data.every((r: { radiusDistributable: boolean }) => r.radiusDistributable === false)).toBe(true);
    expect(res.vouchers).toHaveLength(0); // filtrés par provisioned=false
    expect(res.distributionBlock).toEqual({
      reason: 'RADIUS_LINK_INCOMPLETE',
      routers: ['RB-EMETTEUR'],
    });
    expect(res.distributionWarning).toBeUndefined();
  });

  it('émetteur prêt + autre membre PENDING → distribuable + avertissement non bloquant', async () => {
    const prisma = makePrisma({ issuerReady: true, pendingPeers: ['FREEDOM'] });
    const res = (await build(prisma, { run: jest.fn() }).generate('router-1', { planId: 'plan-1', quantity: 2 } as any)) as any;

    const data = prisma.voucher.createMany.mock.calls[0][0].data;
    expect(data.every((r: { radiusDistributable: boolean }) => r.radiusDistributable === true)).toBe(true);
    expect(res.vouchers).toHaveLength(2); // distribuables sur l'émetteur
    expect(res.distributionBlock).toBeUndefined();
    expect(res.distributionWarning).toEqual({
      reason: 'RADIUS_LINK_PARTIAL',
      routers: ['FREEDOM'],
    });
  });

  it('cible explicitement le lien RADIUS ACTIF (routeur membre de plusieurs liens)', async () => {
    const prisma = makePrisma({ issuerReady: true });
    await build(prisma, { run: jest.fn() }).generate('router-1', { planId: 'plan-1', quantity: 2 } as any);

    const where = prisma.routerLinkMember.findFirst.mock.calls[0][0].where;
    expect(where.routerId).toBe('router-1');
    expect(where.link.authMode).toBe(RouterLinkAuthMode.RADIUS);
    expect(where.link.status).toBe(RouterLinkStatus.ACTIVE);
  });

  it('routeur hors lien RADIUS (findFirst=null) → génération DIRECT, pas de linkId ni distribuable', async () => {
    const prisma = makePrisma({ issuerReady: true });
    prisma.routerLinkMember.findFirst.mockResolvedValue(null);
    prisma.remotePeer.findFirst.mockResolvedValue({ id: 'peer-1' });
    await build(prisma, { run: jest.fn() }).generate('router-1', { planId: 'plan-1', quantity: 2 } as any);

    const data = prisma.voucher.createMany.mock.calls[0][0].data;
    for (const row of data) {
      expect(row.linkId).toBeUndefined();
      expect(row.radiusDistributable).toBeUndefined();
    }
    // Lien RADIUS absent → la distribuabilité RADIUS n'est jamais évaluée.
    expect(prisma.routerLinkMember.findMany).not.toHaveBeenCalled();
  });
});
