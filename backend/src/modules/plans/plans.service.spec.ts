import { makeEventLogStub } from '../../common/testing/event-log.stub';
import { PlansService } from './plans.service';

jest.mock('../../common/context/tenant-context', () => ({
  getTenantContext: jest.fn(() => ({
    tenantId: 'tenant-1',
    userId: 'user-1',
    role: 'ADMIN',
  })),
}));

function makePrisma() {
  return {
    plan: {
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    router: {
      findFirst: jest.fn(),
    },
    voucher: { count: jest.fn().mockResolvedValue(0) },
    auditLog: { create: jest.fn() },
  } as unknown;
}

function makeService(prisma?: unknown) {
  const p = prisma ?? makePrisma();
  return { service: new PlansService(p as any, makeEventLogStub() as any), prisma: p as any };
}

describe('PlansService', () => {
  describe('create', () => {
    it('creates a plan with slugified name', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue({ id: 'r1' });
      prisma.plan.findMany.mockResolvedValue([]);
      prisma.plan.create.mockResolvedValue({
        id: 'p1',
        name: '1h WiFi',
        slug: '1h-wifi',
        priceXof: 500,
        durationMinutes: 60,
        createdAt: new Date(),
      });

      const result = await service.create('r1', {
        name: '1h WiFi',
        durationMinutes: 60,
        priceXof: 500,
        sharedUsers: 2,
      });

      expect(result.name).toBe('1h WiFi');
      expect(prisma.plan.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            routerId: 'r1',
            name: '1h WiFi',
            priceXof: 500,
            sharedUsers: 2,
          }),
        }),
      );
    });

    it('throws 404 if router does not exist', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue(null);

      await expect(
        service.create('bad-router', { name: 'Plan', durationMinutes: 60, priceXof: 100, sharedUsers: 1 }),
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('findAll', () => {
    it('returns plans for a router', async () => {
      const { service, prisma } = makeService();
      prisma.plan.findMany.mockResolvedValue([
        { id: 'p1', name: 'Plan A' },
        { id: 'p2', name: 'Plan B' },
      ]);

      const result = await service.findAll('r1');

      expect(result).toHaveLength(2);
      expect(prisma.plan.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { routerId: 'r1', deletedAt: null },
        }),
      );
    });
  });

  describe('findOne', () => {
    it('returns a plan', async () => {
      const { service, prisma } = makeService();
      prisma.plan.findFirst.mockResolvedValue({ id: 'p1', name: 'Plan A' });

      const result = await service.findOne('r1', 'p1');
      expect(result.id).toBe('p1');
    });

    it('throws 404 if not found', async () => {
      const { service, prisma } = makeService();
      prisma.plan.findFirst.mockResolvedValue(null);

      await expect(service.findOne('r1', 'bad')).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('remove', () => {
    it('soft-deletes a plan', async () => {
      const { service, prisma } = makeService();
      prisma.plan.findFirst
        .mockResolvedValueOnce({ id: 'p1', name: 'Plan A' })
        .mockResolvedValueOnce({ id: 'p1', name: 'Plan A' });
      prisma.plan.update.mockResolvedValue({});

      const result = await service.remove('r1', 'p1');

      expect(result).toEqual({ deleted: true });
      expect(prisma.plan.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'p1' },
          data: expect.objectContaining({ deletedAt: expect.any(Date) }),
        }),
      );
    });
  });

  describe('sharedUsers (appareils simultanés) — jamais de valeur par défaut silencieuse', () => {
    it('create : sharedUsers est écrit tel que fourni', async () => {
      const { service, prisma } = makeService();
      prisma.router.findFirst.mockResolvedValue({ id: 'r1' });
      prisma.plan.create.mockResolvedValue({ id: 'p1', name: 'P', slug: 'p', priceXof: 500, durationMinutes: 60, createdAt: new Date() });
      await service.create('r1', { name: 'P', durationMinutes: 60, priceXof: 500, sharedUsers: 3 });
      expect(prisma.plan.create.mock.calls[0][0].data.sharedUsers).toBe(3);
    });

    it('update : sharedUsers transmis tel quel ; absent = champ non écrit', async () => {
      const { service, prisma } = makeService();
      prisma.plan.findFirst.mockResolvedValue({ id: 'p1', name: 'P' });
      prisma.plan.update.mockResolvedValue({});
      await service.update('r1', 'p1', { sharedUsers: 4 });
      expect(prisma.plan.update.mock.calls[0][0].data).toEqual({ sharedUsers: 4 });
      await service.update('r1', 'p1', { name: 'Autre' });
      expect(prisma.plan.update.mock.calls[1][0].data).toEqual({ name: 'Autre' });
    });
  });

  describe('durée verrouillée par les tickets en circulation (regression audit-p1 expiry)', () => {
    it('refuse 409 si des tickets GENERATED/ACTIVE dépendent de la durée', async () => {
      const { service, prisma } = makeService();
      prisma.plan.findFirst.mockResolvedValue({ id: 'p1', name: 'P', durationMinutes: 1440 });
      prisma.voucher.count.mockResolvedValue(3);

      await expect(service.update('r1', 'p1', { durationMinutes: 60 })).rejects.toMatchObject({
        status: 409,
      });
      expect(prisma.voucher.count).toHaveBeenCalledWith({
        where: { planId: 'p1', status: { in: ['GENERATED', 'ACTIVE'] } },
      });
      expect(prisma.plan.update).not.toHaveBeenCalled();
    });

    it('autorise le changement quand aucun ticket n’est en circulation', async () => {
      const { service, prisma } = makeService();
      prisma.plan.findFirst.mockResolvedValue({ id: 'p1', name: 'P', durationMinutes: 1440 });
      prisma.plan.update.mockResolvedValue({});

      await service.update('r1', 'p1', { durationMinutes: 60 });

      expect(prisma.plan.update.mock.calls[0][0].data).toEqual({ durationMinutes: 60 });
    });

    it('même durée renvoyée : pas de contrôle ni de refus', async () => {
      const { service, prisma } = makeService();
      prisma.plan.findFirst.mockResolvedValue({ id: 'p1', name: 'P', durationMinutes: 60 });
      prisma.plan.update.mockResolvedValue({});

      await service.update('r1', 'p1', { durationMinutes: 60, name: 'X' });

      expect(prisma.voucher.count).not.toHaveBeenCalled();
    });
  });
});
