import { SupportSlaCron } from './support-sla.cron';

describe('SupportSlaCron.escalateOverdueTickets', () => {
  function build(overdue: Array<{ id: string; priority: string }>) {
    const update = jest.fn().mockResolvedValue({});
    const prisma = {
      supportTicket: {
        findMany: jest.fn().mockResolvedValue(overdue),
        update,
      },
    };
    const cron = new SupportSlaCron(prisma as never);
    return { cron, update };
  }

  it('escalade LOW→MEDIUM et recalcule l’échéance SLA depuis maintenant (regression audit-p3 sla)', async () => {
    const { cron, update } = build([{ id: 't1', priority: 'LOW' }]);
    const before = Date.now();
    await cron.escalateOverdueTickets();
    const arg = update.mock.calls[0][0];
    expect(arg.where).toEqual({ id: 't1' });
    expect(arg.data.priority).toBe('MEDIUM');
    // Nouvelle échéance = maintenant + SLA MEDIUM (12 h), jamais l'ancienne dépassée.
    const deadline = (arg.data.slaDeadlineAt as Date).getTime();
    expect(deadline).toBeGreaterThanOrEqual(before + 12 * 3600_000 - 5000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 12 * 3600_000 + 5000);
  });

  it('escalade MEDIUM→HIGH avec une échéance HIGH (4 h) fraîche (regression audit-p3 sla)', async () => {
    const { cron, update } = build([{ id: 't2', priority: 'MEDIUM' }]);
    const before = Date.now();
    await cron.escalateOverdueTickets();
    const arg = update.mock.calls[0][0];
    expect(arg.data.priority).toBe('HIGH');
    const deadline = (arg.data.slaDeadlineAt as Date).getTime();
    expect(deadline).toBeGreaterThanOrEqual(before + 4 * 3600_000 - 5000);
  });
});
