import { LoginThrottleService } from './login-throttle.service';

function build() {
  const redis = {
    get: jest.fn(),
    eval: jest.fn().mockResolvedValue(1),
    del: jest.fn().mockResolvedValue(1),
  };
  const service = new LoginThrottleService(redis as never);
  return { service, redis };
}

describe('LoginThrottleService — verrou par IP', () => {
  it('normalise l’IP dans la clé', async () => {
    const { service, redis } = build();
    redis.get.mockResolvedValueOnce(null);
    await service.isIpLocked('  10.0.0.1 ');
    expect(redis.get).toHaveBeenCalledWith('login:ip:10.0.0.1');
  });

  it('pas verrouillé sous le seuil, verrouillé au seuil', async () => {
    const { service, redis } = build();
    redis.get.mockResolvedValueOnce('9');
    expect(await service.isIpLocked('10.0.0.1')).toBe(false);
    redis.get.mockResolvedValueOnce('10');
    expect(await service.isIpLocked('10.0.0.1')).toBe(true);
  });

  it('fail-open quand la lecture Redis échoue', async () => {
    const { service, redis } = build();
    redis.get.mockRejectedValueOnce(new Error('down'));
    expect(await service.isIpLocked('10.0.0.1')).toBe(false);
  });

  it('INCR+EXPIRE atomique via un seul eval Lua (regression audit-p2 lockout)', async () => {
    const { service, redis } = build();
    await service.recordIpFailure('10.0.0.1');
    expect(redis.eval).toHaveBeenCalledTimes(1);
    const [script, numKeys, key, ttl] = redis.eval.mock.calls[0];
    expect(typeof script).toBe('string');
    expect(script).toMatch(/INCR/);
    expect(script).toMatch(/EXPIRE/);
    expect(numKeys).toBe(1);
    expect(key).toBe('login:ip:10.0.0.1');
    expect(ttl).toBe('900');
  });

  it('reset supprime la clé IP', async () => {
    const { service, redis } = build();
    await service.resetIp('10.0.0.1');
    expect(redis.del).toHaveBeenCalledWith('login:ip:10.0.0.1');
  });

  it('recordIpFailure avale les erreurs Redis', async () => {
    const { service, redis } = build();
    redis.eval.mockRejectedValueOnce(new Error('down'));
    await expect(service.recordIpFailure('10.0.0.1')).resolves.toBeUndefined();
  });
});

describe('LoginThrottleService — verrou par compte MFA', () => {
  it('normalise l’e-mail dans la clé MFA (distincte de la clé IP)', async () => {
    const { service, redis } = build();
    redis.get.mockResolvedValueOnce(null);
    await service.isMfaLocked('  A@B.com ');
    expect(redis.get).toHaveBeenCalledWith('login:mfa:a@b.com');
  });

  it('record/reset MFA agissent sur la clé login:mfa', async () => {
    const { service, redis } = build();
    await service.recordMfaFailure('a@b.com');
    expect(redis.eval.mock.calls[0][2]).toBe('login:mfa:a@b.com');
    await service.resetMfa('A@b.com');
    expect(redis.del).toHaveBeenCalledWith('login:mfa:a@b.com');
  });
});
