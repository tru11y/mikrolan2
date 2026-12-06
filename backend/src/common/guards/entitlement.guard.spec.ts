import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { EntitlementGuard } from './entitlement.guard';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ALWAYS_ALLOWED_KEY } from '../decorators/always-allowed.decorator';
import type { SubscriptionsService } from '../../modules/subscriptions/subscriptions.service';
import type { TenantContext } from '../context/tenant-context';

interface Meta {
  alwaysAllowed?: boolean;
  isPublic?: boolean;
}

function ctxFor(user?: Partial<TenantContext>): ExecutionContext {
  const req = { user: user as TenantContext | undefined };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => function someHandler() {},
    getClass: () => class SomeController {},
  } as unknown as ExecutionContext;
}

function guardFor(
  meta: Meta,
  localAllowed: boolean,
): { guard: EntitlementGuard; getEntitlement: jest.Mock } {
  const reflector = new Reflector();
  jest
    .spyOn(reflector, 'getAllAndOverride')
    .mockImplementation((key) => {
      if (key === ALWAYS_ALLOWED_KEY) return meta.alwaysAllowed;
      if (key === IS_PUBLIC_KEY) return meta.isPublic;
      return undefined;
    });
  const getEntitlement = jest.fn().mockResolvedValue({ localAllowed });
  const subscriptions = { getEntitlement } as unknown as SubscriptionsService;
  return { guard: new EntitlementGuard(reflector, subscriptions), getEntitlement };
}

describe('EntitlementGuard', () => {
  const owner: Partial<TenantContext> = {
    role: UserRole.OWNER,
    tenantId: 't1',
    userId: 'u1',
  };

  it('allows @AlwaysAllowed routes without checking the subscription', async () => {
    const { guard, getEntitlement } = guardFor({ alwaysAllowed: true }, false);
    await expect(guard.canActivate(ctxFor(owner))).resolves.toBe(true);
    expect(getEntitlement).not.toHaveBeenCalled();
  });

  it('allows @Public routes without checking the subscription', async () => {
    const { guard, getEntitlement } = guardFor({ isPublic: true }, false);
    await expect(guard.canActivate(ctxFor(owner))).resolves.toBe(true);
    expect(getEntitlement).not.toHaveBeenCalled();
  });

  it('allows requests with no authenticated user', async () => {
    const { guard, getEntitlement } = guardFor({}, false);
    await expect(guard.canActivate(ctxFor(undefined))).resolves.toBe(true);
    expect(getEntitlement).not.toHaveBeenCalled();
  });

  it('always allows SUPER_ADMIN, even when the tenant is suspended', async () => {
    const { guard, getEntitlement } = guardFor({}, false);
    await expect(
      guard.canActivate(ctxFor({ ...owner, role: UserRole.SUPER_ADMIN })),
    ).resolves.toBe(true);
    expect(getEntitlement).not.toHaveBeenCalled();
  });

  it('allows access when the entitlement grants localAllowed', async () => {
    const { guard, getEntitlement } = guardFor({}, true);
    await expect(guard.canActivate(ctxFor(owner))).resolves.toBe(true);
    expect(getEntitlement).toHaveBeenCalledWith('t1');
  });

  it('throws ACCOUNT_SUSPENDED when the entitlement denies localAllowed', async () => {
    const { guard } = guardFor({}, false);
    await expect(guard.canActivate(ctxFor(owner))).rejects.toMatchObject({
      response: { code: 'ACCOUNT_SUSPENDED' },
    });
    await expect(guard.canActivate(ctxFor(owner))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
