import { RemoteRouterService } from './remote-router.service';
import * as client from '../../common/routeros/routeros-api.client';
import { tenantStore, setTenantContext } from '../../common/context/tenant-context';
import { UserRole } from '@prisma/client';

jest.mock('../../common/routeros/routeros-api.client', () => {
  const actual = jest.requireActual('../../common/routeros/routeros-api.client');
  return { ...actual, withRouterOsApi: jest.fn() };
});

const withApi = client.withRouterOsApi as jest.Mock;

function setup(syncFailCount: number) {
  const router = { id: 'r1', credEncrypted: 'enc', syncFailCount };
  const prisma = {
    router: {
      findFirst: jest.fn().mockResolvedValue(router),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    remotePeer: { findFirst: jest.fn().mockResolvedValue({ wgIp: '10.0.0.2' }) },
  };
  const crypto = { decrypt: jest.fn().mockReturnValue(JSON.stringify({ username: 'u', password: 'p' })) };
  const subscriptions = { isRemoteAllowed: jest.fn().mockResolvedValue(true) };
  const svc = new RemoteRouterService(prisma as never, crypto as never, subscriptions as never);
  return { svc, prisma };
}

const run = <T>(svc: RemoteRouterService, fn: () => Promise<T>) =>
  tenantStore.run({}, () => {
    setTenantContext({ tenantId: 't1', userId: 'u1', role: UserRole.OWNER });
    return svc.run('r1', fn);
  });

describe('RemoteRouterService — syncFailCount', () => {
  beforeEach(() => withApi.mockReset());

  it('incrémente syncFailCount quand le tunnel est injoignable', async () => {
    const { svc, prisma } = setup(0);
    withApi.mockRejectedValue(new Error('timeout'));
    await expect(run(svc, async () => 'x')).rejects.toThrow('injoignable');
    expect(prisma.router.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { syncFailCount: { increment: 1 } } }),
    );
  });

  it('remet syncFailCount à 0 au premier succès après des échecs', async () => {
    const { svc, prisma } = setup(4);
    withApi.mockResolvedValue('ok');
    await expect(run(svc, async () => 'ok')).resolves.toBe('ok');
    expect(prisma.router.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { syncFailCount: 0 } }),
    );
  });

  it("efface via un where `gt: 0` (idempotent, insensible à la valeur lue avant la boucle)", async () => {
    const { svc, prisma } = setup(0);
    withApi.mockResolvedValue('ok');
    await run(svc, async () => 'ok');
    expect(prisma.router.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ syncFailCount: { gt: 0 } }),
        data: { syncFailCount: 0 },
      }),
    );
  });

  it("n'incrémente pas sur refus de commande (routeur joignable mais rejet)", async () => {
    const { svc, prisma } = setup(0);
    withApi.mockRejectedValue(new client.RouterOsApiError('refused'));
    await expect(run(svc, async () => 'x')).rejects.toThrow();
    expect(prisma.router.updateMany).not.toHaveBeenCalled();
  });
});
