import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CryptoService } from '../../common/crypto/crypto.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { RgpdExportService } from './rgpd-export.service';

describe('RgpdExportService.exportTenant', () => {
  const findUnique = jest.fn().mockResolvedValue(null);
  const findMany = jest.fn().mockResolvedValue([]);
  const count = jest.fn().mockResolvedValue(0);

  const prisma = {
    tenant: { findUnique },
    user: { findMany },
    subscription: { findUnique },
    invoice: { findMany },
    paymentProof: { findMany },
    router: { findMany },
    remotePeer: { findMany },
    voucherBatch: { count },
    voucher: { count },
    auditLog: { findMany },
  } as unknown as PrismaService;

  const CIPHERTEXT = 'ENC(opaque-ciphertext)';
  const encrypt = jest.fn((_plaintext: string) => CIPHERTEXT);
  const crypto = { encrypt, decrypt: jest.fn() } as unknown as CryptoService;

  let dir: string;
  const prevEnv = process.env.TENANT_EXPORT_DIR;

  beforeEach(async () => {
    jest.clearAllMocks();
    dir = await mkdtemp(join(tmpdir(), 'rgpd-export-'));
    process.env.TENANT_EXPORT_DIR = dir;
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.TENANT_EXPORT_DIR;
    else process.env.TENANT_EXPORT_DIR = prevEnv;
  });

  it('chiffre l export et écrit un fichier .enc sans clair sur disque', async () => {
    const service = new RgpdExportService(prisma, crypto);

    const filePath = await service.exportTenant('t1');

    expect(filePath.endsWith('.json.enc')).toBe(true);
    expect(filePath).toContain('tenant-t1-');

    expect(encrypt).toHaveBeenCalledTimes(1);
    const jsonArg = encrypt.mock.calls[0][0];
    expect(() => JSON.parse(jsonArg)).not.toThrow();
    expect(JSON.parse(jsonArg)).toMatchObject({ tenantId: 't1' });

    const written = await readFile(filePath, 'utf8');
    expect(written).toBe(CIPHERTEXT);
    expect(written).not.toContain('"tenantId"');
  });
});
