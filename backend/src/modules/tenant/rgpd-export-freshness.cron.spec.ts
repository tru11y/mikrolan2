import { ConfigService } from '@nestjs/config';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { RgpdExportFreshnessCron } from './rgpd-export-freshness.cron';

describe('RgpdExportFreshnessCron', () => {
  let dir: string;
  const prevDir = process.env.TENANT_EXPORT_DIR;

  let count: jest.Mock<Promise<number>, []>;
  let sendAlert: jest.Mock;
  let maxAgeDays: number;
  let alertEmail: string;

  const build = (): RgpdExportFreshnessCron => {
    const prisma = { tenant: { count } } as unknown as PrismaService;
    const mail = { sendAlert } as unknown as MailService;
    const config = {
      get: (key: keyof AppConfig) =>
        key === 'RGPD_EXPORT_MAX_AGE_DAYS' ? maxAgeDays : alertEmail,
    } as unknown as ConfigService<AppConfig, true>;
    return new RgpdExportFreshnessCron(prisma, mail, config);
  };

  const writeExport = async (stem: string, ageDays: number): Promise<void> => {
    const filePath = resolve(dir, `${stem}.json.enc`);
    await writeFile(filePath, 'ciphertext', 'utf8');
    const when = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000);
    await utimes(filePath, when, when);
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rgpd-freshness-'));
    process.env.TENANT_EXPORT_DIR = dir;
    count = jest.fn<Promise<number>, []>().mockResolvedValue(1);
    sendAlert = jest.fn().mockResolvedValue({ status: 'SENT' });
    maxAgeDays = 7;
    alertEmail = 'ops@example.com';
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    if (prevDir === undefined) delete process.env.TENANT_EXPORT_DIR;
    else process.env.TENANT_EXPORT_DIR = prevDir;
  });

  it('exports récents + tenants actifs → aucune alerte', async () => {
    await writeExport('tenant-a-2026-12-08', 2);

    const res = await build().check(Date.now());

    expect(res.alerted).toBe(false);
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('exports trop vieux + tenants actifs → alerte', async () => {
    await writeExport('tenant-a-2026-10-01', 40);

    const res = await build().check(Date.now());

    expect(res.alerted).toBe(true);
    expect(sendAlert).toHaveBeenCalledWith(
      'ops@example.com',
      'Exports RGPD périmés',
      expect.stringContaining('40j'),
    );
  });

  it('dossier vide + tenants actifs → alerte', async () => {
    const res = await build().check(Date.now());

    expect(res.alerted).toBe(true);
    expect(sendAlert).toHaveBeenCalledWith(
      'ops@example.com',
      'Exports RGPD périmés',
      expect.stringContaining('aucun export présent'),
    );
  });

  it('0 tenant actif → jamais d\'alerte même sans export', async () => {
    count.mockResolvedValue(0);

    const res = await build().check(Date.now());

    expect(res.activeTenants).toBe(0);
    expect(res.alerted).toBe(false);
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('ne compte que les tenants ACTIVE non supprimés', async () => {
    await writeExport('tenant-a-2026-10-01', 40);

    await build().check(Date.now());

    expect(count).toHaveBeenCalledWith({
      where: { status: 'ACTIVE', deletedAt: null },
    });
  });

  it('respecte le verrou de ré-alerte (une seule alerte dans la fenêtre)', async () => {
    await writeExport('tenant-a-2026-10-01', 40);
    const svc = build();
    const t0 = Date.now();

    const first = await svc.check(t0);
    const second = await svc.check(t0 + 60 * 60 * 1000); // +1 h < 6 h

    expect(first.alerted).toBe(true);
    expect(second.alerted).toBe(false);
    expect(sendAlert).toHaveBeenCalledTimes(1);
  });

  it('ré-alerte une fois la fenêtre écoulée', async () => {
    await writeExport('tenant-a-2026-10-01', 40);
    const svc = build();
    const t0 = Date.now();

    await svc.check(t0);
    const again = await svc.check(t0 + 7 * 60 * 60 * 1000); // +7 h > 6 h

    expect(again.alerted).toBe(true);
    expect(sendAlert).toHaveBeenCalledTimes(2);
  });

  it('retour à la fraîcheur réarme le verrou', async () => {
    await writeExport('tenant-stale-2026-10-01', 40);
    const svc = build();
    const t0 = Date.now();
    await svc.check(t0);

    // Un export frais arrive : plus périmé → verrou réarmé.
    await writeExport('tenant-fresh-2026-12-08', 1);
    const healthy = await svc.check(t0 + 60 * 60 * 1000);
    expect(healthy.alerted).toBe(false);
  });
});
