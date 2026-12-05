import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { Prisma } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import { getRequestId } from '../context/tenant-context';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  private static readonly PRISMA_STATUS_MAP: Record<
    string,
    { status: HttpStatus; message: string; errorCode: string }
  > = {
    P2002: {
      status: HttpStatus.CONFLICT,
      message: 'Conflit : la ressource existe déjà.',
      errorCode: 'CONFLICT',
    },
    P2003: {
      status: HttpStatus.CONFLICT,
      message: 'Conflit : référence liée invalide.',
      errorCode: 'CONFLICT',
    },
    P2025: {
      status: HttpStatus.NOT_FOUND,
      message: 'Ressource introuvable.',
      errorCode: 'NOT_FOUND',
    },
  };

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<FastifyReply>();

    let status: HttpStatus = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Le serveur a rencontré un problème. Réessayez.';
    let error: unknown = null;
    let errorCode: string | null = null;
    let context: Record<string, unknown> | undefined;

    const prismaMapped =
      exception instanceof Prisma.PrismaClientKnownRequestError
        ? HttpExceptionFilter.PRISMA_STATUS_MAP[exception.code]
        : undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (typeof body === 'object' && body !== null) {
        const b = body as Record<string, unknown>;
        message = (b.message as string) ?? exception.message;
        error = b.issues ?? b.error ?? null;
        errorCode = (b.errorCode as string) ?? null;
        context = b.context as Record<string, unknown> | undefined;
      }
    } else if (prismaMapped) {
      status = prismaMapped.status;
      message = prismaMapped.message;
      errorCode = prismaMapped.errorCode;
    } else {
      this.logger.error(exception);
      Sentry.captureException(exception);
      errorCode = 'INTERNAL_ERROR';
    }

    void res.status(status).send({
      success: false,
      data: null,
      message,
      error,
      requestId: getRequestId(),
      ...(errorCode ? { errorCode } : {}),
      ...(context ? { context } : {}),
    });
  }
}
