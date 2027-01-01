import './instrument';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { registerRadiusStrictParsing } from './modules/radius/radius-json.util';
import { AppModule } from './app.module';
import { ContextLogger } from './common/observability/context-logger';
import { registerRequestTiming } from './common/observability/request-timing';
import type { AppConfig } from './config/configuration';

// Endpoint public lu avant vérification HMAC : plafonner pour éviter un DoS mémoire.
const WEBHOOK_MAX_BYTES = 64 * 1024;

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(
    AppModule,
    // Seul Caddy (loopback) est cru sur X-Forwarded-For : `req.ip` sert à
    // restreindre l'accès routeur à l'IP de l'opérateur, il ne doit pas être
    // falsifiable par un appel direct au port de l'API.
    new FastifyAdapter({ trustProxy: '127.0.0.1' }),
    { bufferLogs: true },
  ) as NestFastifyApplication;

  // Logger contextuel : préfixe chaque log émis pendant une requête par son
  // requestId (lu dans l'AsyncLocalStorage de la requête).
  app.useLogger(new ContextLogger());

  const config = app.get(ConfigService<AppConfig, true>);

  await app.register(helmet);
  await app.register(multipart, { limits: { fileSize: 5 * 1024 * 1024 } });

  // Raw body capture pour la vérification HMAC du webhook SasPay.
  // Scopé à l'URL exacte pour ne jamais perturber les autres routes JSON :
  // on remplace le parser JSON par défaut sur ces requêtes uniquement, afin
  // de conserver le corps brut (indispensable car la signature couvre les
  // octets exacts envoyés par SasPay, pas une re-sérialisation).
  const fastify = app.getHttpAdapter().getInstance();
  const timingLogger = new Logger('RequestTiming');
  registerRequestTiming(
    fastify as unknown as Parameters<typeof registerRequestTiming>[0],
    (message) => timingLogger.log(message),
  );
  registerRadiusStrictParsing(
    fastify as unknown as Parameters<typeof registerRadiusStrictParsing>[0],
    (raw) => Readable.from([Buffer.from(raw, 'utf8')]),
  );
  fastify.addHook('preParsing', (req, _reply, payload, done) => {
    if (req.url === '/api/payments/saspay/webhook' || req.url.startsWith('/api/webhooks/jeko/')) {
      const chunks: Buffer[] = [];
      let received = 0;
      payload.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > WEBHOOK_MAX_BYTES) {
          payload.destroy(new Error('Webhook body too large'));
          return;
        }
        chunks.push(chunk);
      });
      payload.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        (req as unknown as { rawBody?: string }).rawBody = raw;
        try {
          (req as unknown as { body?: unknown }).body = raw.length ? JSON.parse(raw) : {};
        } catch {
          // Laisse body indéfini : le contrôleur rejettera via Zod.
          (req as unknown as { body?: unknown }).body = {};
        }
        done(null, Readable.from([Buffer.from(raw, 'utf8')]));
      });
      payload.on('error', (err: Error) => done(err));
      return;
    }
    done(null, payload);
  });
  // Payment proofs are intentionally NOT served here (FIND-004): they are
  // private financial documents, served exclusively through the
  // authenticated/authorized endpoint in SubscriptionsController, which is
  // the only code path with tenant-isolation logic for them.
  await app.register(fastifyStatic, {
    root: join(process.cwd(), 'public', 'legal'),
    prefix: '/legal/',
    decorateReply: false,
  });

  // Arrêt gracieux : le deploy VPS fait `systemctl restart` (SIGTERM). Ces
  // hooks déclenchent les lifecycle Nest (OnModuleDestroy/OnApplicationShutdown)
  // et la fermeture propre du serveur Fastify (connexions en cours drainées).
  app.enableShutdownHooks();

  app.setGlobalPrefix('api');

  const origins = config.get('CORS_ORIGINS', { infer: true });
  app.enableCors({
    origin: origins.length ? origins : false,
    credentials: true,
  });

  const port = config.get('PORT', { infer: true });
  const host =
    config.get('HOST', { infer: true }) ??
    (config.get('NODE_ENV', { infer: true }) === 'production' ? '127.0.0.1' : '0.0.0.0');
  await app.listen(port, host);

  // Accroche la gateway du tunnel WSS 443 à l'évènement `upgrade` du serveur
  // HTTP sous-jacent (Fastify), APRÈS listen pour que le serveur existe. Le
  // filtrage de path (`/remote-tunnel`) et l'auth par ticket sont dans la gateway.
  const { RemoteTunnelGateway } = await import(
    './modules/remote-access/tunnel/remote-tunnel.gateway'
  );
  const tunnelGateway = app.get(RemoteTunnelGateway);
  tunnelGateway.attach(fastify.server);

  new Logger('Bootstrap').log(`MikroLan API on :${port}`);
}

void bootstrap();
