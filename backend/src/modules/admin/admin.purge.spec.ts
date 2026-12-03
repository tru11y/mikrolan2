import { makeEventLogStub } from '../../common/testing/event-log.stub';
import { AdminService } from './admin.service';

const mockPrisma: Record<string, any> = {
  tenant: { findUnique: jest.fn() },
};
const mockTenantPurge = { purgeTenant: jest.fn().mockResolvedValue(undefined) };
const mockRouters = { removeForAdmin: jest.fn().mockResolvedValue({ deleted: true }) };
const eventLog = makeEventLogStub();

const actor = { userId: 'admin-1', tenantId: 'platform' };

function build() {
  return new AdminService(
    mockPrisma as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    mockRouters as any,
    mockTenantPurge as any,
    eventLog as any,
  );
}

beforeEach(() => jest.clearAllMocks());

describe('AdminService.purgeTenant', () => {
  it('purge le compte et trace sur le tenant de l’administrateur', async () => {
    mockPrisma.tenant.findUnique.mockResolvedValue({ id: 't1', slug: 'acme' });

    await expect(build().purgeTenant('t1', actor)).resolves.toEqual({ purged: true });

    expect(mockTenantPurge.purgeTenant).toHaveBeenCalledWith('t1');
    expect(eventLog.success).toHaveBeenCalledWith(
      expect.anything(),
      'Tenant',
      't1',
      expect.objectContaining({ slug: 'acme', purged: true }),
      { tenantId: 'platform', userId: 'admin-1' },
    );
  });

  it('refuse un compte introuvable (404), rien n’est purgé', async () => {
    mockPrisma.tenant.findUnique.mockResolvedValue(null);

    await expect(build().purgeTenant('t1', actor)).rejects.toMatchObject({ status: 404 });
    expect(mockTenantPurge.purgeTenant).not.toHaveBeenCalled();
  });

  it('refuse de supprimer son propre compte (403)', async () => {
    mockPrisma.tenant.findUnique.mockResolvedValue({ id: 'platform', slug: 'p' });

    await expect(build().purgeTenant('platform', actor)).rejects.toMatchObject({ status: 403 });
    expect(mockTenantPurge.purgeTenant).not.toHaveBeenCalled();
  });
});

describe('AdminService.removeRouter', () => {
  it('délègue à RoutersService.removeForAdmin avec le tenant et le routeur', async () => {
    await build().removeRouter('t1', 'r1');
    expect(mockRouters.removeForAdmin).toHaveBeenCalledWith('t1', 'r1');
  });
});
