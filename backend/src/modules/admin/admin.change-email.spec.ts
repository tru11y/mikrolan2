import { UserRole, UserStatus } from '@prisma/client';
import { makeEventLogStub } from '../../common/testing/event-log.stub';
import { AdminService } from './admin.service';
import { ErrorCode } from '../../common/error-codes';

const mockPrisma: Record<string, any> = {
  user: { findUnique: jest.fn(), update: jest.fn() },
  refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  emailChangeCode: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  auditLog: { create: jest.fn() },
  $transaction: jest.fn((fn: any) => fn(mockPrisma)),
};

const mockMail = {
  sendEmailChangeNotice: jest.fn().mockResolvedValue({ status: 'SENT' }),
};

const eventLog = makeEventLogStub();
const actor = { userId: 'admin-1', tenantId: 'platform' };

function buildService() {
  return new AdminService(
    mockPrisma as any,
    { sendPushToTenant: jest.fn() } as any,
    {} as any,
    { get: jest.fn(), set: jest.fn(), del: jest.fn() } as any,
    {} as any,
    {} as any,
    {} as any,
    eventLog as any,
    mockMail as any,
  );
}

const target = {
  id: 'u1',
  tenantId: 't1',
  email: 'old@mikrolan.net',
  role: UserRole.OWNER,
  status: UserStatus.ACTIVE,
};

beforeEach(() => jest.clearAllMocks());

describe('AdminService.adminChangeUserEmail', () => {
  it('refuse de modifier un SUPER_ADMIN', async () => {
    mockPrisma.user.findUnique.mockResolvedValueOnce({ ...target, role: UserRole.SUPER_ADMIN });
    await expect(
      buildService().adminChangeUserEmail('u1', actor, { newEmail: 'new@mikrolan.net', reason: 'r' }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ADMIN_SELF_MODIFY });
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it('refuse son propre compte', async () => {
    mockPrisma.user.findUnique.mockResolvedValueOnce({ ...target, id: 'admin-1' });
    await expect(
      buildService().adminChangeUserEmail('admin-1', actor, { newEmail: 'new@mikrolan.net', reason: 'r' }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ADMIN_SELF_MODIFY });
  });

  it('refuse une adresse déjà utilisée', async () => {
    mockPrisma.user.findUnique
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce({ id: 'other' });
    await expect(
      buildService().adminChangeUserEmail('u1', actor, { newEmail: 'taken@mikrolan.net', reason: 'r' }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.AUTH_EMAIL_TAKEN });
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it('permute en NON vérifié, révoque les sessions et trace l\'audit', async () => {
    mockPrisma.user.findUnique
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(null);
    mockPrisma.user.update.mockResolvedValueOnce({ id: 'u1', email: 'new@mikrolan.net' });

    const res = await buildService().adminChangeUserEmail('u1', actor, {
      newEmail: 'New@mikrolan.net',
      reason: 'client bloqué, boîte morte',
    });

    expect(res).toEqual({ id: 'u1', email: 'new@mikrolan.net', emailVerified: false });
    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u1' },
        data: expect.objectContaining({ email: 'new@mikrolan.net', emailVerifiedAt: null }),
      }),
    );
    expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1', revoked: false }, data: { revoked: true } }),
    );
    expect(eventLog.success).toHaveBeenCalledWith(
      'UPDATE', 'User', 'u1',
      expect.objectContaining({ field: 'email', reason: 'client bloqué, boîte morte' }),
      expect.objectContaining({ tenantId: 't1', userId: 'admin-1' }),
    );
    // Seule l'ancienne adresse est alertée (message pour le titulaire dépossédé).
    expect(mockMail.sendEmailChangeNotice).toHaveBeenCalledTimes(1);
    expect(mockMail.sendEmailChangeNotice).toHaveBeenCalledWith('old@mikrolan.net', expect.any(String));
    const auditMeta = (eventLog.success as jest.Mock).mock.calls[0][3];
    expect(auditMeta.oldEmail).not.toContain('old@mikrolan.net');
  });
});
