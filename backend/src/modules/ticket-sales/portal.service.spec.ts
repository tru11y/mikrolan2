import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { PortalService } from './portal.service';

function makeService(portalToken: string | null = null) {
  const state = { portalToken };
  const prisma = {
    router: {
      findFirst: jest.fn().mockImplementation(() => Promise.resolve({ ...state })),
      updateMany: jest
        .fn()
        .mockImplementation(({ data }: { data: { portalToken: string | null } }) => {
          state.portalToken = data.portalToken;
          return Promise.resolve({ count: 1 });
        }),
    },
  };
  const config = { get: jest.fn().mockReturnValue('https://pay.example.test') };
  const subscriptions = { assertOnlineTicketSales: jest.fn().mockResolvedValue(undefined) };
  const eventLog = { success: jest.fn() };
  const service = new PortalService(
    prisma as never,
    config as never,
    subscriptions as never,
    eventLog as never,
  );
  return { service, prisma, subscriptions, state };
}

describe('PortalService', () => {
  it('ouvre le portail avec un jeton imprévisible, borné au routeur du tenant', async () => {
    const { service, prisma, state } = makeService();

    const status = await service.enable('t1', 'u1', 'r1');

    expect(state.portalToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(prisma.router.updateMany.mock.calls[0][0].where).toEqual({
      id: 'r1',
      tenantId: 't1',
      portalToken: null,
    });
    expect(status).toEqual({
      enabled: true,
      portalUrl: `https://pay.example.test/p/${state.portalToken}`,
    });
  });

  it('garde le lien existant quand le portail est déjà ouvert', async () => {
    const { service, prisma } = makeService('a'.repeat(32));

    const status = await service.enable('t1', 'u1', 'r1');

    expect(prisma.router.updateMany).not.toHaveBeenCalled();
    expect(status.portalUrl).toBe(`https://pay.example.test/p/${'a'.repeat(32)}`);
  });

  it("refuse l'ouverture quand la formule ne couvre pas la vente en ligne", async () => {
    const { service, prisma, subscriptions } = makeService();
    subscriptions.assertOnlineTicketSales.mockRejectedValue(
      new BusinessException(
        HttpStatus.FORBIDDEN,
        ErrorCode.ONLINE_TICKET_SALES_NOT_ENTITLED,
        'non',
      ),
    );

    await expect(service.enable('t1', 'u1', 'r1')).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
    });
    expect(prisma.router.updateMany).not.toHaveBeenCalled();
  });

  it('ferme le portail', async () => {
    const { service, state } = makeService('a'.repeat(32));

    await service.disable('t1', 'u1', 'r1');

    expect(state.portalToken).toBeNull();
    await expect(service.status('t1', 'r1')).resolves.toEqual({ enabled: false, portalUrl: null });
  });

  it("répond 404 pour le routeur d'un autre tenant", async () => {
    const { service, prisma } = makeService();
    prisma.router.findFirst.mockResolvedValue(null);

    await expect(service.status('t1', 'r1')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      errorCode: ErrorCode.ROUTER_NOT_FOUND,
    });
    expect(prisma.router.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'r1',
      tenantId: 't1',
    });
  });
});
