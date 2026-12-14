// DOIT rester le tout premier import : pose RADIUS_ENABLED avant que le require
// de src/app.module n'évalue ConfigModule.forRoot (lecture synchrone de l'env).
import './enable-radius-env';
import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { ThrottlerStorage } from '@nestjs/throttler';
import { getQueueToken } from '@nestjs/bullmq';
import multipart from '@fastify/multipart';
import { Readable } from 'node:stream';
import { registerRadiusStrictParsing } from '../../src/modules/radius/radius-json.util';
import { AppModule } from '../../src/app.module';
import { MailService } from '../../src/modules/mail/mail.service';
import { REDIS_CLIENT } from '../../src/common/redis/redis.module';
import { CacheService } from '../../src/common/redis/cache.service';
import { NotificationProcessor } from '../../src/modules/notifications/notification.processor';
import { RemoteRouterService } from '../../src/modules/remote-access/remote-router.service';
import { RadiusClientsSyncService } from '../../src/modules/radius/radius-clients-sync.service';
import { SubscriptionsService } from '../../src/modules/subscriptions/subscriptions.service';

/**
 * Doubles contrôlables pour l'e2e d'onboarding RADIUS. On ne touche à AUCUN
 * composant réseau réel : les seules frontières mockées sont celles qui, en prod,
 * ouvrent une session RouterOS (RemoteRouterService.run) ou écrivent le spool
 * clients.conf (RadiusClientsSyncService.sync). Tout le reste (persistance,
 * reconcileDistributable, gardes, vérification de ticket) tourne pour de vrai sur
 * le Postgres testcontainers, et l'assertion porte sur l'état DB observable.
 */
export interface OnboardingFakes {
  /** `run()` d'un routeur distant : renvoie la valeur « use-radius confirmé ». */
  remoteRun: jest.Mock;
  /** `sync()` du spool clients.conf : succès (défaut) ou échec (fail-closed). */
  clientsSync: jest.Mock;
}

export interface OnboardingTestApp {
  app: NestFastifyApplication;
  fakes: OnboardingFakes;
}

export async function createOnboardingTestApp(): Promise<OnboardingTestApp> {
  // RADIUS_ENABLED est posé par l'import de './enable-radius-env' (avant le
  // require de app.module), ConfigModule.forRoot lisant l'env à l'import.
  const noopRedis = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
    keys: jest.fn().mockResolvedValue([]),
    ping: jest.fn().mockResolvedValue('PONG'),
    disconnect: jest.fn(),
    quit: jest.fn(),
  };

  const fakes: OnboardingFakes = {
    // Par défaut : le NAS confirme use-radius (ready = true). activateLink pose
    // alors radiusReadyAt. On ne joue jamais le vrai callback RouterOS.
    remoteRun: jest.fn().mockResolvedValue(true),
    // Par défaut : le push clients.conf réussit (1 NAS écrit).
    clientsSync: jest.fn().mockResolvedValue(1),
  };

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(MailService)
    .useValue({
      sendWelcome: jest.fn().mockResolvedValue(undefined),
      sendPasswordReset: jest.fn().mockResolvedValue(undefined),
      sendEmailVerification: jest.fn().mockResolvedValue(undefined),
      sendPurgeScheduled: jest.fn().mockResolvedValue(undefined),
      sendPurgeCancelled: jest.fn().mockResolvedValue(undefined),
    })
    .overrideProvider(ThrottlerStorage)
    .useValue({
      increment: jest.fn().mockResolvedValue({
        totalHits: 0,
        timeToExpire: 0,
        isBlocked: false,
        timeToBlockExpire: 0,
      }),
    })
    .overrideProvider(REDIS_CLIENT)
    .useValue(noopRedis)
    .overrideProvider(CacheService)
    .useValue({
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
      invalidatePrefix: jest.fn().mockResolvedValue(undefined),
    })
    .overrideProvider(getQueueToken('notifications'))
    .useValue({ add: jest.fn().mockResolvedValue({}) })
    .overrideProvider(NotificationProcessor)
    .useValue({ process: jest.fn().mockResolvedValue(undefined) })
    // Frontière réseau RouterOS : run() ne joue PAS le callback, il renvoie
    // directement la valeur « use-radius confirmé » pilotée par le test.
    .overrideProvider(RemoteRouterService)
    .useValue({
      run: (...args: unknown[]) => fakes.remoteRun(...args),
    })
    // Frontière spool clients.conf : succès ou échec (fail-closed) piloté par le test.
    .overrideProvider(RadiusClientsSyncService)
    .useValue({
      sync: (...args: unknown[]) => fakes.clientsSync(...args),
    })
    // Entitlement « liaison de routeurs » (option Entreprise) : accordé pour
    // l'ensemble du parcours. isRemoteAllowed n'est plus sollicité (run mocké)
    // mais reste permissif par cohérence.
    .overrideProvider(SubscriptionsService)
    .useValue({
      getEntitlement: jest.fn().mockResolvedValue({
        tier: 'PRO',
        localAllowed: true,
        remoteAllowed: true,
        endsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        daysLeft: 30,
        tierKey: 'enterprise',
        routerLimit: null,
        userLimit: null,
        cloudBackup: true,
        a4Printing: true,
        prioritySupport: true,
        routerLinking: true,
      }),
      assertRouterLinking: jest.fn().mockResolvedValue(undefined),
      isRemoteAllowed: jest.fn().mockResolvedValue(true),
      assertUserLimit: jest.fn().mockResolvedValue(undefined),
      assertRouterLimit: jest.fn().mockResolvedValue(undefined),
    })
    .compile();

  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(),
  );
  app.setGlobalPrefix('api');
  await app.register(multipart, { limits: { fileSize: 5 * 1024 * 1024 } });
  // Même garde qu'en production (main.ts) : parse JSON strict des routes RADIUS.
  registerRadiusStrictParsing(
    app.getHttpAdapter().getInstance() as unknown as Parameters<
      typeof registerRadiusStrictParsing
    >[0],
    (raw) => Readable.from([Buffer.from(raw, 'utf8')]),
  );

  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  return { app, fakes };
}
