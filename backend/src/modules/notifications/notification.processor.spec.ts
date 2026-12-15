import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { Job } from 'bullmq';
import { NotificationProcessor, PushJobData } from './notification.processor';
import { PrismaService } from '../../prisma/prisma.service';

describe('NotificationProcessor', () => {
  let processor: NotificationProcessor;
  let prisma: { notification: { update: jest.Mock; findUnique: jest.Mock } };
  const originalFetch = global.fetch;

  const makeJob = (data: Partial<PushJobData>, attemptsMade = 0): Job<PushJobData> =>
    ({
      data: {
        notificationId: 'notif-1',
        tokens: ['ExponentPushToken[a]'],
        title: 'Titre',
        body: 'Corps',
        ...data,
      },
      attemptsMade,
    }) as Job<PushJobData>;

  const okFetch = (tickets: unknown[]) =>
    jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: tickets }) });

  beforeEach(async () => {
    prisma = {
      notification: {
        update: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn().mockResolvedValue({ id: 'notif-1' }),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [NotificationProcessor, { provide: PrismaService, useValue: prisma }],
    }).compile();

    processor = module.get<NotificationProcessor>(NotificationProcessor);
    jest.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('livraison réussie : appel Expo unique, payload correct, puis update pushSentAt + retryCount = attemptsMade', async () => {
    global.fetch = okFetch([{ status: 'ok' }]);
    const before = Date.now();

    await processor.process(
      makeJob({ tokens: ['ExponentPushToken[a]'], title: 'Alerte', body: 'Message', data: { routerId: 'r1' } }, 2),
    );

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('https://exp.host/--/api/v2/push/send');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual([
      {
        to: 'ExponentPushToken[a]',
        title: 'Alerte',
        body: 'Message',
        sound: 'default',
        channelId: 'default',
        priority: 'high',
        data: { routerId: 'r1' },
      },
    ]);

    expect(prisma.notification.update).toHaveBeenCalledTimes(1);
    const updateArg = prisma.notification.update.mock.calls[0][0];
    expect(updateArg.where).toEqual({ id: 'notif-1' });
    expect(updateArg.data.retryCount).toBe(2);
    expect(updateArg.data.pushSentAt).toBeInstanceOf(Date);
    expect(updateArg.data.pushSentAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('un message par token, data omis quand vide', async () => {
    global.fetch = okFetch([{ status: 'ok' }, { status: 'ok' }]);

    await processor.process(
      makeJob({ tokens: ['ExponentPushToken[a]', 'ExponentPushToken[b]'], data: {} }),
    );

    const sent = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body) as Array<Record<string, unknown>>;
    expect(sent).toHaveLength(2);
    expect(sent[0]).not.toHaveProperty('data');
  });

  it('ticket en erreur (token mort) : loggue un warn mais met quand même à jour la notification', async () => {
    global.fetch = okFetch([{ status: 'error', message: 'invalid', details: { error: 'DeviceNotRegistered' } }]);
    const warn = jest.spyOn(processor['logger'], 'warn').mockImplementation();

    await processor.process(makeJob({}));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('DeviceNotRegistered');
    expect(prisma.notification.update).toHaveBeenCalledTimes(1);
  });

  it('réponse HTTP non ok : throw (relance BullMQ), aucune mise à jour', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500 });

    await expect(processor.process(makeJob({}))).rejects.toThrow('Expo push failed: 500');
    expect(prisma.notification.update).not.toHaveBeenCalled();
  });

  it('échec réseau (fetch rejette) : propage l erreur, aucune mise à jour', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('Network offline'));

    await expect(processor.process(makeJob({}))).rejects.toThrow('Network offline');
    expect(prisma.notification.update).not.toHaveBeenCalled();
  });

  // Non-régression : notification purgée (purge tenant) alors que son job est en file.
  it('notification supprimée avant traitement : aucun push envoyé, job terminé sans erreur', async () => {
    global.fetch = okFetch([{ status: 'ok' }]);
    prisma.notification.findUnique.mockResolvedValue(null);

    await expect(processor.process(makeJob({}))).resolves.toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(prisma.notification.update).not.toHaveBeenCalled();
  });

  it('notification supprimée pendant l envoi (P2025) : pas de throw, donc pas de relance ni de second push', async () => {
    global.fetch = okFetch([{ status: 'ok' }]);
    prisma.notification.update.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('not found', { code: 'P2025', clientVersion: 'test' }),
    );

    await expect(processor.process(makeJob({}))).resolves.toBeUndefined();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('autre erreur de mise à jour : propagée', async () => {
    global.fetch = okFetch([{ status: 'ok' }]);
    prisma.notification.update.mockRejectedValue(new Error('db down'));

    await expect(processor.process(makeJob({}))).rejects.toThrow('db down');
  });
});
