import { makeEventLogStub } from '../../common/testing/event-log.stub';
import { AdminService } from './admin.service';

const mockPrisma: Record<string, any> = {
  tenant: { findUnique: jest.fn(), update: jest.fn() },
  user: { findMany: jest.fn().mockResolvedValue([]) },
  refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  auditLog: { create: jest.fn() },
};

const mockMail = {
  sendPurgeScheduled: jest.fn().mockResolvedValue({ status: 'SENT' }),
  sendPurgeCancelled: jest.fn().mockResolvedValue({ status: 'SENT' }),
};

const actor = { userId: 'admin-1', tenantId: 'platform' };

function buildService() {
  return new AdminService(
    mockPrisma as any,
    { sendPushToTenant: jest.fn() } as any,
    {} as any,
    { get: jest.fn(), set: jest.fn(), del: jest.fn() } as any,
    {} as any,
    {} as any,
    {} as any,
    makeEventLogStub() as any,
    mockMail as any,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockMail.sendPurgeScheduled.mockResolvedValue({ status: 'SENT' });
  mockMail.sendPurgeCancelled.mockResolvedValue({ status: 'SENT' });
});

describe('AdminService.setTenantStatus — comptes supprimés', () => {
  it('refuse de réactiver un tenant DELETED (409), rien n’est écrit', async () => {
    mockPrisma.tenant.findUnique.mockResolvedValue({ id: 't1', status: 'DELETED', slug: 's' });

    await expect(buildService().setTenantStatus('t1', actor, { status: 'ACTIVE' } as any)).rejects.toMatchObject({
      status: 409,
    });
    expect(mockPrisma.tenant.update).not.toHaveBeenCalled();
  });

  it('refuse aussi de suspendre un tenant DELETED', async () => {
    mockPrisma.tenant.findUnique.mockResolvedValue({ id: 't1', status: 'DELETED', slug: 's' });

    await expect(buildService().setTenantStatus('t1', actor, { status: 'SUSPENDED' } as any)).rejects.toMatchObject({
      status: 409,
    });
    expect(mockPrisma.tenant.update).not.toHaveBeenCalled();
  });

  it('continue de suspendre un tenant ACTIVE', async () => {
    mockPrisma.tenant.findUnique.mockResolvedValue({ id: 't1', status: 'ACTIVE', slug: 's' });
    mockPrisma.tenant.update.mockResolvedValue({ id: 't1', name: 'T', status: 'SUSPENDED' });

    await buildService().setTenantStatus('t1', actor, { status: 'SUSPENDED' } as any);

    expect(mockPrisma.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 't1' }, data: { status: 'SUSPENDED' } }),
    );
  });

  it('réactiver efface la purge planifiée (regression audit-p1 purge)', async () => {
    mockPrisma.tenant.findUnique.mockResolvedValue({ id: 't1', status: 'SUSPENDED', slug: 's' });
    mockPrisma.tenant.update.mockResolvedValue({ id: 't1', name: 'T', status: 'ACTIVE' });

    await buildService().setTenantStatus('t1', actor, { status: 'ACTIVE' } as any);

    expect(mockPrisma.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 't1' },
        data: { status: 'ACTIVE', purgeScheduledAt: null, purgeScheduledByTenantId: null },
      }),
    );
  });
});

describe('AdminService.scheduleTenantPurge — notification RGPD', () => {
  beforeEach(() => {
    mockPrisma.tenant.findUnique.mockResolvedValue({ id: 't1', status: 'ACTIVE' });
    mockPrisma.tenant.update.mockResolvedValue({
      id: 't1',
      name: 'Acme',
      status: 'SUSPENDED',
      purgeScheduledAt: new Date('2027-01-01T00:00:00.000Z'),
    });
  });

  it('prévient le propriétaire ACTIVE avec son email et la date planifiée', async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ email: 'owner@acme.io' }]);

    await buildService().scheduleTenantPurge('t1', actor, 30);

    expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: 't1', role: 'OWNER', status: 'ACTIVE' } }),
    );
    expect(mockMail.sendPurgeScheduled).toHaveBeenCalledWith('owner@acme.io', 'Acme', expect.any(Date));
  });

  it('cible uniquement les propriétaires à l’email vérifié quand il en existe', async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { email: 'unverified@acme.io', emailVerifiedAt: null },
      { email: 'verified@acme.io', emailVerifiedAt: new Date() },
    ]);

    await buildService().scheduleTenantPurge('t1', actor, 30);

    expect(mockMail.sendPurgeScheduled).toHaveBeenCalledTimes(1);
    expect(mockMail.sendPurgeScheduled).toHaveBeenCalledWith('verified@acme.io', 'Acme', expect.any(Date));
  });

  it('retombe sur les non vérifiés si aucun propriétaire vérifié', async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { email: 'a@acme.io', emailVerifiedAt: null },
      { email: 'b@acme.io', emailVerifiedAt: null },
    ]);

    await buildService().scheduleTenantPurge('t1', actor, 30);

    expect(mockMail.sendPurgeScheduled).toHaveBeenCalledTimes(2);
  });

  it('sans propriétaire : aucun email, planification réussie', async () => {
    mockPrisma.user.findMany.mockResolvedValue([]);

    const res = await buildService().scheduleTenantPurge('t1', actor, 30);

    expect(mockMail.sendPurgeScheduled).not.toHaveBeenCalled();
    expect(res).toMatchObject({ id: 't1', status: 'SUSPENDED' });
  });

  it('planifie quand même si l’email échoue (best-effort)', async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ email: 'owner@acme.io' }]);
    mockMail.sendPurgeScheduled.mockRejectedValue(new Error('smtp down'));

    await expect(buildService().scheduleTenantPurge('t1', actor, 30)).resolves.toMatchObject({
      status: 'SUSPENDED',
    });
    expect(mockPrisma.tenant.update).toHaveBeenCalled();
  });
});

describe('AdminService.cancelScheduledPurge — notification RGPD', () => {
  beforeEach(() => {
    mockPrisma.tenant.findUnique.mockResolvedValue({
      id: 't1',
      status: 'SUSPENDED',
      purgeScheduledAt: new Date('2027-01-01T00:00:00.000Z'),
    });
    mockPrisma.tenant.update.mockResolvedValue({ id: 't1', name: 'Acme', status: 'ACTIVE' });
  });

  it('confirme la réactivation au propriétaire', async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ email: 'owner@acme.io' }]);

    await buildService().cancelScheduledPurge('t1', actor);

    expect(mockMail.sendPurgeCancelled).toHaveBeenCalledWith('owner@acme.io', 'Acme');
  });

  it('sans propriétaire : aucun email, annulation réussie', async () => {
    mockPrisma.user.findMany.mockResolvedValue([]);

    await buildService().cancelScheduledPurge('t1', actor);

    expect(mockMail.sendPurgeCancelled).not.toHaveBeenCalled();
  });
});
