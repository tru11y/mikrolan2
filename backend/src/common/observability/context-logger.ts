import { ConsoleLogger } from '@nestjs/common';
import { getRequestId } from '../context/tenant-context';

/**
 * Logger NestJS qui préfixe chaque message émis pendant une requête par son
 * requestId, lu depuis l'AsyncLocalStorage de la requête. Les logs applicatifs
 * (services, crons déclenchés hors requête) restent inchangés quand aucun
 * requestId n'est présent dans le scope courant.
 *
 * On ne touche pas aux internes `protected` de ConsoleLogger (signatures
 * instables entre versions) : on se contente d'augmenter les messages string.
 */
export class ContextLogger extends ConsoleLogger {
  log(message: unknown, ...rest: unknown[]): void {
    super.log(this.withRequestId(message), ...rest);
  }

  error(message: unknown, ...rest: unknown[]): void {
    super.error(this.withRequestId(message), ...rest);
  }

  warn(message: unknown, ...rest: unknown[]): void {
    super.warn(this.withRequestId(message), ...rest);
  }

  debug(message: unknown, ...rest: unknown[]): void {
    super.debug(this.withRequestId(message), ...rest);
  }

  verbose(message: unknown, ...rest: unknown[]): void {
    super.verbose(this.withRequestId(message), ...rest);
  }

  fatal(message: unknown, ...rest: unknown[]): void {
    super.fatal(this.withRequestId(message), ...rest);
  }

  private withRequestId(message: unknown): unknown {
    const requestId = getRequestId();
    if (requestId && typeof message === 'string') {
      return `[req:${requestId}] ${message}`;
    }
    return message;
  }
}
