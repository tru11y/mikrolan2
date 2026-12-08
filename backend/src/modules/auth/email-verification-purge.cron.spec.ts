import { EmailVerificationPurgeCron } from './email-verification-purge.cron';
import { PrismaService } from '../../prisma/prisma.service';

describe('EmailVerificationPurgeCron', () => {
  let deleteMany: jest.Mock;
  let cron: EmailVerificationPurgeCron;

  beforeEach(() => {
    deleteMany = jest.fn().mockResolvedValue({ count: 3 });
    const prisma = {
      emailVerificationCode: { deleteMany },
    } as unknown as PrismaService;
    cron = new EmailVerificationPurgeCron(prisma);
    delete process.env.EMAIL_VERIFICATION_CODE_RETENTION_HOURS;
  });

  it('supprime les codes expirés ou consommés avec la grâce par défaut (24h)', async () => {
    const before = Date.now() - 24 * 60 * 60 * 1000;
    await cron.purgeStaleCodes();
    const after = Date.now() - 24 * 60 * 60 * 1000;

    expect(deleteMany).toHaveBeenCalledTimes(1);
    const arg = deleteMany.mock.calls[0][0] as {
      where: { OR: [{ expiresAt: { lt: Date } }, { used: boolean; createdAt: { lt: Date } }] };
    };
    const [expiredClause, usedClause] = arg.where.OR;

    expect(usedClause.used).toBe(true);
    const cutoff = expiredClause.expiresAt.lt.getTime();
    expect(cutoff).toBeGreaterThanOrEqual(before);
    expect(cutoff).toBeLessThanOrEqual(after);
    expect(usedClause.createdAt.lt.getTime()).toBe(cutoff);
  });

  it('respecte EMAIL_VERIFICATION_CODE_RETENTION_HOURS', async () => {
    process.env.EMAIL_VERIFICATION_CODE_RETENTION_HOURS = '1';
    const before = Date.now() - 60 * 60 * 1000;
    await cron.purgeStaleCodes();
    const after = Date.now() - 60 * 60 * 1000;

    const arg = deleteMany.mock.calls[0][0] as {
      where: { OR: [{ expiresAt: { lt: Date } }] };
    };
    const cutoff = arg.where.OR[0].expiresAt.lt.getTime();
    expect(cutoff).toBeGreaterThanOrEqual(before);
    expect(cutoff).toBeLessThanOrEqual(after);
  });

  it('ne lève pas si deleteMany échoue', async () => {
    deleteMany.mockRejectedValueOnce(new Error('db down'));
    await expect(cron.purgeStaleCodes()).resolves.toBeUndefined();
  });
});
