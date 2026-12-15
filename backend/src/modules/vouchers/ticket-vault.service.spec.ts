import { TicketVaultService } from './ticket-vault.service';

describe('TicketVaultService.store — cloudBackup gate', () => {
  const build = (cloudBackup: boolean, batch: unknown = { id: 'b1' }) => {
    const prisma = {
      ticketVault: { create: jest.fn().mockResolvedValue({ id: 'v1', fileName: 'x.pdf' }), findMany: jest.fn().mockResolvedValue([]) },
      voucherBatch: { findFirst: jest.fn().mockResolvedValue(batch), update: jest.fn() },
    };
    const subs = { getEntitlement: jest.fn().mockResolvedValue({ cloudBackup }) };
    const service = new TicketVaultService(prisma as never, { success: jest.fn(), failure: jest.fn() } as never, subs as never);
    return { service, prisma };
  };

  it('refuse (403) quand la formule n’inclut pas la sauvegarde cloud', async () => {
    const { service, prisma } = build(false);
    await expect(service.store('t1', 'b1', Buffer.from('%PDF-1.4'), 'x.pdf')).rejects.toMatchObject({ status: 403 });
    expect(prisma.ticketVault.create).not.toHaveBeenCalled();
  });

  it('refuse (404) et n’écrit rien si le batch n’appartient pas au tenant (regression audit-p2 vault)', async () => {
    const { service, prisma } = build(true, null);
    await expect(service.store('t1', 'b-foreign', Buffer.from('%PDF-1.4'), 'x.pdf')).rejects.toMatchObject({ status: 404 });
    expect(prisma.voucherBatch.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'b-foreign' } }),
    );
    expect(prisma.ticketVault.create).not.toHaveBeenCalled();
  });
});

describe('TicketVaultService.listByBatch — isolation tenant (regression audit-p2 vault)', () => {
  it('filtre explicitement par tenantId en plus du middleware', async () => {
    const prisma = { ticketVault: { findMany: jest.fn().mockResolvedValue([]) } };
    const service = new TicketVaultService(prisma as never, {} as never, {} as never);
    await service.listByBatch('b1', 't1');
    expect(prisma.ticketVault.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { batchId: 'b1', tenantId: 't1' } }),
    );
  });
});
