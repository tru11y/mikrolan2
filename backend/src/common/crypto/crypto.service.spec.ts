import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import type { AppConfig } from '../../config/configuration';
import { CryptoService } from './crypto.service';

function makeService(keyHex: string): CryptoService {
  const config = {
    get: (_key: 'ROUTER_CRED_KEY'): string => keyHex,
  } as unknown as ConfigService<AppConfig, true>;
  return new CryptoService(config);
}

const KEY_A = randomBytes(32).toString('hex');
const KEY_B = randomBytes(32).toString('hex');

describe('CryptoService (AES-256-GCM router credentials)', () => {
  let service: CryptoService;

  beforeEach(() => {
    service = makeService(KEY_A);
  });

  describe('round-trip', () => {
    it.each<[string, string]>([
      ['ASCII', 'admin:Str0ngP@ss'],
      ['UTF-8 multibyte', 'clé-réseau-é à ñ 密码 🔐'],
      ['long payload', 'x'.repeat(10_000)],
      ['payload containing dots', 'a.b.c.d.e'],
    ])('decrypt(encrypt(x)) === x for %s', (_label, input) => {
      expect(service.decrypt(service.encrypt(input))).toBe(input);
    });
  });

  describe('empty-string round-trip', () => {
    it('decrypts the ciphertext produced for an empty string back to ""', () => {
      // Un ciphertext GCM pour un clair vide est légitime (seul l'auth tag
      // protège) : le round-trip doit réussir, pas être rejeté comme malformé.
      expect(service.decrypt(service.encrypt(''))).toBe('');
    });
  });

  describe('nonce/IV uniqueness', () => {
    it('produces a different ciphertext for the same plaintext each call', () => {
      const a = service.encrypt('same-input');
      const b = service.encrypt('same-input');
      expect(a).not.toBe(b);

      const ivA = a.split('.')[0];
      const ivB = b.split('.')[0];
      expect(ivA).not.toBe(ivB);

      // both still decrypt back to the same plaintext
      expect(service.decrypt(a)).toBe('same-input');
      expect(service.decrypt(b)).toBe('same-input');
    });

    it('generates distinct IVs across many encryptions', () => {
      const ivs = new Set<string>();
      for (let i = 0; i < 200; i++) {
        ivs.add(service.encrypt('x').split('.')[0]);
      }
      expect(ivs.size).toBe(200);
    });
  });

  describe('integrity (GCM auth tag)', () => {
    it('throws when a ciphertext byte is altered', () => {
      const [iv, tag, ct] = service.encrypt('admin:secret').split('.');
      const ctBuf = Buffer.from(ct, 'base64');
      ctBuf[0] ^= 0x01;
      const tampered = `${iv}.${tag}.${ctBuf.toString('base64')}`;
      expect(() => service.decrypt(tampered)).toThrow();
    });

    it('throws when the auth tag is altered', () => {
      const [iv, tag, ct] = service.encrypt('admin:secret').split('.');
      const tagBuf = Buffer.from(tag, 'base64');
      tagBuf[0] ^= 0x01;
      const tampered = `${iv}.${tagBuf.toString('base64')}.${ct}`;
      expect(() => service.decrypt(tampered)).toThrow();
    });

    it('throws when the IV is altered', () => {
      const [iv, tag, ct] = service.encrypt('admin:secret').split('.');
      const ivBuf = Buffer.from(iv, 'base64');
      ivBuf[0] ^= 0x01;
      const tampered = `${ivBuf.toString('base64')}.${tag}.${ct}`;
      expect(() => service.decrypt(tampered)).toThrow();
    });
  });

  describe('wrong key', () => {
    it('throws rather than returning silent plaintext', () => {
      const payload = service.encrypt('admin:secret');
      const other = makeService(KEY_B);
      expect(() => other.decrypt(payload)).toThrow();
    });
  });

  describe('malformed payload', () => {
    it.each(['', 'onlyonepart', 'two.parts', '..'])(
      'throws on invalid format %p',
      (bad) => {
        expect(() => service.decrypt(bad)).toThrow();
      },
    );

    it('throws when the auth tag has an invalid length', () => {
      const [iv, , ct] = service.encrypt('admin:secret').split('.');
      const shortTag = Buffer.alloc(8).toString('base64');
      expect(() => service.decrypt(`${iv}.${shortTag}.${ct}`)).toThrow(
        /auth tag length/i,
      );
    });
  });

  describe('key validation at construction', () => {
    it('throws at construction when the key is too short (16 bytes)', () => {
      const shortKey = randomBytes(16).toString('hex');
      expect(() => makeService(shortKey)).toThrow(/64 caractères hexadécimaux/);
    });

    it('throws at construction when the key is too long (48 bytes)', () => {
      const longKey = randomBytes(48).toString('hex');
      expect(() => makeService(longKey)).toThrow(/64 caractères hexadécimaux/);
    });

    it('throws at construction on non-hex characters (no silent truncation)', () => {
      const badKey = 'z'.repeat(64);
      expect(() => makeService(badKey)).toThrow(/64 caractères hexadécimaux/);
    });
  });
});
