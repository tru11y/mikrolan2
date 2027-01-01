import { ConfigService } from '@nestjs/config';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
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
    expect(await build().check()).toEqual({ alerted: false });
    expect(await readdir(dir)).toEqual([]);
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('répertoire absent : alerte sans le recréer', async () => {
    process.env.TENANT_EXPORT_DIR = join(dir, 'absent');

    expect(await build().check()).toEqual({ alerted: true });
    expect(await readdir(dir)).toEqual([]);
  });

  it('écriture impossible : alerte', async () => {
    await block();

    expect(await build().check()).toEqual({ alerted: true });
    expect(sendAlert).toHaveBeenCalledWith(
      'ops@example.com',
      "Répertoire d'exports RGPD non inscriptible",
      expect.any(String),
    );
  });

  it('vérifie dès le démarrage, sans le bloquer', async () => {
    await block();
    const sent = new Promise<void>((done) => {
      sendAlert.mockImplementation(async () => done());
    });

    expect(build().onApplicationBootstrap()).toBeUndefined();
    await sent;
  });
});
