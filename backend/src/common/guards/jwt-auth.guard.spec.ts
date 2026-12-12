import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from './jwt-auth.guard';
import { accessRevokedKey } from './access-revocation';

const SECRET = 'test-access-secret';
const jwt = new JwtService({});

function ctxFor(token: string): { ctx: ExecutionContext; req: { headers: Record<string, string>; user?: unknown } } {
  const req: { headers: Record<string, string>; user?: unknown } = { headers: { authorization: `Bearer ${token}` } };
  const ctx = {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { ctx, req };
}

function build(get: jest.Mock) {
  const reflector = { getAllAndOverride: jest.fn().mockReturnValue(false) } as unknown as Reflector;
  const config = { get: jest.fn().mockReturnValue(SECRET) };
  return new JwtAuthGuard(reflector, jwt, config as never, { get } as never);
}

async function tokenFor(userId: string): Promise<string> {
  return jwt.signAsync({ sub: userId, tid: 't1', role: UserRole.ADMIN }, { secret: SECRET, expiresIn: 900 });
}

describe('JwtAuthGuard — révocation des access tokens (compte supprimé)', () => {
  it('accepte un jeton valide non révoqué', async () => {
    const get = jest.fn().mockResolvedValue(null);
    const { ctx, req } = ctxFor(await tokenFor('u1'));

    await expect(build(get).canActivate(ctx)).resolves.toBe(true);
    expect(get).toHaveBeenCalledWith(accessRevokedKey('u1'));
    expect(req.user).toEqual({ tenantId: 't1', userId: 'u1', role: UserRole.ADMIN });
  });

  it('refuse (401) un jeton encore valide d’un utilisateur supprimé', async () => {
    const get = jest.fn().mockResolvedValue('1');
    const { ctx, req } = ctxFor(await tokenFor('u1'));

    await expect(build(get).canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(req.user).toBeUndefined();
  });

  it('fail-open si Redis échoue : l’API ne tombe pas avec Redis', async () => {
    const get = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const { ctx } = ctxFor(await tokenFor('u1'));

    await expect(build(get).canActivate(ctx)).resolves.toBe(true);
  });

  it('fail-open borné si Redis ne répond pas (file d’attente hors connexion)', async () => {
    const get = jest.fn().mockReturnValue(new Promise(() => undefined));
    const { ctx } = ctxFor(await tokenFor('u1'));

    const started = Date.now();
    await expect(build(get).canActivate(ctx)).resolves.toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('un jeton invalide est refusé sans interroger Redis', async () => {
    const get = jest.fn();
    const { ctx } = ctxFor('not-a-jwt');

    await expect(build(get).canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(get).not.toHaveBeenCalled();
  });
});
