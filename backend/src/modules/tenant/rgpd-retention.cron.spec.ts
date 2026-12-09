import { ConfigService } from '@nestjs/config';
import { mkdir, mkdtemp, open, readdir, rm, utimes, writeFile } from 'node:fs/promises';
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
    process.env.RGPD_EXPORT_RETENTION_DAYS = '30';
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    if (prevDir === undefined) delete process.env.TENANT_EXPORT_DIR;
    else process.env.TENANT_EXPORT_DIR = prevDir;
    if (prevDays === undefined) delete process.env.RGPD_EXPORT_RETENTION_DAYS;
    else process.env.RGPD_EXPORT_RETENTION_DAYS = prevDays;
  });

  const makeCron = (): RgpdRetentionCron =>
    new RgpdRetentionCron(new ConfigService({ TENANT_EXPORT_DIR: dir }) as never);

  const write = async (name: string, ageDays: number, content = '{}'): Promise<void> => {
    const filePath = resolve(dir, name);
    await writeFile(filePath, content, 'utf8');
    const when = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000);
    await utimes(filePath, when, when);
  };

  /** Écrit un export chiffré + son sidecar .sha256 au même âge. */
  const writeExport = async (stem: string, ageDays: number): Promise<void> => {
    await write(`${stem}.json.enc`, ageDays, 'ciphertext');
    await write(`${stem}.json.enc.sha256`, ageDays, 'deadbeef');
  };

  it('supprime les exports expirés (avec sidecar) et garde les récents', async () => {
    await writeExport('tenant-old-2026-01-01', 120);
    await writeExport('tenant-recent-2026-11-01', 10);
    await write('notes.txt', 200);

    await makeCron().purgeExpiredExports();

    const remaining = await readdir(dir);
    expect(remaining).toContain('tenant-recent-2026-11-01.json.enc');
    expect(remaining).toContain('tenant-recent-2026-11-01.json.enc.sha256');
    expect(remaining).toContain('notes.txt');
    expect(remaining).not.toContain('tenant-old-2026-01-01.json.enc');
    expect(remaining).not.toContain('tenant-old-2026-01-01.json.enc.sha256');
  });

  it('ne throw pas si le dossier est absent', async () => {
    await rm(dir, { recursive: true, force: true });
    await expect(makeCron().purgeExpiredExports()).resolves.toBeUndefined();
  });

  it('respecte une rétention configurée plus courte', async () => {
    process.env.RGPD_EXPORT_RETENTION_DAYS = '7';
    await writeExport('tenant-a-2026-11-20', 10);
    await writeExport('tenant-b-2026-12-01', 2);

    await makeCron().purgeExpiredExports();

    const remaining = (await readdir(dir)).sort();
    expect(remaining).toEqual(['tenant-b-2026-12-01.json.enc', 'tenant-b-2026-12-01.json.enc.sha256']);
  });

  it('ignore un sous-dossier nommé comme un export', async () => {
    await mkdir(resolve(dir, 'tenant-dir.json.enc'));
    await writeExport('tenant-old', 200);

    await makeCron().purgeExpiredExports();

    const remaining = await readdir(dir);
    expect(remaining).toContain('tenant-dir.json.enc');
    expect(remaining).not.toContain('tenant-old.json.enc');
  });

  it('supprime un export expiré même sans sidecar', async () => {
    await write('tenant-nolo-2026-01-01.json.enc', 120, 'ciphertext');

    await makeCron().purgeExpiredExports();

    const remaining = await readdir(dir);
    expect(remaining).not.toContain('tenant-nolo-2026-01-01.json.enc');
  });

  it("une erreur sur un fichier n'interrompt pas la purge des autres", async () => {
    await writeExport('tenant-a-2026-01-01', 120);
    await writeExport('tenant-b-2026-01-02', 120);

    // Un handle ouvert verrouille le fichier sous Windows : son unlink échoue,
    // ce qui doit laisser la purge continuer sur les autres exports.
    const handle = await open(resolve(dir, 'tenant-a-2026-01-01.json.enc'), 'r');
    try {
      await makeCron().purgeExpiredExports();
    } finally {
      await handle.close();
    }

    const remaining = await readdir(dir);
    expect(remaining).not.toContain('tenant-b-2026-01-02.json.enc');
    expect(remaining).not.toContain('tenant-b-2026-01-02.json.enc.sha256');
  });
});
