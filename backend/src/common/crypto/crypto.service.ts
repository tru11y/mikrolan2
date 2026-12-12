import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';
import type { AppConfig } from '../../config/configuration';

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

/**
 * AES-256-GCM for router credentials at rest. Stored format:
 * base64(iv).base64(authTag).base64(ciphertext)
 */
@Injectable()
export class CryptoService {
  private readonly key: Buffer;

  constructor(config: ConfigService<AppConfig, true>) {
    const hexKey: string = config.get('ROUTER_CRED_KEY', { infer: true });
    // Validé au boot : 64 caractères hex = clé AES-256 de 32 octets exacte.
    // `Buffer.from(x, 'hex')` tronque silencieusement les caractères non-hex,
    // donc une clé mal formée doit échouer ici, pas au premier chiffrement.
    if (!/^[0-9a-fA-F]{64}$/.test(hexKey)) {
      throw new Error(
        'ROUTER_CRED_KEY doit être 64 caractères hexadécimaux (clé AES-256 de 32 octets)',
      );
    }
    this.key = Buffer.from(hexKey, 'hex');
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(IV_LEN);
    const cipher = createCipheriv(ALGO, this.key, iv, { authTagLength: TAG_LEN });
    const ct = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64')}.${tag.toString('base64')}.${ct.toString('base64')}`;
  }

  decrypt(payload: string): string {
    const parts = payload.split('.');
    // Exactement 3 segments ; iv et tag non vides. Le ciphertext (3e segment)
    // PEUT être vide : GCM authentifie un clair vide, et `encrypt('')` produit
    // un segment vide légitime — ne pas le confondre avec un segment absent.
    if (parts.length !== 3) {
      throw new Error('Invalid ciphertext format');
    }
    const [ivB64, tagB64, ctB64] = parts;
    if (!ivB64 || !tagB64) {
      throw new Error('Invalid ciphertext format');
    }
    const decipher = createDecipheriv(
      ALGO,
      this.key,
      Buffer.from(ivB64, 'base64'),
      { authTagLength: TAG_LEN },
    );
    const tag = Buffer.from(tagB64, 'base64');
    if (tag.length !== TAG_LEN) throw new Error('Invalid auth tag length');
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(Buffer.from(ctB64, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }
}
