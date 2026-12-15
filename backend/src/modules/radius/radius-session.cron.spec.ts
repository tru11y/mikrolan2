import { RadiusSessionCron } from './radius-session.cron';

jest.mock('../../common/context/tenant-context', () => ({
  setTenantContext: jest.fn(),
  tenantStore: { run: (_s: unknown, fn: () => unknown) => fn() },
}));

describe('RadiusSessionCron.closeStaleSessions', () => {
  function build(enabled: boolean, stale: Array<{ tenantId: string }>) {
    const findMany = jest.fn().mockResolvedValue(stale);
    const updateMany = jest.fn().mockResolvedValue({ count: stale.length });
    const prisma = { session: { findMany, updateMany } };
    const config = {
      get: jest.fn((k: string) =>
        k === 'RADIUS_ENABLED' ? enabled : k === 'RADIUS_SESSION_TTL_SECONDS' ? 150 : undefined,
      ),
    };
    return { cron: new RadiusSessionCron(prisma as never, config as never), findMany, updateMany };
  }

  it('ne touche QUE les sessions RADIUS (acctSessionId non null) (regression audit-p3 radius-session)', async () => {
    const { cron, findMany, updateMany } = build(true, [{ tenantId: 't1' }]);
    await cron.closeStaleSessions();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ acctSessionId: { not: null } }),
      }),
    );
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ acctSessionId: { not: null } }),
      }),
    );
  });

  it('inerte quand RADIUS_ENABLED=false', async () => {
    const { cron, findMany } = build(false, []);
    await cron.closeStaleSessions();
    expect(findMany).not.toHaveBeenCalled();
  });
});
