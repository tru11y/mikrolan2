import { HttpStatus } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import type { TenantContext } from '../../common/context/tenant-context';

/**
 * Autorisations du rapprochement de caisse — fonctions PURES, testables seules.
 * Conception : docs/CAISSE_RAPPROCHEMENT.md §5.
 *
 * Le `RolesGuard` ne suffit pas ici : il laisse passer SUPER_ADMIN sur toute
 * route (hiérarchie plateforme). Or la caisse d'un vendeur est une donnée
 * commerciale du tenant, pas de la supervision plateforme : on la refuse
 * explicitement ici, en plus du guard.
 */

/** Seuls le propriétaire et les administrateurs du tenant voient la caisse. */
const CASH_READERS: ReadonlySet<UserRole> = new Set<UserRole>([
  UserRole.OWNER,
  UserRole.ADMIN,
]);

function forbidden(message: string): BusinessException {
  return new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.CASH_FORBIDDEN_FOR_ROLE, message);
}

/**
 * Lecture et saisie. Refuse :
 * - `MEMBER` : opérateur technique, pas le patron — l'écart d'une personne ne
 *   circule pas dans l'équipe ;
 * - `TICKET_VERIFIER` : le vendeur ne voit pas son propre écart en v1 ;
 * - `SUPER_ADMIN` : hors tenant, aucune raison de lire la caisse d'un client.
 */
export function assertCanReadCash(ctx: TenantContext | undefined): asserts ctx is TenantContext {
  if (!ctx) throw forbidden('Session invalide, reconnectez-vous.');
  if (!CASH_READERS.has(ctx.role)) {
    throw forbidden("Vous n'avez pas les droits pour cette action.");
  }
}

/** Annulation d'une remise : propriétaire du compte uniquement. */
export function assertCanCancelRemittance(
  ctx: TenantContext | undefined,
): asserts ctx is TenantContext {
  if (!ctx) throw forbidden('Session invalide, reconnectez-vous.');
  if (ctx.role !== UserRole.OWNER) {
    throw forbidden('Seul le propriétaire du compte peut annuler une remise.');
  }
}
