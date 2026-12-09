import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CryptoService } from '../../common/crypto/crypto.service';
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
    supportTicket: { findMany },
    ticketMessage: { findMany },
    notification: { findMany },
    releaseDownload: { findMany },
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
    const service = new RgpdExportService(
      prisma,
      crypto,
      new ConfigService({ TENANT_EXPORT_DIR: dir }) as never,
    );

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

describe('RgpdExportService round-trip (chiffrement + checksum + relecture)', () => {
  // Clé 64 hex (32 octets) de test, jamais utilisée en prod.
  const KEY = '0'.repeat(64);
  const realCrypto = new CryptoService(
    new ConfigService({ ROUTER_CRED_KEY: KEY }) as never,
  );

  const seededPrisma = {
    tenant: { findUnique: jest.fn().mockResolvedValue({ id: 't42', name: 'Acme' }) },
    user: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'u1', email: 'a@b.co', name: 'Alice' }]),
    },
    subscription: { findUnique: jest.fn().mockResolvedValue(null) },
    invoice: { findMany: jest.fn().mockResolvedValue([]) },
    paymentProof: { findMany: jest.fn().mockResolvedValue([]) },
    router: { findMany: jest.fn().mockResolvedValue([]) },
    remotePeer: { findMany: jest.fn().mockResolvedValue([]) },
    voucherBatch: { count: jest.fn().mockResolvedValue(0) },
    voucher: { count: jest.fn().mockResolvedValue(0) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    supportTicket: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'tk1', subject: 'Panne hotspot', userId: 'u1' }]),
    },
    ticketMessage: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'm1', ticketId: 'tk1', body: 'Bonjour, aidez-moi' }]),
    },
    notification: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'n1', title: 'Facture payée', body: 'Merci' }]),
    },
    releaseDownload: {
      findMany: jest.fn().mockResolvedValue([{ id: 'd1', releaseId: 'r1', userId: 'u1' }]),
    },
  } as unknown as PrismaService;

  let dir: string;
  const prevEnv = process.env.TENANT_EXPORT_DIR;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rgpd-roundtrip-'));
    process.env.TENANT_EXPORT_DIR = dir;
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.TENANT_EXPORT_DIR;
    else process.env.TENANT_EXPORT_DIR = prevEnv;
  });

  it('exporte, vérifie le checksum, déchiffre et retrouve les nouvelles entités sans secret', async () => {
    const service = new RgpdExportService(
      seededPrisma,
      realCrypto,
      new ConfigService({ TENANT_EXPORT_DIR: dir }) as never,
    );

    const filePath = await service.exportTenant('t42');

    const ciphertext = await readFile(filePath, 'utf8');

    // sidecar .sha256 présent et valide
    const sidecar = await readFile(`${filePath}.sha256`, 'utf8');
    const expectedDigest = sidecar.trim().split(/\s+/)[0];
    const actualDigest = createHash('sha256').update(ciphertext, 'utf8').digest('hex');
    expect(actualDigest).toBe(expectedDigest);

    // déchiffrement
    const plaintext = realCrypto.decrypt(ciphertext);
    const snapshot = JSON.parse(plaintext);

    // nouvelles entités présentes
    expect(snapshot.tenantId).toBe('t42');
    expect(snapshot.supportTickets).toHaveLength(1);
    expect(snapshot.supportTickets[0].subject).toBe('Panne hotspot');
    expect(snapshot.ticketMessages[0].body).toBe('Bonjour, aidez-moi');
    expect(snapshot.notifications[0].title).toBe('Facture payée');
    expect(snapshot.releaseDownloads[0].releaseId).toBe('r1');

    // aucun secret / credential
    expect(plaintext).not.toMatch(/passwordHash|totpSecret|refreshToken|credEncrypted/i);
  });
});
