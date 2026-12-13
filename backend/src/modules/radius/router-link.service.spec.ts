import { ManagementMode, RouterLinkAuthMode } from '@prisma/client';
import { RouterLinkService, deriveWgServerIp } from './router-link.service';
import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';

function makePrisma() {
  return {
    router: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    routerLink: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'link-new' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
    routerLinkMember: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
    },
    voucher: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    session: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { bytesIn: 0n, bytesOut: 0n } }),
      count: jest.fn().mockResolvedValue(0),
    },
  };
}

const crypto = {
  encrypt: jest.fn((s: string) => `enc(${s})`),
  decrypt: jest.fn((s: string) => s.replace(/^enc\(|\)$/g, '')),
};
const eventLog = { warning: jest.fn(), success: jest.fn() };
function makeConfig(radiusEnabled = true) {
  return {
    get: jest.fn((key: string) => {
      if (key === 'WG_SUBNET_BASE') return '10.20.0.0/24';
      if (key === 'RADIUS_ENABLED') return radiusEnabled;
      return 30;
    }),
  };
}
const config = makeConfig();

const subscriptions = { assertRouterLinking: jest.fn().mockResolvedValue(undefined) };

const clientsSync = { sync: jest.fn().mockResolvedValue(0) };

const alerts = { emit: jest.fn().mockResolvedValue(true) };

function build(
  prisma: any,
  remote: any = { run: jest.fn() },
  cfg: any = config,
  subs: any = subscriptions,
) {
  return new RouterLinkService(
    prisma,
    remote as any,
    crypto as any,
    eventLog as any,
    cfg as any,
    subs as any,
    clientsSync as any,
    alerts as any,
  );
}

beforeEach(() => jest.clearAllMocks());

describe('deriveWgServerIp', () => {
  it('= premier host du subnet (gateway .1)', () => {
    expect(deriveWgServerIp('10.20.0.0/24')).toBe('10.20.0.1');
    expect(deriveWgServerIp('10.50.0.0/16')).toBe('10.50.0.1');
  });
});

describe('assertRouterAllowedInRadiusLink', () => {
  it('refuse un routeur LOCAL dans un lien RADIUS', async () => {
    const prisma = makePrisma();
    prisma.router.findFirst.mockResolvedValue({ mode: ManagementMode.LOCAL });
    await expect(build(prisma).assertRouterAllowedInRadiusLink('r1')).rejects.toMatchObject({
      errorCode: ErrorCode.ROUTER_LINK_LOCAL_NOT_ALLOWED_IN_RADIUS,
    });
  });

  it('autorise un routeur REMOTE', async () => {
    const prisma = makePrisma();
    prisma.router.findFirst.mockResolvedValue({ mode: ManagementMode.REMOTE });
    await expect(build(prisma).assertRouterAllowedInRadiusLink('r1')).resolves.toBeUndefined();
  });
});

describe('activateLink', () => {
  const radiusLink = { id: 'link-1', authMode: RouterLinkAuthMode.RADIUS };

  function member(id: string, routerId: string, mode: ManagementMode = ManagementMode.REMOTE) {
    return { id, routerId, router: { mode } };
  }

  it('confirme radiusReadyAt pour chaque membre provisionné et rend les vouchers distribuables', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(radiusLink);
    prisma.routerLinkMember.findMany
      .mockResolvedValueOnce([member('m1', 'r1'), member('m2', 'r2')]) // boucle d'activation
      .mockResolvedValueOnce([
        { routerId: 'r1', radiusReadyAt: new Date() },
        { routerId: 'r2', radiusReadyAt: new Date() },
      ]); // reconcileDistributable (relit l'état après provisioning)
    prisma.router.findFirst.mockResolvedValue({ radiusSecretEncrypted: 'enc(sec)' });
    const remote = { run: jest.fn(async (_id: string, fn: any) => fn({})) };
    // hotspotProfileUsesRadius appelé dans le callback → on simule via le client :
    // profileNameForServer puis use-radius. On mock remote.run pour renvoyer true.
    remote.run = jest.fn().mockResolvedValue(true);

    const res = await build(prisma, remote).activateLink('link-1');

    expect(prisma.routerLinkMember.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { radiusReadyAt: expect.any(Date) },
    });
    expect(prisma.routerLinkMember.update).toHaveBeenCalledWith({
      where: { id: 'm2' },
      data: { radiusReadyAt: expect.any(Date) },
    });
    // Distribuabilité par membre : les deux routeurs READY → vouchers distribuables.
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'link-1', routerId: { in: ['r1', 'r2'] } },
      data: { radiusDistributable: true },
    });
    expect(res).toEqual({ total: 2, ready: 2 });
  });

  it('ensureRouterSecret : CAS null-guard, et adopte le secret du gagnant en cas de course', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(radiusLink);
    prisma.routerLinkMember.findMany.mockResolvedValue([member('m1', 'r1')]);
    // 1er read : pas de secret → tentative de pose ; 2e read (après count=0) : le secret du concurrent.
    prisma.router.findFirst
      .mockResolvedValueOnce({ radiusSecretEncrypted: null })
      .mockResolvedValueOnce({ radiusSecretEncrypted: 'enc(winner)' });
    // CAS perdu : un concurrent a déjà posé le secret.
    prisma.router.updateMany.mockResolvedValue({ count: 0 });
    prisma.routerLinkMember.count
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1);
    const remote = { run: jest.fn().mockResolvedValue(true) };

    await build(prisma, remote).activateLink('link-1');

    // Pose conditionnelle sur secret ENCORE nul (jamais un update inconditionnel).
    expect(prisma.router.updateMany).toHaveBeenCalledWith({
      where: { id: 'r1', radiusSecretEncrypted: null },
      data: { radiusSecretEncrypted: expect.any(String) },
    });
    expect(prisma.router.update).not.toHaveBeenCalled();
    // Course perdue → relit et adopte le secret du gagnant (2 reads).
    expect(prisma.router.findFirst).toHaveBeenCalledTimes(2);
  });

  it("l'échec d'un membre n'empêche pas les autres (per-router) et bloque la distribuabilité", async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(radiusLink);
    prisma.routerLinkMember.findMany
      .mockResolvedValueOnce([member('m1', 'r1'), member('m2', 'r2')]) // boucle d'activation
      .mockResolvedValueOnce([
        { routerId: 'r1', radiusReadyAt: null }, // m1 a échoué → PENDING
        { routerId: 'r2', radiusReadyAt: new Date() }, // m2 READY
      ]); // reconcileDistributable
    prisma.router.findFirst.mockResolvedValue({ radiusSecretEncrypted: 'enc(sec)' });
    const remote = {
      run: jest
        .fn()
        .mockRejectedValueOnce(new Error('unreachable')) // m1 échoue
        .mockResolvedValueOnce(true), // m2 ok
    };

    const res = await build(prisma, remote).activateLink('link-1');

    // m1 n'est jamais confirmé, m2 oui
    expect(prisma.routerLinkMember.update).toHaveBeenCalledTimes(1);
    expect(prisma.routerLinkMember.update).toHaveBeenCalledWith({
      where: { id: 'm2' },
      data: { radiusReadyAt: expect.any(Date) },
    });
    expect(eventLog.warning).toHaveBeenCalledWith(
      expect.anything(),
      'RouterLinkMember',
      'm1',
      expect.objectContaining({ errorCode: ErrorCode.RADIUS_PROVISION_FAILED }),
    );
    // Par membre : r2 (READY) → distribuable ; r1 (PENDING) → non distribuable.
    // Le routeur sain n'est plus pénalisé par l'échec de l'autre.
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'link-1', routerId: { in: ['r2'] } },
      data: { radiusDistributable: true },
    });
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'link-1', routerId: { in: ['r1'] } },
      data: { radiusDistributable: false },
    });
    expect(res).toEqual({ total: 2, ready: 1 });
  });

  it('génère et persiste un secret chiffré si absent', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(radiusLink);
    prisma.routerLinkMember.findMany.mockResolvedValue([member('m1', 'r1')]);
    prisma.router.findFirst.mockResolvedValue({ radiusSecretEncrypted: null });
    prisma.routerLinkMember.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    const remote = { run: jest.fn().mockResolvedValue(true) };

    await build(prisma, remote).activateLink('link-1');

    // Pose CAS (conditionnelle sur secret encore nul), pas un update inconditionnel.
    expect(prisma.router.updateMany).toHaveBeenCalledWith({
      where: { id: 'r1', radiusSecretEncrypted: null },
      data: { radiusSecretEncrypted: expect.stringMatching(/^enc\(/) },
    });
  });

  it('ignore les membres LOCAL (V1 REMOTE only)', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(radiusLink);
    prisma.routerLinkMember.findMany.mockResolvedValue([
      member('m1', 'r1', ManagementMode.LOCAL),
    ]);
    prisma.routerLinkMember.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const remote = { run: jest.fn() };

    await build(prisma, remote).activateLink('link-1');

    expect(remote.run).not.toHaveBeenCalled();
    expect(prisma.routerLinkMember.update).not.toHaveBeenCalled();
  });
});

describe('createLink', () => {
  it('crée un lien DIRECT avec ses membres (tenantId explicite, audit émis)', async () => {
    const prisma = makePrisma();
    prisma.router.findMany.mockResolvedValue([{ id: 'r1' }, { id: 'r2' }]);
    prisma.routerLink.findMany.mockResolvedValue([]); // slug libre
    prisma.routerLink.create.mockResolvedValue({ id: 'link-1', authMode: RouterLinkAuthMode.DIRECT });

    await build(prisma).createLink('t1', 'u1', {
      name: 'Hotspot Centre',
      authMode: RouterLinkAuthMode.DIRECT,
      routerIds: ['r1', 'r2'],
    });

    const arg = prisma.routerLink.create.mock.calls[0][0];
    expect(arg.data.tenantId).toBe('t1');
    expect(arg.data.slug).toBe('hotspot-centre');
    expect(arg.data.routers.create).toEqual([
      { tenantId: 't1', routerId: 'r1' },
      { tenantId: 't1', routerId: 'r2' },
    ]);
    expect(eventLog.success).toHaveBeenCalledWith(
      expect.anything(),
      'RouterLink',
      'link-1',
      expect.objectContaining({ authMode: RouterLinkAuthMode.DIRECT }),
      { tenantId: 't1', userId: 'u1' },
    );
  });

  it('option payante : refuse la création si le tenant n\'a pas le droit routerLinking', async () => {
    const prisma = makePrisma();
    const denied = {
      assertRouterLinking: jest.fn().mockRejectedValue(
        new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ROUTER_LINKING_NOT_ENTITLED, 'x'),
      ),
    };
    await expect(
      build(prisma, undefined, config, denied).createLink('t1', 'u1', {
        name: 'Hotspot Centre',
        authMode: RouterLinkAuthMode.DIRECT,
        routerIds: ['r1'],
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ROUTER_LINKING_NOT_ENTITLED });
    expect(prisma.routerLink.create).not.toHaveBeenCalled();
  });

  it('crée un lien RADIUS en validant chaque routeur (REMOTE ok)', async () => {
    const prisma = makePrisma();
    prisma.router.findMany.mockResolvedValue([{ id: 'r1' }]);
    prisma.router.findFirst.mockResolvedValue({ mode: ManagementMode.REMOTE });
    prisma.routerLink.create.mockResolvedValue({ id: 'link-1' });

    await build(prisma).createLink('t1', 'u1', {
      name: 'L',
      authMode: RouterLinkAuthMode.RADIUS,
      routerIds: ['r1'],
    });
    expect(prisma.router.findFirst).toHaveBeenCalled();
    expect(prisma.routerLink.create).toHaveBeenCalled();
  });

  it('garde-fou : refuse un routeur LOCAL à la création RADIUS', async () => {
    const prisma = makePrisma();
    prisma.router.findMany.mockResolvedValue([{ id: 'r1' }]);
    prisma.router.findFirst.mockResolvedValue({ mode: ManagementMode.LOCAL });

    await expect(
      build(prisma).createLink('t1', 'u1', {
        name: 'L',
        authMode: RouterLinkAuthMode.RADIUS,
        routerIds: ['r1'],
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ROUTER_LINK_LOCAL_NOT_ALLOWED_IN_RADIUS });
    expect(prisma.routerLink.create).not.toHaveBeenCalled();
  });

  it('rejette un routeur hors tenant / inexistant (ROUTER_NOT_FOUND)', async () => {
    const prisma = makePrisma();
    prisma.router.findMany.mockResolvedValue([{ id: 'r1' }]); // r2 absent

    await expect(
      build(prisma).createLink('t1', 'u1', {
        name: 'L',
        authMode: RouterLinkAuthMode.DIRECT,
        routerIds: ['r1', 'r2'],
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ROUTER_NOT_FOUND });
  });
});

describe('addMembers', () => {
  it('garde-fou LOCAL sur un lien RADIUS', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue({ id: 'link-1', authMode: RouterLinkAuthMode.RADIUS });
    prisma.router.findMany.mockResolvedValue([{ id: 'r9' }]);
    prisma.router.findFirst.mockResolvedValue({ mode: ManagementMode.LOCAL });

    await expect(
      build(prisma).addMembers('t1', 'u1', 'link-1', ['r9']),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ROUTER_LINK_LOCAL_NOT_ALLOWED_IN_RADIUS });
    expect(prisma.routerLinkMember.createMany).not.toHaveBeenCalled();
  });

  it('ajoute les membres avec tenantId (skipDuplicates)', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst
      .mockResolvedValueOnce({ id: 'link-1', authMode: RouterLinkAuthMode.DIRECT }) // assertOwnLink
      .mockResolvedValueOnce({ id: 'link-1', authMode: RouterLinkAuthMode.DIRECT, routers: [] }); // getLink
    prisma.router.findMany.mockResolvedValue([{ id: 'r1' }]);

    await build(prisma).addMembers('t1', 'u1', 'link-1', ['r1']);
    expect(prisma.routerLinkMember.createMany).toHaveBeenCalledWith({
      data: [{ linkId: 'link-1', tenantId: 't1', routerId: 'r1' }],
      skipDuplicates: true,
    });
  });

  it('lien DIRECT : pas de reconcile de distribuabilité', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst
      .mockResolvedValueOnce({ id: 'link-1', authMode: RouterLinkAuthMode.DIRECT, status: 'ACTIVE' })
      .mockResolvedValueOnce({ id: 'link-1', authMode: RouterLinkAuthMode.DIRECT, routers: [] });
    prisma.router.findMany.mockResolvedValue([{ id: 'r1' }]);

    await build(prisma).addMembers('t1', 'u1', 'link-1', ['r1']);
    expect(prisma.voucher.updateMany).not.toHaveBeenCalled();
  });

  it('lien RADIUS actif : le nouveau NAS PENDING ne dégrade QUE ses vouchers, pas ceux du membre sain', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst
      .mockResolvedValueOnce({ id: 'link-1', authMode: RouterLinkAuthMode.RADIUS, status: 'ACTIVE' }) // assertOwnLink
      .mockResolvedValueOnce({ id: 'link-1', authMode: RouterLinkAuthMode.RADIUS, routers: [] }); // getLink
    prisma.router.findMany.mockResolvedValue([{ id: 'r1' }]);
    prisma.router.findFirst.mockResolvedValue({ mode: ManagementMode.REMOTE }); // assertRouterAllowedInRadiusLink
    // reconcileDistributable (par membre) : r0 déjà READY, r1 fraîchement ajouté PENDING.
    prisma.routerLinkMember.findMany.mockResolvedValue([
      { routerId: 'r0', radiusReadyAt: new Date() },
      { routerId: 'r1', radiusReadyAt: null },
    ]);

    await build(prisma).addMembers('t1', 'u1', 'link-1', ['r1']);
    // r0 (membre sain) : ses tickets déjà vendus restent distribuables.
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'link-1', routerId: { in: ['r0'] } },
      data: { radiusDistributable: true },
    });
    // r1 (nouveau, non provisionné) : seul lui est non distribuable.
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'link-1', routerId: { in: ['r1'] } },
      data: { radiusDistributable: false },
    });
  });
});

describe('renameLink', () => {
  it('met à jour name + slug recalculé et audite op:rename (tenant-scopé)', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst
      .mockResolvedValueOnce({ id: 'link-1', authMode: RouterLinkAuthMode.DIRECT, status: 'ACTIVE' }) // assertOwnLink
      .mockResolvedValueOnce({ id: 'link-1', name: 'Hotspot Nord', routers: [] }); // getLink
    prisma.routerLink.findMany.mockResolvedValue([]); // slug libre

    await build(prisma).renameLink('t1', 'u1', 'link-1', 'Hotspot Nord');

    expect(prisma.routerLink.updateMany).toHaveBeenCalledWith({
      where: { id: 'link-1', tenantId: 't1' },
      data: { name: 'Hotspot Nord', slug: 'hotspot-nord' },
    });
    expect(eventLog.success).toHaveBeenCalledWith(
      expect.anything(),
      'RouterLink',
      'link-1',
      expect.objectContaining({ op: 'rename', name: 'Hotspot Nord' }),
      { tenantId: 't1', userId: 'u1' },
    );
  });

  it('refuse un lien absent pour ce tenant (NOT_FOUND, aucun update)', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(null);
    await expect(build(prisma).renameLink('t1', 'u1', 'link-x', 'X')).rejects.toMatchObject({
      errorCode: ErrorCode.REMOTE_ACCESS_NOT_FOUND,
    });
    expect(prisma.routerLink.updateMany).not.toHaveBeenCalled();
  });
});

describe('isolation tenant', () => {
  it('getLink d\'un lien absent pour ce tenant → NOT_FOUND', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(null);
    await expect(build(prisma).getLink('t1', 'link-x')).rejects.toMatchObject({
      errorCode: ErrorCode.REMOTE_ACCESS_NOT_FOUND,
    });
    expect(prisma.routerLink.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'link-x', tenantId: 't1' } }),
    );
  });

  it('activate d\'un lien d\'un autre tenant → NOT_FOUND', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(null);
    await expect(build(prisma).activate('t1', 'u1', 'link-x')).rejects.toMatchObject({
      errorCode: ErrorCode.REMOTE_ACCESS_NOT_FOUND,
    });
  });
});

describe('activate (gate RADIUS_ENABLED + délégation)', () => {
  it('RADIUS_ENABLED=false → RADIUS_DISABLED (409), aucune délégation', async () => {
    const prisma = makePrisma();
    await expect(
      build(prisma, { run: jest.fn() }, makeConfig(false)).activate('t1', 'u1', 'link-1'),
    ).rejects.toMatchObject({ errorCode: ErrorCode.RADIUS_DISABLED });
    expect(prisma.routerLink.findFirst).not.toHaveBeenCalled();
  });

  it('RADIUS_ENABLED=true → délègue à activateLink et audite', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst
      .mockResolvedValueOnce({ id: 'link-1', authMode: RouterLinkAuthMode.RADIUS }) // assertOwnLink
      .mockResolvedValueOnce({ id: 'link-1', authMode: RouterLinkAuthMode.RADIUS }); // activateLink
    prisma.routerLinkMember.findMany.mockResolvedValue([]);
    prisma.routerLinkMember.count.mockResolvedValue(0);

    const res = await build(prisma).activate('t1', 'u1', 'link-1');
    expect(res).toEqual({ total: 0, ready: 0 });
    expect(eventLog.success).toHaveBeenCalledWith(
      expect.anything(),
      'RouterLink',
      'link-1',
      expect.objectContaining({ op: 'activate' }),
      { tenantId: 't1', userId: 'u1' },
    );
  });
});

describe('deactivate (tenant-aware)', () => {
  it('asserte le tenant puis délègue à deactivateLink', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue({ id: 'link-1', authMode: RouterLinkAuthMode.RADIUS });
    prisma.routerLinkMember.findMany.mockResolvedValue([]);
    await build(prisma).deactivate('t1', 'u1', 'link-1');
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'link-1' },
      data: { radiusDistributable: false },
    });
    expect(eventLog.success).toHaveBeenCalledWith(
      expect.anything(),
      'RouterLink',
      'link-1',
      expect.objectContaining({ op: 'deactivate' }),
      { tenantId: 't1', userId: 'u1' },
    );
  });
});

describe('archive (suppression de lien)', () => {
  it('RADIUS : démantèle puis passe le lien en ARCHIVED + audit DELETE', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue({ id: 'link-1', authMode: RouterLinkAuthMode.RADIUS, status: 'ACTIVE' });
    prisma.routerLinkMember.findMany.mockResolvedValue([]);
    await build(prisma).archive('t1', 'u1', 'link-1');
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'link-1' },
      data: { radiusDistributable: false },
    }); // via deactivateLink (démantèlement)
    expect(prisma.routerLink.update).toHaveBeenCalledWith({
      where: { id: 'link-1' },
      data: { status: 'ARCHIVED' },
    });
    expect(eventLog.success).toHaveBeenCalledWith(
      expect.anything(),
      'RouterLink',
      'link-1',
      expect.objectContaining({ op: 'archive' }),
      { tenantId: 't1', userId: 'u1' },
    );
  });
});

describe('deactivateLink', () => {
  it('retire la délégation, remet radiusReadyAt=null et radiusDistributable=false', async () => {
    const prisma = makePrisma();
    prisma.routerLinkMember.findMany.mockResolvedValue([
      { id: 'm1', routerId: 'r1', router: { mode: ManagementMode.REMOTE } },
    ]);
    const remote = { run: jest.fn().mockResolvedValue(undefined) };

    await build(prisma, remote).deactivateLink('link-1');

    expect(remote.run).toHaveBeenCalled();
    expect(prisma.routerLinkMember.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { radiusReadyAt: null },
    });
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { linkId: 'link-1' },
      data: { radiusDistributable: false },
    });
  });

  it('conserve use-radius sur un membre encore dans un autre lien RADIUS actif (regression audit-p3 radius-link)', async () => {
    const prisma = makePrisma();
    prisma.routerLinkMember.findMany.mockResolvedValue([
      { id: 'm1', routerId: 'r1', radiusReadyAt: new Date(), router: { mode: ManagementMode.REMOTE } },
    ]);
    prisma.routerLinkMember.count.mockResolvedValue(1); // r1 sert un autre lien actif
    const remote = { run: jest.fn().mockResolvedValue(undefined) };

    await build(prisma, remote).deactivateLink('link-1');

    expect(remote.run).not.toHaveBeenCalled();
    // le lien est tout de même démantelé en base pour r1
    expect(prisma.routerLinkMember.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { radiusReadyAt: null },
    });
  });
});

describe('removeMember', () => {
  const RADIUS_ACTIVE = {
    id: 'link-1',
    authMode: RouterLinkAuthMode.RADIUS,
    status: 'ACTIVE',
  };

  it('démantèle la délégation RADIUS du NAS retiré puis resync (lien RADIUS actif)', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(RADIUS_ACTIVE);
    prisma.router.findFirst.mockResolvedValue({ mode: ManagementMode.REMOTE });
    // Membre restant après retrait de r1 (reconcileDistributable le relit).
    prisma.routerLinkMember.findMany.mockResolvedValue([{ routerId: 'r2', radiusReadyAt: new Date() }]);
    const remote = { run: jest.fn().mockResolvedValue(undefined) };

    await build(prisma, remote).removeMember('t1', 'actor', 'link-1', 'r1');

    // use-radius coupé sur le routeur retiré
    expect(remote.run).toHaveBeenCalled();
    // membre supprimé
    expect(prisma.routerLinkMember.deleteMany).toHaveBeenCalledWith({
      where: { linkId: 'link-1', tenantId: 't1', routerId: 'r1' },
    });
    // clients.conf re-poussé (NAS retiré de FreeRADIUS) + distribuabilité recalculée
    expect(clientsSync.sync).toHaveBeenCalled();
    expect(prisma.voucher.updateMany).toHaveBeenCalled();
  });

  it('ne coupe PAS use-radius si le routeur sert un autre lien RADIUS actif (regression audit-p3 radius-link)', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(RADIUS_ACTIVE);
    prisma.router.findFirst.mockResolvedValue({ mode: ManagementMode.REMOTE });
    prisma.routerLinkMember.findMany.mockResolvedValue([{ routerId: 'r2', radiusReadyAt: new Date() }]);
    // r1 est encore membre d'un AUTRE lien RADIUS actif.
    prisma.routerLinkMember.count.mockResolvedValue(1);
    const remote = { run: jest.fn().mockResolvedValue(undefined) };

    await build(prisma, remote).removeMember('t1', 'actor', 'link-1', 'r1');

    // use-radius NON coupé sur l'appareil (il sert un autre lien)…
    expect(remote.run).not.toHaveBeenCalled();
    // …mais le membre est bien retiré de CE lien.
    expect(prisma.routerLinkMember.deleteMany).toHaveBeenCalledWith({
      where: { linkId: 'link-1', tenantId: 't1', routerId: 'r1' },
    });
  });

  it('ne touche ni au routeur ni à FreeRADIUS pour un lien DIRECT', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue({
      id: 'link-1',
      authMode: RouterLinkAuthMode.DIRECT,
      status: 'ACTIVE',
    });
    const remote = { run: jest.fn() };

    await build(prisma, remote).removeMember('t1', 'actor', 'link-1', 'r1');

    expect(remote.run).not.toHaveBeenCalled();
    expect(clientsSync.sync).not.toHaveBeenCalled();
    expect(prisma.routerLinkMember.deleteMany).toHaveBeenCalled();
  });

  it('ne démantèle pas un lien RADIUS non actif (ARCHIVED)', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue({
      id: 'link-1',
      authMode: RouterLinkAuthMode.RADIUS,
      status: 'ARCHIVED',
    });
    const remote = { run: jest.fn() };

    await build(prisma, remote).removeMember('t1', 'actor', 'link-1', 'r1');

    expect(remote.run).not.toHaveBeenCalled();
    expect(clientsSync.sync).not.toHaveBeenCalled();
  });
});

describe('suppression d’un routeur — démontage RADIUS', () => {
  const membership = (status: string, mode: ManagementMode = ManagementMode.REMOTE) => ({
    linkId: 'link-1',
    link: { status },
    router: { mode },
  });

  it('lien RADIUS actif, routeur REMOTE : appareil à couper + resync, sans rien modifier', async () => {
    const prisma = makePrisma();
    prisma.routerLinkMember.findMany.mockResolvedValue([membership('ACTIVE')]);
    const remote = { run: jest.fn() };

    const plan = await build(prisma, remote).planRouterRemoval('r1');

    expect(prisma.routerLinkMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { routerId: 'r1', link: { authMode: RouterLinkAuthMode.RADIUS } } }),
    );
    // Non-régression : aucune commande appareil avant que la suppression soit validée.
    expect(remote.run).not.toHaveBeenCalled();
    expect(plan).toEqual({ needsSync: true, activeLinkIds: ['link-1'], disableOnDevice: true });
  });

  it('lien RADIUS actif, routeur LOCAL : pas d’appareil à couper', async () => {
    const prisma = makePrisma();
    prisma.routerLinkMember.findMany.mockResolvedValue([membership('ACTIVE', ManagementMode.LOCAL)]);

    await expect(build(prisma, { run: jest.fn() }).planRouterRemoval('r1')).resolves.toEqual({
      needsSync: true,
      activeLinkIds: ['link-1'],
      disableOnDevice: false,
    });
  });

  it('lien RADIUS non actif : pas d’appareil mais resync (le NAS peut être dans clients.conf)', async () => {
    const prisma = makePrisma();
    prisma.routerLinkMember.findMany.mockResolvedValue([membership('ARCHIVED')]);

    await expect(build(prisma, { run: jest.fn() }).planRouterRemoval('r1')).resolves.toEqual({
      needsSync: true,
      activeLinkIds: [],
      disableOnDevice: false,
    });
  });

  it('routeur hors de tout lien RADIUS : rien à faire', async () => {
    const prisma = makePrisma();
    prisma.routerLinkMember.findMany.mockResolvedValue([]);
    const service = build(prisma, { run: jest.fn() });

    const plan = await service.planRouterRemoval('r1');
    await service.syncAfterRouterRemoval(plan);

    expect(plan).toEqual({ needsSync: false, activeLinkIds: [], disableOnDevice: false });
    expect(clientsSync.sync).not.toHaveBeenCalled();
  });

  it('après la suppression : re-pousse clients.conf et recalcule la distribuabilité du lien', async () => {
    const prisma = makePrisma();
    prisma.routerLinkMember.findMany.mockResolvedValue([{ routerId: 'r2', radiusReadyAt: new Date() }]);

    await build(prisma, { run: jest.fn() }).syncAfterRouterRemoval({ needsSync: true, activeLinkIds: ['link-1'], disableOnDevice: false });

    expect(clientsSync.sync).toHaveBeenCalledTimes(1);
    expect(prisma.voucher.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { linkId: 'link-1', routerId: { in: ['r2'] } } }),
    );
  });
});

describe('provisionMember — active /radius incoming (CoA)', () => {
  it('appelle /radius/incoming/set accept=yes sur le routeur', async () => {
    const prisma = makePrisma();
    prisma.router.findFirst.mockResolvedValue({ radiusSecretEncrypted: 'enc(sec)' });

    const calls: string[][] = [];
    const fakeClient = {
      command: jest.fn(async (words: string[]) => {
        calls.push(words);
        if (words[0] === '/ip/hotspot/print') {
          return [{ '.id': '*s', name: 'mikrolan', profile: 'prof' }];
        }
        if (words[0] === '/ip/hotspot/profile/print') {
          return [{ '.id': '*p', name: 'prof', 'use-radius': 'yes' }];
        }
        return [];
      }),
    };
    const remote = { run: jest.fn(async (_id: string, fn: any) => fn(fakeClient)) };

    const ok = await build(prisma, remote).provisionMember(
      'link-1',
      { id: 'm1', routerId: 'r1', radiusReadyAt: null },
      { server: '10.20.0.1', interimUpdate: '30s' },
    );

    expect(ok).toBe(true);
    expect(calls).toContainEqual(['/radius/incoming/set', '=accept=yes', '=port=3799']);
    expect(prisma.routerLinkMember.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { radiusReadyAt: expect.any(Date) },
    });
  });
});

describe('setQuota', () => {
  const linkRow = {
    id: 'link-1',
    name: 'L',
    slug: 'l',
    status: 'ACTIVE',
    authMode: RouterLinkAuthMode.RADIUS,
    linkQuotaBytes: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    routers: [],
  };

  it('convertit les Mo en octets et renvoie linkQuotaMb', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst
      .mockResolvedValueOnce({ id: 'link-1', authMode: 'RADIUS', status: 'ACTIVE' }) // assertOwnLink
      .mockResolvedValueOnce({ ...linkRow, linkQuotaBytes: 10n * 1024n * 1024n }); // getLink

    const view = await build(prisma).setQuota('tenant-1', 'actor-1', 'link-1', 10);

    expect(prisma.routerLink.updateMany).toHaveBeenCalledWith({
      where: { id: 'link-1', tenantId: 'tenant-1' },
      data: { linkQuotaBytes: 10n * 1024n * 1024n },
    });
    expect(view.linkQuotaMb).toBe(10);
  });

  it('null efface le quota (illimité)', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst
      .mockResolvedValueOnce({ id: 'link-1', authMode: 'RADIUS', status: 'ACTIVE' })
      .mockResolvedValueOnce(linkRow);

    const view = await build(prisma).setQuota('tenant-1', 'actor-1', 'link-1', null);

    expect(prisma.routerLink.updateMany).toHaveBeenCalledWith({
      where: { id: 'link-1', tenantId: 'tenant-1' },
      data: { linkQuotaBytes: null },
    });
    expect(view.linkQuotaMb).toBeNull();
  });
});

describe('getUsage', () => {
  it('agrège les octets de tous les vouchers du lien + sessions actives, scopé tenant', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue({ linkQuotaBytes: 10n * 1024n * 1024n });
    prisma.session.aggregate.mockResolvedValue({
      _sum: { bytesIn: 2n * 1024n * 1024n, bytesOut: 1n * 1024n * 1024n },
    });
    prisma.session.count.mockResolvedValue(3);

    const usage = await build(prisma).getUsage('tenant-1', 'link-1');

    expect(usage).toEqual({
      usedBytes: (3n * 1024n * 1024n).toString(),
      quotaBytes: (10n * 1024n * 1024n).toString(),
      activeSessions: 3,
    });
    expect(prisma.session.aggregate).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-1', voucher: { linkId: 'link-1' } },
      _sum: { bytesIn: true, bytesOut: true },
    });
  });

  it('quotaBytes null quand le lien est illimité', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue({ linkQuotaBytes: null });

    const usage = await build(prisma).getUsage('tenant-1', 'link-1');
    expect(usage.quotaBytes).toBeNull();
    expect(usage.usedBytes).toBe('0');
  });

  it('404 si le lien n’appartient pas au tenant', async () => {
    const prisma = makePrisma();
    prisma.routerLink.findFirst.mockResolvedValue(null);
    await expect(build(prisma).getUsage('tenant-1', 'link-x')).rejects.toBeInstanceOf(
      BusinessException,
    );
  });
});
