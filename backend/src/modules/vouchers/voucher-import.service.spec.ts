import { VoucherBatchStatus } from '@prisma/client';
import { makeEventLogStub } from '../../common/testing/event-log.stub';
import { listHotspotUsers, type RouterHotspotUser } from '../../common/routeros/hotspot.ops';
import { VoucherImportService, classifyRouterUsers } from './voucher-import.service';
import { importRouterUsersSchema } from './dto/voucher.schemas';

jest.mock('../../common/context/tenant-context', () => ({
  getTenantContext: jest.fn(() => ({ tenantId: 't1', userId: 'u1' })),
}));

const ROUTER = '22222222-2222-4222-8222-222222222222';
const PLAN_1H = { id: 'plan-1h', name: '1 heure', userProfile: '1h' };
const PLAN_1J = { id: 'plan-1j', name: '1 jour', userProfile: '1j' };

const user = (name: string, over: Partial<RouterHotspotUser> = {}): RouterHotspotUser => ({
  id: `*${name}`,
  name,
  password: name,
  profile: '1h',
  uptime: '0s',
  disabled: false,
  ...over,
});

describe('listHotspotUsers', () => {
  it('lit en lecture seule et écarte les entrées système', async () => {
    const command = jest.fn().mockResolvedValue([
      { '.id': '*1', name: 'default-trial', default: 'true' },
      { '.id': '*2', name: 'abc', password: 'abc', profile: '1h', uptime: '0s', disabled: 'false' },
      { '.id': '*3', name: 'sanspass', disabled: 'true' },
    ]);
    const out = await listHotspotUsers({ command } as never);
    expect(command.mock.calls[0][0][0]).toBe('/ip/hotspot/user/print');
    expect(out).toEqual([
      { id: '*2', name: 'abc', password: 'abc', profile: '1h', uptime: '0s', disabled: false },
      { id: '*3', name: 'sanspass', password: '', profile: 'default', uptime: '0s', disabled: true },
    ]);
  });
});

describe('classifyRouterUsers', () => {
  it('ne retient que les tickets neufs, actifs, inconnus et rattachés à un seul forfait', () => {
    const { preview, toImport } = classifyRouterUsers(
      [
        user('neuf1'),
        user('neuf2', { profile: '1j' }),
        user('connu'),
        user('utilise', { uptime: '12m3s' }),
        user('coupe', { disabled: true }),
        user('orphelin', { profile: 'vip' }),
        user('x'.repeat(65)),
      ],
      new Set(['connu']),
      [PLAN_1H, PLAN_1J],
    );
    expect(preview).toMatchObject({
      totalOnRouter: 7,
      importable: 2,
      alreadyInMikrolan: 1,
      alreadyUsed: 1,
      disabled: 1,
      invalid: 1,
      unmatchedProfiles: [{ profile: 'vip', count: 1, reason: 'NO_PLAN' }],
    });
    expect(preview.byPlan).toEqual([
      { planId: 'plan-1h', planName: '1 heure', profile: '1h', count: 1 },
      { planId: 'plan-1j', planName: '1 jour', profile: '1j', count: 1 },
    ]);
    expect(toImport.get('plan-1h')?.map((u) => u.name)).toEqual(['neuf1']);
  });

  it('refuse de deviner quand deux forfaits partagent le même profil', () => {
    const { preview, toImport } = classifyRouterUsers(
      [user('a'), user('b')],
      new Set(),
      [PLAN_1H, { ...PLAN_1J, userProfile: '1h' }],
    );
    expect(toImport.size).toBe(0);
    expect(preview.unmatchedProfiles).toEqual([{ profile: '1h', count: 2, reason: 'SEVERAL_PLANS' }]);
  });

  it('accepte l’uptime nul au format horaire et ignore un doublon de nom', () => {
    const { preview } = classifyRouterUsers(
      [user('a', { uptime: '00:00:00' }), user('a')],
      new Set(),
      [PLAN_1H],
    );
    expect(preview).toMatchObject({ importable: 1, invalid: 1 });
  });
});

function setup(users: RouterHotspotUser[], knownCodes: string[] = [], radiusMember: unknown = null) {
  const prisma = {
    router: { findFirst: jest.fn().mockResolvedValue({ identity: 'zone-marche', tenantId: 't1' }) },
    routerLinkMember: { findFirst: jest.fn().mockResolvedValue(radiusMember) },
    plan: { findMany: jest.fn().mockResolvedValue([PLAN_1H]) },
    voucher: {
      findMany: jest.fn().mockResolvedValue(knownCodes.map((code) => ({ code }))),
      createMany: jest.fn(async ({ data }: { data: unknown[]; skipDuplicates?: boolean }) => ({ count: data.length })),
    },
    voucherBatch: {
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const remote = {
    run: jest.fn(async (_id: string, fn: (c: unknown) => unknown) => {
      expect(fn).toBe(listHotspotUsers);
      return users;
    }),
  };
  const eventLog = makeEventLogStub();
  const config = { get: jest.fn(() => true) };
  const service = new VoucherImportService(prisma as never, remote as never, eventLog as never, config as never);
  return { service, prisma, remote, eventLog };
}

describe('VoucherImportService', () => {
  it('preview : n’écrit rien en base', async () => {
    const { service, prisma } = setup([user('a'), user('b')]);
    const out = await service.preview(ROUTER);
    expect(out.importable).toBe(2);
    expect(prisma.voucherBatch.create).not.toHaveBeenCalled();
    expect(prisma.voucher.createMany).not.toHaveBeenCalled();
    expect(prisma.plan.findMany.mock.calls[0][0].where).toMatchObject({ routerId: ROUTER, deletedAt: null });
  });

  it('import : un lot COMPLETED par forfait, tickets marqués provisionnés avec leur .id RouterOS', async () => {
    const { service, prisma, eventLog } = setup([user('a'), user('b', { password: 'secret' }), user('connu')], ['connu']);
    const out = await service.import(ROUTER);

    expect(out.imported).toBe(2);
    expect(out.batchIds).toHaveLength(1);
    const batch = prisma.voucherBatch.create.mock.calls[0][0].data;
    expect(batch).toMatchObject({ tenantId: 't1', planId: 'plan-1h', routerId: ROUTER, quantity: 2, pushedByServer: true });
    const created = prisma.voucher.createMany.mock.calls[0][0];
    expect(created.skipDuplicates).toBe(true);
    expect(created.data).toEqual([
      { tenantId: 't1', planId: 'plan-1h', routerId: ROUTER, batchId: batch.id, code: 'a', password: 'a', mikrotikId: '*a', createdById: 'u1' },
      { tenantId: 't1', planId: 'plan-1h', routerId: ROUTER, batchId: batch.id, code: 'b', password: 'secret', mikrotikId: '*b', createdById: 'u1' },
    ]);
    expect(prisma.voucherBatch.update.mock.calls[0][0].data).toMatchObject({
      status: VoucherBatchStatus.COMPLETED,
      generated: 2,
    });
    expect(eventLog.success).toHaveBeenCalledTimes(1);
  });

  it('import rejoué : plus rien à importer, aucun lot créé', async () => {
    const { service, prisma } = setup([user('a')], ['a']);
    const out = await service.import(ROUTER);
    expect(out).toMatchObject({ imported: 0, batchIds: [], alreadyInMikrolan: 1 });
    expect(prisma.voucherBatch.create).not.toHaveBeenCalled();
  });

  it('découpe les gros routeurs en paquets de 1000', async () => {
    const many = Array.from({ length: 2500 }, (_, i) => user(`t${i}`));
    const { service, prisma } = setup(many);
    const out = await service.import(ROUTER);
    expect(out.imported).toBe(2500);
    expect(prisma.voucher.findMany).toHaveBeenCalledTimes(3);
    expect(prisma.voucher.createMany).toHaveBeenCalledTimes(3);
  });

  it('routeur en réseau multi-routeurs (RADIUS) : refus avant toute lecture du routeur', async () => {
    const { service, remote } = setup([user('a')], [], { linkId: 'l1' });
    await expect(service.preview(ROUTER)).rejects.toMatchObject({ errorCode: 'VOUCHER_IMPORT_RADIUS_UNSUPPORTED' });
    await expect(service.import(ROUTER)).rejects.toMatchObject({ errorCode: 'VOUCHER_IMPORT_RADIUS_UNSUPPORTED' });
    expect(remote.run).not.toHaveBeenCalled();
  });

  const lanDto = (identity?: string) => ({
    items: [{ mikrotikId: '*9', name: 'lan1', password: 'lan1', profile: '1h' }],
    observedRouterIdentity: identity,
  });

  it('import LAN : enregistre les candidats du mobile sans passer par le tunnel', async () => {
    const { service, prisma, remote } = setup([]);
    const out = await service.importLan(ROUTER, lanDto('zone-marche'));
    expect(out.imported).toBe(1);
    expect(remote.run).not.toHaveBeenCalled();
    expect(prisma.voucher.createMany.mock.calls[0][0].data[0]).toMatchObject({ code: 'lan1', mikrotikId: '*9' });
  });

  it('import LAN : identité d’un autre routeur → refus, rien n’est écrit', async () => {
    const { service, prisma } = setup([]);
    await expect(service.importLan(ROUTER, lanDto('autre-routeur'))).rejects.toBeDefined();
    await expect(service.previewLan(ROUTER, lanDto('autre-routeur'))).rejects.toBeDefined();
    expect(prisma.voucherBatch.create).not.toHaveBeenCalled();
    expect(prisma.voucher.createMany).not.toHaveBeenCalled();
  });
});

describe('importRouterUsersSchema', () => {
  const item = { mikrotikId: '*1', name: 'a', password: '', profile: '1h' };
  it('borne le paquet à 2000 candidats et refuse les champs inconnus', () => {
    expect(importRouterUsersSchema.safeParse({ items: [item] }).success).toBe(true);
    expect(importRouterUsersSchema.safeParse({ items: [] }).success).toBe(false);
    expect(importRouterUsersSchema.safeParse({ items: Array(2001).fill(item) }).success).toBe(false);
    expect(importRouterUsersSchema.safeParse({ items: [{ ...item, tenantId: 'x' }] }).success).toBe(false);
  });
});
