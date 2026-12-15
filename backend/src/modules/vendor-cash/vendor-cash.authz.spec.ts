import { UserRole } from '@prisma/client';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import type { TenantContext } from '../../common/context/tenant-context';
import { assertCanCancelRemittance, assertCanReadCash } from './vendor-cash.authz';

// docs/CAISSE_RAPPROCHEMENT.md §5 — qui voit l'écart d'un vendeur.

function ctx(role: UserRole): TenantContext {
  return { tenantId: 'T-1', userId: 'U-1', role };
}

function expectForbidden(fn: () => void): void {
  try {
    fn();
    fail('aurait dû refuser');
  } catch (err) {
    expect(err).toBeInstanceOf(BusinessException);
    expect((err as BusinessException).errorCode).toBe(ErrorCode.CASH_FORBIDDEN_FOR_ROLE);
    expect((err as BusinessException).getStatus()).toBe(403);
  }
}

describe('assertCanReadCash', () => {
  it('laisse passer le propriétaire', () => {
    expect(() => assertCanReadCash(ctx(UserRole.OWNER))).not.toThrow();
  });

  it('laisse passer un administrateur', () => {
    expect(() => assertCanReadCash(ctx(UserRole.ADMIN))).not.toThrow();
  });

  it('refuse un membre : l\'écart d\'une personne ne circule pas dans l\'équipe', () => {
    expectForbidden(() => assertCanReadCash(ctx(UserRole.MEMBER)));
  });

  it('refuse le vendeur lui-même : il ne voit pas son écart en v1', () => {
    expectForbidden(() => assertCanReadCash(ctx(UserRole.TICKET_VERIFIER)));
  });

  it('refuse SUPER_ADMIN : donnée commerciale du tenant, pas de la plateforme', () => {
    // Le RolesGuard laisse passer SUPER_ADMIN sur toute route : c'est
    // précisément pourquoi ce refus explicite existe.
    expectForbidden(() => assertCanReadCash(ctx(UserRole.SUPER_ADMIN)));
  });

  it('refuse une session sans contexte', () => {
    expectForbidden(() => assertCanReadCash(undefined));
  });
});

describe('assertCanCancelRemittance', () => {
  it('laisse passer le propriétaire', () => {
    expect(() => assertCanCancelRemittance(ctx(UserRole.OWNER))).not.toThrow();
  });

  it('refuse un administrateur : l\'annulation est réservée au propriétaire', () => {
    expectForbidden(() => assertCanCancelRemittance(ctx(UserRole.ADMIN)));
  });

  it('refuse MEMBER, TICKET_VERIFIER et SUPER_ADMIN', () => {
    for (const role of [UserRole.MEMBER, UserRole.TICKET_VERIFIER, UserRole.SUPER_ADMIN]) {
      expectForbidden(() => assertCanCancelRemittance(ctx(role)));
    }
  });

  it('refuse une session sans contexte', () => {
    expectForbidden(() => assertCanCancelRemittance(undefined));
  });
});
