import type Redis from 'ioredis';

/**
 * Liste de révocation des access tokens (JWT sans état, valables
 * JWT_ACCESS_TTL). Un utilisateur supprimé y est inscrit pour la durée de vie
 * maximale d'un access token déjà émis : au-delà, plus aucun jeton signé avant
 * la suppression ne peut exister, la clé expire d'elle-même.
 */
const KEY_PREFIX = 'auth:access-revoked:';

// Le client Redis global met les commandes en file tant qu'il est déconnecté
// (maxRetriesPerRequest: null) : sans borne, une panne Redis figerait toutes
// les requêtes authentifiées.
const REDIS_TIMEOUT_MS = 250;

export function accessRevokedKey(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

function withTimeout<T>(op: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Redis timeout')), REDIS_TIMEOUT_MS);
  });
  return Promise.race([op, timeout]).finally(() => clearTimeout(timer));
}

export async function revokeUserAccess(
  redis: Pick<Redis, 'set'>,
  userId: string,
  ttlSeconds: number,
): Promise<void> {
  await withTimeout(redis.set(accessRevokedKey(userId), '1', 'EX', ttlSeconds));
}

/**
 * Fail-open (false) sur erreur ou délai dépassé : Redis indisponible ne doit
 * pas couper l'API (sa santé est déjà suivie par /health) ; on retombe alors
 * sur l'expiration naturelle du jeton, comme avant cette liste.
 */
export async function isUserAccessRevoked(
  redis: Pick<Redis, 'get'>,
  userId: string,
): Promise<boolean> {
  try {
    const value = await withTimeout(redis.get(accessRevokedKey(userId)));
    return typeof value === 'string' && value.length > 0;
  } catch {
    return false;
  }
}
