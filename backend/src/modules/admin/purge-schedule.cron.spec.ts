import { AuditAction } from '@prisma/client';
import { PurgeScheduleCron } from './purge-schedule.cron';
import { makeEventLogStub } from '../../common/testing/event-log.stub';

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }));
const Sentry = jest.requireMock('@sentry/node') as { captureException: jest.Mock };

describe('PurgeScheduleCron', () => {
  const due = [
    { id: 't1', slug: 'a', purgeScheduledByTenantId: 'owner' },
    { id: 't2', slug: 'b', purgeScheduledByTenantId: 'owner' },
  ];

  function setup() {
    const prisma = { tenant: { findMany: jest.fn().mockResolvedValue(due) } };
    const tenantPurge = { purgeTenant: jest.fn() };
    const eventLog = makeEventLogStub();
    const cron = new PurgeScheduleCron(
      prisma as never,
      tenantPurge as never,
      eventLog as never,
    );
    return { cron, tenantPurge, eventLog, prisma };
  }

  beforeEach(() => jest.clearAllMocks());

  it('ne sélectionne jamais un compte ACTIVE (regression audit-p1 purge)', async () => {
    const { cron, tenantPurge, prisma } = setup();
    tenantPurge.purgeTenant.mockResolvedValue({ counts: {}, exportPath: '/tmp/x' });

    await cron.runScheduledPurges();

    expect(prisma.tenant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { not: 'ACTIVE' } }),
      }),
    );
  });

  it('reports the failure and keeps processing the remaining tenants', async () => {
    const { cron, tenantPurge, eventLog } = setup();
    const boom = new Error('purge blew up');
    tenantPurge.purgeTenant
      .mockRejectedValueOnce(boom)
      .mockResolvedValueOnce({ counts: {}, exportPath: '/tmp/x' });

    await cron.runScheduledPurges();

    expect(Sentry.captureException).toHaveBeenCalledWith(boom);
    expect(eventLog.failure).toHaveBeenCalledWith(
      AuditAction.DELETE,
      'Tenant',
      't1',
      boom,
      expect.objectContaining({ slug: 'a', viaSchedule: true }),
      expect.objectContaining({ tenantId: 'owner', userId: 'system-purge' }),
    );
    expect(tenantPurge.purgeTenant).toHaveBeenCalledTimes(2);
    expect(tenantPurge.purgeTenant).toHaveBeenLastCalledWith('t2');
    expect(eventLog.success).toHaveBeenCalledTimes(1);
  });
});
