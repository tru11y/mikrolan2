import { ConfigService } from '@nestjs/config';
import { mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppConfig } from '../../config/configuration';
import { MailService } from '../mail/mail.service';
import { RgpdExportWritableCron } from './rgpd-export-writable.cron';

describe('RgpdExportWritableCron', () => {
  let dir: string;
  let sendAlert: jest.Mock;
  const prevDir = process.env.TENANT_EXPORT_DIR;

  const build = () =>
    new RgpdExportWritableCron(
      { sendAlert } as unknown as MailService,
      { get: () => 'ops@example.com' } as unknown as ConfigService<AppConfig, true>,
    );

  // Un fichier à la place du répertoire : non inscriptible sur tous les systèmes.
  const block = async (): Promise<string> => {
    const path = join(dir, 'blocked');
    await writeFile(path, '');
    process.env.TENANT_EXPORT_DIR = path;
    return path;
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rgpd-writable-'));
    process.env.TENANT_EXPORT_DIR = dir;
    sendAlert = jest.fn().mockResolvedValue({ status: 'SENT' });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    if (prevDir === undefined) delete process.env.TENANT_EXPORT_DIR;
    else process.env.TENANT_EXPORT_DIR = prevDir;
  });

  it('répertoire vide mais inscriptible : aucune alerte, aucun fichier laissé', async () => {
    expect(await build().check(Date.now())).toEqual({ alerted: false });
    expect(await readdir(dir)).toEqual([]);
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('crée le répertoire absent sans alerter', async () => {
    process.env.TENANT_EXPORT_DIR = join(dir, 'a', 'b');
    expect(await build().check(Date.now())).toEqual({ alerted: false });
  });

  it('écriture impossible : alerte une seule fois dans la fenêtre de 6 h', async () => {
    await block();
    const cron = build();
    const t0 = Date.now();

    expect(await cron.check(t0)).toEqual({ alerted: true });
    expect(await cron.check(t0 + 60 * 60 * 1000)).toEqual({ alerted: false });
    expect(await cron.check(t0 + 7 * 60 * 60 * 1000)).toEqual({ alerted: true });
    expect(sendAlert).toHaveBeenCalledTimes(2);
    expect(sendAlert).toHaveBeenCalledWith(
      'ops@example.com',
      "Répertoire d'exports RGPD non inscriptible",
      expect.any(String),
    );
  });

  it('le rétablissement réarme le verrou', async () => {
    const blocked = await block();
    const cron = build();
    const t0 = Date.now();
    await cron.check(t0);

    await unlink(blocked);
    await cron.check(t0 + 1000);
    await rm(blocked, { recursive: true });
    await writeFile(blocked, '');

    expect(await cron.check(t0 + 2000)).toEqual({ alerted: true });
  });
});
