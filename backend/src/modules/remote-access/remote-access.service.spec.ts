import { makeEventLogStub } from '../../common/testing/event-log.stub';
import { AccessMode, Prisma, RemotePeerStatus } from '@prisma/client';
import { RemoteAccessService } from './remote-access.service';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { HttpStatus } from '@nestjs/common';
import { LEGAL_VERSIONS } from '../legal/legal.versions';

jest.mock('../../common/context/tenant-context', () => ({
  getTenantContext: jest.fn(() => ({ tenantId: 't1', userId: 'u1', role: 'ADMIN' })),
}));

const PEER_PENDING = {
  id: 'peer-1',
  routerId: 'r1',
  tenantId: 't1',
  wgPublicKey: 'pk1',
  wgIp: '10.20.0.2',
  allocatedPort: 41000,
  status: RemotePeerStatus.PENDING,
  webfigPort: 80,
  sshPort: 22,
  winboxPort: 8291,
  provisionedAt: new Date(),
};

function setup(overrides: { handshakes?: Record<string, number>; tcpReachable?: boolean } = {}) {
  const prisma = {
    remotePeer: {
      findFirst: jest.fn().mockResolvedValue(PEER_PENDING),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    router: {
      findFirst: jest.fn().mockResolvedValue({ id: 'r1' }),
      update: jest.fn().mockResolvedValue({}),
    },
    tenant: {
      findUnique: jest.fn().mockResolvedValue({ remoteAccessVersion: LEGAL_VERSIONS.remoteAccess }),
      update: jest.fn().mockResolvedValue({}),
    },
    $transaction: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  // Le tx délègue aux mocks racine pour pouvoir asserter sur les écritures.
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) => fn(prisma));

  const wg = {
    latestHandshakes: jest.fn().mockResolvedValue(overrides.handshakes ?? {}),
    addPeer: jest.fn(),
    addDnat: jest.fn(),
    removePeer: jest.fn(),
    removeDnat: jest.fn(),
    syncPeers: jest.fn(),
    syncDnat: jest.fn(),
    serverPublicKey: 'spk',
    endpoint: '1.2.3.4:51820',
    vpsPublicIp: '1.2.3.4',
  };

  const subs = { isRemoteAllowed: jest.fn().mockResolvedValue(true) };
  const config = { get: jest.fn((key: string) => {
    if (key === 'WG_SUBNET_BASE') return '10.20.0.0/24';
    if (key === 'WG_PORT_MIN') return 41000;
    if (key === 'WG_PORT_MAX') return 42000;
    return '';
  }) };
  const eventLog = makeEventLogStub();

  const tunnel = { issueTicket: jest.fn(), revokeOpenSessions: jest.fn() };
  const tunnelRegistry = { closeByPeer: jest.fn() };

  const service = new RemoteAccessService(
    prisma as any,
    subs as any,
    wg as any,
    config as any,
    eventLog as any,
    tunnel as any,
    tunnelRegistry as any,
  );

  // Mock tcpProbe
  (service as any).tcpProbe = jest.fn().mockResolvedValue(overrides.tcpReachable ?? false);

  return { service, prisma, wg, eventLog, tunnel, tunnelRegistry };
}

describe('RemoteAccessService.activate', () => {
  it('succeeds when handshake is fresh and API is reachable', async () => {
    const now = Math.floor(Date.now() / 1000);
    const { service } = setup({ handshakes: { pk1: now - 10 }, tcpReachable: true });
    const result = await service.activate('r1', 'u1');
    expect(result).toEqual({ activated: true });
  });

  it('rejects when no PENDING peer exists', async () => {
    const { service, prisma } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue(null);
    await expect(service.activate('r1', 'u1')).rejects.toThrow(BusinessException);
  });

  it('rejects when peer is ACTIVE (not PENDING)', async () => {
    const { service, prisma } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue({ ...PEER_PENDING, status: RemotePeerStatus.ACTIVE });
    await expect(service.activate('r1', 'u1')).rejects.toThrow(BusinessException);
  });

  it('rejects when handshake is missing', async () => {
    const { service } = setup({ handshakes: {} });
    await expect(service.activate('r1', 'u1')).rejects.toThrow(/tunnel WireGuard/i);
  });

  it('rejects when handshake is stale (> 150s)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const { service } = setup({ handshakes: { pk1: now - 200 } });
    await expect(service.activate('r1', 'u1')).rejects.toThrow(/tunnel WireGuard/i);
  });

  it('rejects when API is unreachable despite fresh handshake', async () => {
    const now = Math.floor(Date.now() / 1000);
    const { service } = setup({ handshakes: { pk1: now - 10 }, tcpReachable: false });
    await expect(service.activate('r1', 'u1')).rejects.toThrow(/API RouterOS/i);
  });
});

describe('RemoteAccessService.cancelProvision', () => {
  it('revokes PENDING peer and cleans up WG', async () => {
    const { service, prisma, wg } = setup();
    const result = await service.cancelProvision('r1', 'u1');
    expect(result).toEqual({ cancelled: true });
    expect(wg.removePeer).toHaveBeenCalledWith('pk1');
    expect(prisma.remotePeer.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: RemotePeerStatus.REVOKED }) }),
    );
  });

  it('rejects when no PENDING peer', async () => {
    const { service, prisma } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue(null);
    await expect(service.cancelProvision('r1', 'u1')).rejects.toThrow(BusinessException);
  });

  it('rejects when peer is ACTIVE', async () => {
    const { service, prisma } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue({ ...PEER_PENDING, status: RemotePeerStatus.ACTIVE });
    await expect(service.cancelProvision('r1', 'u1')).rejects.toThrow(BusinessException);
  });
});

describe('RemoteAccessService.openAccess (TUNNEL)', () => {
  const PEER_ACTIVE = {
    ...PEER_PENDING,
    status: RemotePeerStatus.ACTIVE,
    accessMode: AccessMode.DIRECT,
    accessOpenUntil: null,
    accessSourceIp: null,
  };

  it('leaves the peer unchanged when issueTicket throws REMOTE_TUNNEL_LIMIT', async () => {
    const { service, prisma, tunnel, tunnelRegistry } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue(PEER_ACTIVE);
    tunnel.issueTicket.mockRejectedValue(
      new BusinessException(HttpStatus.TOO_MANY_REQUESTS, ErrorCode.REMOTE_TUNNEL_LIMIT, 'quota'),
    );

    await expect(
      service.openAccess('r1', 'u1', '203.0.113.5', 30, 'TUNNEL'),
    ).rejects.toThrow(BusinessException);

    // Aucune fenêtre TUNNEL résiduelle : le peer n'est pas muté, pas de socket coupé.
    expect(prisma.remotePeer.update).not.toHaveBeenCalled();
    expect(tunnelRegistry.closeByPeer).not.toHaveBeenCalled();
  });

  it('opens the window after issueTicket succeeds', async () => {
    const { service, prisma, tunnel, tunnelRegistry } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue(PEER_ACTIVE);
    tunnel.issueTicket.mockResolvedValue({
      ticket: 'tkt',
      ticketExpiresInSec: 60,
      session: { id: 'sess-1' },
    });

    const result = await service.openAccess('r1', 'u1', '203.0.113.5', 30, 'TUNNEL');

    expect(result.accessMode).toBe('TUNNEL');
    expect(tunnel.issueTicket).toHaveBeenCalledTimes(1);
    expect(tunnelRegistry.closeByPeer).toHaveBeenCalledTimes(1);
    expect(prisma.remotePeer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ accessMode: AccessMode.TUNNEL }),
      }),
    );
  });
});

describe('RemoteAccessService.provision', () => {
  it('creates peer as PENDING and does NOT switch to REMOTE', async () => {
    const { service, prisma } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue(null);
    prisma.$queryRaw.mockResolvedValue([{ wgIp: '10.20.0.2', allocatedPort: 41000 }]);
    const result = await service.provision('r1', 'u1');
    expect(result.wgIp).toBe('10.20.0.3');
    expect(result.allocatedPort).toBe(41001);
    expect(prisma.remotePeer.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: RemotePeerStatus.PENDING }) }),
    );
    expect(prisma.router.update).not.toHaveBeenCalled();
  });

  it('non-régression : la réservation (verrou + écriture) est validée avant `wg set`', async () => {
    const { service, prisma, wg } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue(null);
    const order: string[] = [];
    prisma.$executeRaw.mockImplementation(async () => { order.push('lock'); return 1; });
    prisma.remotePeer.create.mockImplementation(async () => { order.push('insert'); return {}; });
    prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const result = await fn(prisma);
      order.push('commit');
      return result;
    });
    wg.addPeer.mockImplementation(async () => { order.push('addPeer'); });

    await service.provision('r1', 'u1');

    expect((prisma.$executeRaw.mock.calls[0][0] as Prisma.Sql).strings.join('')).toContain('pg_advisory_xact_lock');
    expect(order).toEqual(['lock', 'insert', 'commit', 'addPeer']);
  });

  it('non-régression : deux provisionnements simultanés reçoivent des wgIp/ports distincts', async () => {
    const { service, prisma, wg } = setup();
    // Base simulée : le verrou advisory sérialise les transactions jusqu'au commit.
    const rows: { routerId: string; wgIp: string; allocatedPort: number }[] = [];
    let lockTail: Promise<void> = Promise.resolve();
    prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      let release = () => {};
      const tx = {
        $executeRaw: async () => {
          const previous = lockTail;
          lockTail = new Promise<void>((r) => { release = r; });
          await previous;
          return 1;
        },
        $queryRaw: async () => {
          await new Promise((r) => setImmediate(r));
          return rows.map(({ wgIp, allocatedPort }) => ({ wgIp, allocatedPort }));
        },
        remotePeer: {
          findFirst: async ({ where }: { where: { routerId: string } }) =>
            rows.find((r) => r.routerId === where.routerId) ?? null,
          create: async ({ data }: { data: { routerId: string; wgIp: string; allocatedPort: number } }) => {
            rows.push({ routerId: data.routerId, wgIp: data.wgIp, allocatedPort: data.allocatedPort });
            return data;
          },
        },
      };
      try {
        return await fn(tx);
      } finally {
        release();
      }
    });

    const [a, b] = await Promise.all([service.provision('r1', 'u1'), service.provision('r2', 'u1')]);

    expect(a.wgIp).not.toBe(b.wgIp);
    expect(a.allocatedPort).not.toBe(b.allocatedPort);
    expect(new Set(wg.addPeer.mock.calls.map((c: unknown[]) => c[1])).size).toBe(2);
  });

  it('second provisionnement concurrent du même routeur → 409 sous verrou, aucun `wg set`', async () => {
    const { service, prisma, wg } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue(PEER_PENDING);

    await expect(service.provision('r1', 'u1')).rejects.toMatchObject({ status: HttpStatus.CONFLICT });
    expect(wg.addPeer).not.toHaveBeenCalled();
  });

  it('conflit d’unicité à l’écriture → 409, aucun `wg set`', async () => {
    const { service, prisma, wg } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue(null);
    prisma.remotePeer.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '5' }),
    );

    await expect(service.provision('r1', 'u1')).rejects.toMatchObject({ status: HttpStatus.CONFLICT });
    expect(wg.addPeer).not.toHaveBeenCalled();
  });

  it('non-régression : attente du verrou expirée (P2028) → 503 métier, aucun `wg set`', async () => {
    const { service, prisma, wg } = setup();
    prisma.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('tx timeout', { code: 'P2028', clientVersion: '5' }),
    );

    await expect(service.provision('r1', 'u1')).rejects.toMatchObject({ status: HttpStatus.SERVICE_UNAVAILABLE });
    expect(wg.addPeer).not.toHaveBeenCalled();
  });

  it('échec de `wg set` sur un peer neuf → la réservation est supprimée', async () => {
    const { service, prisma, wg } = setup();
    prisma.remotePeer.findFirst.mockResolvedValue(null);
    wg.addPeer.mockRejectedValue(new Error('wg down'));

    await expect(service.provision('r1', 'u1')).rejects.toMatchObject({ status: HttpStatus.SERVICE_UNAVAILABLE });
    const created = prisma.remotePeer.create.mock.calls[0][0].data;
    expect(prisma.remotePeer.deleteMany).toHaveBeenCalledWith({
      where: { routerId: 'r1', wgPublicKey: created.wgPublicKey },
    });
  });

  it('échec de `wg set` sur une réactivation → le peer révoqué retrouve son état', async () => {
    const { service, prisma, wg } = setup();
    const revoked = { ...PEER_PENDING, status: RemotePeerStatus.REVOKED, revokedAt: new Date(), serverPublicKey: 'spk', endpoint: 'e', accessOpenUntil: null, accessSourceIp: null };
    prisma.remotePeer.findFirst.mockResolvedValue(revoked);
    wg.addPeer.mockRejectedValue(new Error('wg down'));

    await expect(service.provision('r1', 'u1')).rejects.toMatchObject({ status: HttpStatus.SERVICE_UNAVAILABLE });
    expect(prisma.remotePeer.update).toHaveBeenLastCalledWith({
      where: { id: 'peer-1' },
      data: expect.objectContaining({ wgPublicKey: 'pk1', status: RemotePeerStatus.REVOKED, revokedAt: revoked.revokedAt }),
    });
    expect(prisma.remotePeer.deleteMany).not.toHaveBeenCalled();
  });
});
