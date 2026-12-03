import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { RgpdRetentionCron } from './rgpd-retention.cron';

describe('RgpdRetentionCron', () => {
  let dir: string;
  const prevDir = process.env.TENANT_EXPORT_DIR;
  const prevDays = process.env.RGPD_EXPORT_RETENTION_DAYS;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rgpd-retention-'));
    process.env.TENANT_EXPORT_DIR = dir;
    process.env.RGPD_EXPORT_RETENTION_DAYS = '90';
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    if (prevDir === undefined) delete process.env.TENANT_EXPORT_DIR;
    else process.env.TENANT_EXPORT_DIR = prevDir;
    if (prevDays === undefined) delete process.env.RGPD_EXPORT_RETENTION_DAYS;
    else process.env.RGPD_EXPORT_RETENTION_DAYS = prevDays;
  });

  const write = async (name: string, ageDays: number): Promise<void> => {
    const filePath = resolve(dir, name);
    await writeFile(filePath, '{}', 'utf8');
    const when = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000);
    await utimes(filePath, when, when);
  };

  it('supprime les exports expirés et garde les récents', async () => {
    await write('tenant-old-2026-01-01.json', 120);
    await write('tenant-recent-2026-11-01.json', 10);
    await write('notes.txt', 200);

    await new RgpdRetentionCron().purgeExpiredExports();

    const remaining = await readdir(dir);
    expect(remaining).toContain('tenant-recent-2026-11-01.json');
    expect(remaining).toContain('notes.txt');
    expect(remaining).not.toContain('tenant-old-2026-01-01.json');
  });

  it('ne throw pas si le dossier est absent', async () => {
    await rm(dir, { recursive: true, force: true });
    await expect(new RgpdRetentionCron().purgeExpiredExports()).resolves.toBeUndefined();
  });

  it('respecte une rétention configurée plus courte', async () => {
    process.env.RGPD_EXPORT_RETENTION_DAYS = '7';
    await write('tenant-a-2026-11-20.json', 10);
    await write('tenant-b-2026-12-01.json', 2);

    await new RgpdRetentionCron().purgeExpiredExports();

    const remaining = await readdir(dir);
    expect(remaining).toEqual(['tenant-b-2026-12-01.json']);
  });

  it('ignore un sous-dossier nommé comme un export', async () => {
    await mkdir(resolve(dir, 'tenant-dir.json'));
    await write('tenant-old.json', 200);

    await new RgpdRetentionCron().purgeExpiredExports();

    const remaining = await readdir(dir);
    expect(remaining).toContain('tenant-dir.json');
    expect(remaining).not.toContain('tenant-old.json');
  });
});
