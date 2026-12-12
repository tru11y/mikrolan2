import { TicketOrderStatus } from '@prisma/client';
import { TicketOrderCron } from './ticket-order.cron';

const NOW = new Date('2026-12-03T12:00:00Z');
const order = (id: string, tenantId: string) => ({
  id,
  tenantId,
  amountXof: 200,
  providerPaymentId: `pr-${id}`,
});

function makeCron(pending: ReturnType<typeof order>[] = [], paid: { id: string }[] = []) {
  const prisma = {
    ticketOrder: {
      fields: { expiresAt: 'expiresAt-ref' },
      findMany: jest
        .fn()
        .mockImplementation(({ where }: { where: { status: TicketOrderStatus } }) =>
          Promise.resolve(where.status === TicketOrderStatus.PENDING ? pending : paid),
        ),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const fulfillment = {
    checkPayment: jest.fn().mockResolvedValue(undefined),
    fulfill: jest.fn().mockResolvedValue(true),
  };
  return { cron: new TicketOrderCron(prisma as never, fulfillment as never), prisma, fulfillment };
}

describe('TicketOrderCron', () => {
  it('interroge les commandes en attente et relance les livraisons dues', async () => {
    const { cron, fulfillment } = makeCron([order('a', 't1')], [{ id: 'p1' }]);

    await cron.run(NOW);

    expect(fulfillment.checkPayment).toHaveBeenCalledWith(order('a', 't1'));
    expect(fulfillment.fulfill).toHaveBeenCalledWith('p1');
  });

  it("met de côté un tenant dont l'interrogation échoue, sans bloquer les autres", async () => {
    const { cron, fulfillment, prisma } = makeCron([
      order('a', 't1'),
      order('b', 't1'),
      order('c', 't2'),
    ]);
    fulfillment.checkPayment.mockRejectedValueOnce(new Error('401'));

    await cron.run(NOW);
    expect(fulfillment.checkPayment.mock.calls.map(([o]) => o.id)).toEqual(['a', 'c']);

    await cron.run(new Date(NOW.getTime() + 60_000));
    expect(prisma.ticketOrder.findMany.mock.calls[2][0].where.tenantId).toEqual({ notIn: ['t1'] });

    await cron.run(new Date(NOW.getTime() + 6 * 60_000));
    expect(prisma.ticketOrder.findMany.mock.calls[4][0].where.tenantId).toEqual({ notIn: [] });
  });

  it("écarte la commande fautive plus longtemps que son tenant, pour laisser passer les autres", async () => {
    const { cron, fulfillment, prisma } = makeCron([order('a', 't1')]);
    fulfillment.checkPayment.mockRejectedValueOnce(new Error('expired'));
    const pendingWhere = (call: number) => prisma.ticketOrder.findMany.mock.calls[call][0].where;

    await cron.run(NOW);
    // Tenant de nouveau interrogé après 5 min, mais sans la commande qui a échoué.
    await cron.run(new Date(NOW.getTime() + 6 * 60_000));
    expect(pendingWhere(2).tenantId).toEqual({ notIn: [] });
    expect(pendingWhere(2).id).toEqual({ notIn: ['a'] });

    await cron.run(new Date(NOW.getTime() + 31 * 60_000));
    expect(pendingWhere(4).id).toEqual({ notIn: [] });
  });

  it("n'expire qu'après l'échéance et une réponse du prestataire postérieure à celle-ci", async () => {
    const { cron, prisma } = makeCron();

    await cron.run(NOW);

    const { where, data } = prisma.ticketOrder.updateMany.mock.calls[0][0];
    expect(data).toEqual({ status: TicketOrderStatus.EXPIRED });
    expect(where.status).toBe(TicketOrderStatus.PENDING);
    expect(where.expiresAt).toEqual({ lte: new Date('2026-12-03T11:55:00Z') });
    expect(where.OR).toEqual([
      { providerPaymentId: null },
      { lastCheckedAt: { gte: 'expiresAt-ref' } },
      { expiresAt: { lte: new Date('2026-12-02T12:00:00Z') } },
    ]);
  });
});
