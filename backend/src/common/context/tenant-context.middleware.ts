import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tenantStore } from './tenant-context';
import { REQUEST_ID_HEADER } from '../observability/observability.constants';

/**
 * Establishes an AsyncLocalStorage scope per request. The auth guard later
 * fills the tenant context into this scope; the Prisma tenant middleware reads
 * it to enforce row-level isolation.
 *
 * Also seeds the request's correlation id (requestId) into the same scope so
 * every log emitted during the request carries it, and echoes it back in the
 * `x-request-id` response header. An incoming `x-request-id` is honoured
 * (propagation depuis le proxy / client), otherwise a UUID is generated.
 */
@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  use(req: IncomingMessage, res: ServerResponse, next: () => void): void {
    const incoming = req.headers[REQUEST_ID_HEADER];
    const requestId =
      (typeof incoming === 'string' && incoming.length ? incoming : undefined) ??
      randomUUID();

    if (!res.headersSent) res.setHeader(REQUEST_ID_HEADER, requestId);

    tenantStore.run({ requestId }, () => next());
  }
}
