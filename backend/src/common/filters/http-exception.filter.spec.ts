import {
  ArgumentsHost,
  BadRequestException,
  ForbiddenException,
  HttpStatus,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { HttpExceptionFilter } from './http-exception.filter';
import { tenantStore } from '../context/tenant-context';

interface SentBody {
  success: boolean;
  data: null;
  message: string;
  error: unknown;
  requestId?: string;
  errorCode?: string;
  context?: Record<string, unknown>;
}

function makeHost(): {
  host: ArgumentsHost;
  send: jest.Mock;
  status: jest.Mock;
} {
  const send = jest.fn();
  const status = jest.fn().mockReturnValue({ send });
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
    }),
  } as unknown as ArgumentsHost;
  return { host, send, status };
}

function runCatch(
  filter: HttpExceptionFilter,
  exception: unknown,
  requestId?: string,
): { status: jest.Mock; body: SentBody } {
  const { host, send, status } = makeHost();
  tenantStore.run({ requestId }, () => filter.catch(exception, host));
  return { status, body: send.mock.calls[0][0] as SentBody };
}

describe('HttpExceptionFilter', () => {
  let filter: HttpExceptionFilter;

  beforeEach(() => {
    filter = new HttpExceptionFilter();
    jest
      .spyOn(
        (filter as unknown as { logger: { error: () => void } }).logger,
        'error',
      )
      .mockImplementation(() => undefined);
  });

  it('passes through an HttpException (status + message preserved)', () => {
    const { status, body } = runCatch(
      filter,
      new ForbiddenException('Accès refusé'),
    );
    expect(status).toHaveBeenCalledWith(HttpStatus.FORBIDDEN);
    expect(body.success).toBe(false);
    expect(body.data).toBeNull();
    expect(body.message).toBe('Accès refusé');
  });

  it('exposes Zod validation issues on a BadRequestException', () => {
    const issues = [{ path: 'email', message: 'Invalid email' }];
    const { status, body } = runCatch(
      filter,
      new BadRequestException({ message: 'Validation failed', issues }),
    );
    expect(status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(body.message).toBe('Validation failed');
    expect(body.error).toEqual(issues);
  });

  it('maps Prisma P2002 to 409 without leaking the raw message', () => {
    const { status, body } = runCatch(
      filter,
      new Prisma.PrismaClientKnownRequestError('Unique constraint on Users_email_key', {
        code: 'P2002',
        clientVersion: 'x',
      }),
    );
    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(body.errorCode).toBe('CONFLICT');
    expect(body.message).toBe('Conflit : la ressource existe déjà.');
    expect(JSON.stringify(body)).not.toContain('Users_email_key');
  });

  it('maps Prisma P2003 (FK) to 409', () => {
    const { status, body } = runCatch(
      filter,
      new Prisma.PrismaClientKnownRequestError('FK failed on tenantId', {
        code: 'P2003',
        clientVersion: 'x',
      }),
    );
    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(body.errorCode).toBe('CONFLICT');
    expect(JSON.stringify(body)).not.toContain('tenantId');
  });

  it('maps Prisma P2025 to 404', () => {
    const { status, body } = runCatch(
      filter,
      new Prisma.PrismaClientKnownRequestError('Record to delete does not exist', {
        code: 'P2025',
        clientVersion: 'x',
      }),
    );
    expect(status).toHaveBeenCalledWith(HttpStatus.NOT_FOUND);
    expect(body.errorCode).toBe('NOT_FOUND');
    expect(body.message).toBe('Ressource introuvable.');
  });

  it('falls back to a generic 500 for an unknown error without leaking details', () => {
    const { status, body } = runCatch(
      filter,
      new Error('DB password is hunter2 at 10.0.0.1'),
    );
    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(body.errorCode).toBe('INTERNAL_ERROR');
    expect(body.message).toBe('Le serveur a rencontré un problème. Réessayez.');
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });

  it('falls back to a generic 500 for an unmapped Prisma code', () => {
    const { status, body } = runCatch(
      filter,
      new Prisma.PrismaClientKnownRequestError('timeout', {
        code: 'P1008',
        clientVersion: 'x',
      }),
    );
    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(body.errorCode).toBe('INTERNAL_ERROR');
  });

  it('includes the requestId from the async context in the envelope', () => {
    const { body } = runCatch(
      filter,
      new ForbiddenException('nope'),
      'req-abc-123',
    );
    expect(body.requestId).toBe('req-abc-123');
  });
});
