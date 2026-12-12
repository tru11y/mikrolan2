import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { CryptoService } from '../../common/crypto/crypto.service';

/**
 * CLI de relecture d'un export RGPD chiffré.
 *
 * Usage : npm run rgpd:decrypt -- <fichier.json.enc>
 *
 * - vérifie le sidecar <fichier>.sha256 s'il existe (échec si empreinte != ciphertext)
 * - déchiffre via CryptoService (clé ROUTER_CRED_KEY, 64 hex)
 * - écrit le JSON déchiffré sur stdout
 *
 * Tout échec (fichier manquant, clé absente, checksum invalide) => exit != 0 + stderr.
 */
async function main(): Promise<void> {
  const filePath = process.argv[2];
  if (!filePath) {
    throw new Error('Usage: rgpd:decrypt <fichier.json.enc>');
  }

  const key = process.env.ROUTER_CRED_KEY;
  if (!key) {
    throw new Error('ROUTER_CRED_KEY absente de l environnement');
  }

  let ciphertext: string;
  try {
    ciphertext = await readFile(filePath, 'utf8');
  } catch {
    throw new Error(`Fichier introuvable ou illisible: ${filePath}`);
  }

  const checksumPath = `${filePath}.sha256`;
  let expected: string | null = null;
  try {
    expected = (await readFile(checksumPath, 'utf8')).trim().split(/\s+/)[0] ?? null;
  } catch {
    process.stderr.write(`Avertissement: aucun sidecar ${basename(checksumPath)}, intégrité non vérifiée\n`);
  }

  if (expected) {
    const actual = createHash('sha256').update(ciphertext, 'utf8').digest('hex');
    if (actual !== expected) {
      throw new Error(`Checksum invalide: attendu ${expected}, obtenu ${actual}`);
    }
  }

  const config = new ConfigService({ ROUTER_CRED_KEY: key });
  const crypto = new CryptoService(config as never);

  const plaintext = crypto.decrypt(ciphertext);
  process.stdout.write(plaintext);
  if (!plaintext.endsWith('\n')) process.stdout.write('\n');
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Erreur: ${message}\n`);
  process.exit(1);
});
