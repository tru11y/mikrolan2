import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';

/**
 * Deux garde-fous de connexion distincts, adossés à Redis. Historiquement un
 * seul compteur par e-mail servait aux deux usages, ce qui permettait à un
 * tiers NON authentifié de verrouiller n'importe quel compte (DoS) en envoyant
 * des mots de passe erronés — et de bloquer AUSSI les connexions Google/Apple,
 * car le même verrou e-mail était lu sur le chemin OAuth.
 *
 * Désormais :
 *  - **Verrou par IP** (`login:ip:<ip>`) : armé par tout échec AVANT preuve
 *    d'identité (compte inexistant, mauvais mot de passe), vérifié avant le
 *    lookup et argon2. Bride le brute-force/credential-stuffing d'une IP et
 *    supprime le vecteur d'épuisement CPU. Un tiers ne peut bloquer que SA
 *    propre IP, jamais le compte de la victime.
 *  - **Verrou par compte MFA** (`login:mfa:<email>`) : armé UNIQUEMENT après un
 *    mot de passe VALIDE suivi d'un code TOTP faux. Borne le brute-force du code
 *    6 chiffres (10^6). Inarmable sans connaître le mot de passe → pas de DoS.
 *
 * INCR + EXPIRE sont atomiques (script Lua) : plus de clé sans TTL si un EXPIRE
 * échoue entre les deux (qui transformait le verrou 15 min en verrou permanent).
 * Fail-open sur erreur Redis : l'authentification ne tombe jamais parce que le
 * store de throttle est indisponible.
 */
@Injectable()
export class LoginThrottleService {
  private readonly logger = new Logger(LoginThrottleService.name);

  private static readonly MAX_FAILURES = 10;
  private static readonly WINDOW_SECONDS = 15 * 60;

  // INCR puis EXPIRE (seulement au 1er incrément) en une seule opération atomique.
  private static readonly INCR_TTL_LUA =
    "local c = redis.call('INCR', KEYS[1]) " +
    "if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end " +
    'return c';

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  private ipKey(ip: string): string {
    return `login:ip:${ip.trim().toLowerCase()}`;
  }

  private mfaKey(email: string): string {
    return `login:mfa:${email.trim().toLowerCase()}`;
  }

  private async locked(key: string): Promise<boolean> {
    try {
      const count = await this.redis.get(key);
      return count !== null && Number(count) >= LoginThrottleService.MAX_FAILURES;
    } catch (err) {
      this.logger.warn(`login throttle read failed, allowing: ${String(err)}`);
      return false;
    }
  }

  private async record(key: string): Promise<void> {
    try {
      await this.redis.eval(
        LoginThrottleService.INCR_TTL_LUA,
        1,
        key,
        String(LoginThrottleService.WINDOW_SECONDS),
      );
    } catch (err) {
      this.logger.warn(`login throttle increment failed: ${String(err)}`);
    }
  }

  private async clear(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch (err) {
      this.logger.warn(`login throttle reset failed: ${String(err)}`);
    }
  }

  // ── Verrou par IP (chemin mot de passe, avant preuve d'identité) ──
  isIpLocked(ip: string): Promise<boolean> {
    return this.locked(this.ipKey(ip));
  }
  recordIpFailure(ip: string): Promise<void> {
    return this.record(this.ipKey(ip));
  }
  resetIp(ip: string): Promise<void> {
    return this.clear(this.ipKey(ip));
  }

  // ── Verrou par compte MFA (après mot de passe valide, code TOTP faux) ──
  isMfaLocked(email: string): Promise<boolean> {
    return this.locked(this.mfaKey(email));
  }
  recordMfaFailure(email: string): Promise<void> {
    return this.record(this.mfaKey(email));
  }
  resetMfa(email: string): Promise<void> {
    return this.clear(this.mfaKey(email));
  }
}
