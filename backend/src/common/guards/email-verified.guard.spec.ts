import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { EmailVerifiedGuard } from './email-verified.guard';
import { BusinessException } from '../exceptions/business.exception';
import { ErrorCode } from '../error-codes';
import { PrismaService } from '../../prisma/prisma.service';

function ctxFor(user?: { userId: string }): ExecutionContext {
  const req = user
    ? { user: { ...user, role: UserRole.ADMIN, tenantId: 't1' } }
    : {};
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => function someHandler() {},
    getClass: () => class SomeController {},
  } as unknown as ExecutionContext;
}

function guardFor(emailVerifiedAt: Date | null | undefined): {
  guard: EmailVerifiedGuard;
  findUnique: jest.Mock;
} {
  const findUnique = jest.fn().mockResolvedValue(
    emailVerifiedAt === undefined ? null : { emailVerifiedAt },
  );
  const prisma = { user: { findUnique } } as unknown as PrismaService;
  return { guard: new EmailVerifiedGuard(prisma), findUnique };
}

describe('EmailVerifiedGuard', () => {
  it('passe quand emailVerifiedAt est renseigné', async () => {
    const { guard } = guardFor(new Date());
    await expect(guard.canActivate(ctxFor({ userId: 'u1' }))).resolves.toBe(
      true,
    );
  });

  it('refuse (403 EMAIL_NOT_VERIFIED) quand emailVerifiedAt est null', async () => {
    const { guard } = guardFor(null);
    await expect(
      guard.canActivate(ctxFor({ userId: 'u1' })),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMAIL_NOT_VERIFIED,
      status: 403,
    });
    await expect(
      guard.canActivate(ctxFor({ userId: 'u1' })),
    ).rejects.toBeInstanceOf(BusinessException);
  });

  it('refuse quand l’utilisateur est introuvable', async () => {
    const { guard } = guardFor(undefined);
    await expect(
      guard.canActivate(ctxFor({ userId: 'u1' })),
    ).rejects.toBeInstanceOf(BusinessException);
  });

  it('refuse quand aucun user n’est attaché à la requête', async () => {
    const { guard, findUnique } = guardFor(new Date());
    await expect(guard.canActivate(ctxFor(undefined))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('interroge la bonne clef utilisateur', async () => {
    const { guard, findUnique } = guardFor(new Date());
    await guard.canActivate(ctxFor({ userId: 'u-42' }));
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'u-42' },
      select: { emailVerifiedAt: true },
    });
  });
});
