import { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { AdminBypassInterceptor } from './admin-bypass.interceptor';
import { isAdminBypass, tenantStore } from '../context/tenant-context';

function callHandler(value: unknown): { next: CallHandler; handle: jest.Mock } {
  const handle = jest.fn(() => of(value));
  return { next: { handle } as CallHandler, handle };
}

const context = {} as ExecutionContext;

describe('AdminBypassInterceptor', () => {
  const interceptor = new AdminBypassInterceptor();

  it('enables the tenant-isolation bypass for the handled request', async () => {
    const { next, handle } = callHandler('payload');
    await tenantStore.run({}, async () => {
      expect(isAdminBypass()).toBe(false);
      const result$ = interceptor.intercept(context, next);
      expect(isAdminBypass()).toBe(true);
      await expect(lastValueFrom(result$)).resolves.toBe('payload');
    });
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it('does not leak the bypass into a later request that skips the interceptor', async () => {
    await tenantStore.run({}, async () => {
      interceptor.intercept(context, callHandler('a').next);
      expect(isAdminBypass()).toBe(true);
    });

    await tenantStore.run({}, async () => {
      expect(isAdminBypass()).toBe(false);
    });
  });

  it('is a no-op (no throw) outside any tenant async scope', () => {
    expect(() =>
      interceptor.intercept(context, callHandler('x').next),
    ).not.toThrow();
    expect(isAdminBypass()).toBe(false);
  });
});
