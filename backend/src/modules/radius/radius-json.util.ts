/**
 * Parse JSON STRICT pour les routes internes RADIUS.
 *
 * `JSON.parse` applique « last-key-wins » sur une clé dupliquée, ce qui permet à
 * un attribut RADIUS interpolé APRÈS un champ de confiance (p.ex.
 * `Calling-Station-Id` placé après `NAS-IP-Address` dans le gabarit rlm_rest)
 * d'écraser ce champ par injection d'une clé dupliquée. `resolveNas` fait
 * confiance à `NAS-IP-Address` pour choisir le tenant AVANT tout scoping Prisma :
 * une duplication = bypass d'isolation cross-tenant. On rejette donc toute clé
 * d'objet dupliquée, à n'importe quel niveau, avant la validation Zod.
 *
 * Indépendant de la version de FreeRADIUS (contrairement à un simple
 * réordonnancement du gabarit) et entièrement testable côté backend.
 */
export class DuplicateJsonKeyError extends Error {
  constructor(public readonly key: string) {
    super(`Duplicate JSON key: ${key}`);
    this.name = 'DuplicateJsonKeyError';
  }
}

export class RadiusJsonParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RadiusJsonParseError';
  }
}

/**
 * Parse `raw` en rejetant toute clé d'objet dupliquée (DuplicateJsonKeyError) et
 * tout JSON invalide (RadiusJsonParseError). Recursive-descent minimal, sans
 * dépendance, conforme à la grammaire JSON.
 */
export function parseStrictJson(raw: string): unknown {
  let i = 0;

  const fail = (msg: string): never => {
    throw new RadiusJsonParseError(`${msg} at position ${i}`);
  };

  const skipWs = () => {
    while (i < raw.length) {
      const c = raw[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i++;
      else break;
    }
  };

  const parseString = (): string => {
    if (raw[i] !== '"') fail('expected string');
    i++; // opening quote
    let s = '';
    while (i < raw.length) {
      const c = raw[i++];
      if (c === '"') return s;
      if (c === '\\') {
        const e = raw[i++];
        if (e === '"') s += '"';
        else if (e === '\\') s += '\\';
        else if (e === '/') s += '/';
        else if (e === 'b') s += '\b';
        else if (e === 'f') s += '\f';
        else if (e === 'n') s += '\n';
        else if (e === 'r') s += '\r';
        else if (e === 't') s += '\t';
        else if (e === 'u') {
          const hex = raw.slice(i, i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('invalid unicode escape');
          s += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        } else fail('invalid escape');
      } else {
        s += c;
      }
    }
    return fail('unterminated string');
  };

  const parseValue = (): unknown => {
    skipWs();
    const c = raw[i];
    if (c === '"') return parseString();
    if (c === '{') return parseObject();
    if (c === '[') return parseArray();
    if (c === '-' || (c >= '0' && c <= '9')) return parseNumber();
    if (raw.startsWith('true', i)) {
      i += 4;
      return true;
    }
    if (raw.startsWith('false', i)) {
      i += 5;
      return false;
    }
    if (raw.startsWith('null', i)) {
      i += 4;
      return null;
    }
    return fail('unexpected token');
  };

  const parseNumber = (): number => {
    const start = i;
    if (raw[i] === '-') i++;
    while (i < raw.length && raw[i] >= '0' && raw[i] <= '9') i++;
    if (raw[i] === '.') {
      i++;
      while (i < raw.length && raw[i] >= '0' && raw[i] <= '9') i++;
    }
    if (raw[i] === 'e' || raw[i] === 'E') {
      i++;
      if (raw[i] === '+' || raw[i] === '-') i++;
      while (i < raw.length && raw[i] >= '0' && raw[i] <= '9') i++;
    }
    const n = Number(raw.slice(start, i));
    if (Number.isNaN(n)) fail('invalid number');
    return n;
  };

  const parseArray = (): unknown[] => {
    i++; // [
    const arr: unknown[] = [];
    skipWs();
    if (raw[i] === ']') {
      i++;
      return arr;
    }
    for (;;) {
      arr.push(parseValue());
      skipWs();
      const c = raw[i++];
      if (c === ']') return arr;
      if (c !== ',') fail('expected , or ] in array');
    }
  };

  const parseObject = (): Record<string, unknown> => {
    i++; // {
    const obj: Record<string, unknown> = {};
    const seen = new Set<string>();
    skipWs();
    if (raw[i] === '}') {
      i++;
      return obj;
    }
    for (;;) {
      skipWs();
      const key = parseString();
      if (seen.has(key)) throw new DuplicateJsonKeyError(key);
      seen.add(key);
      skipWs();
      if (raw[i++] !== ':') fail('expected : after key');
      obj[key] = parseValue();
      skipWs();
      const c = raw[i++];
      if (c === '}') return obj;
      if (c !== ',') fail('expected , or } in object');
    }
  };

  skipWs();
  const value = parseValue();
  skipWs();
  if (i !== raw.length) fail('trailing characters');
  return value;
}

/** Taille max d'un corps RADIUS interne. */
export const RADIUS_MAX_BYTES = 16 * 1024;

/** Routes internes RADIUS protégées par le parse strict. */
export const RADIUS_STRICT_URLS = new Set([
  '/api/internal/radius/authorize',
  '/api/internal/radius/accounting',
]);

/**
 * Enregistre un hook Fastify `preParsing` qui, sur les routes internes RADIUS,
 * parse le corps en JSON STRICT (rejet des clés dupliquées). Partagé entre le
 * bootstrap de production (main.ts) et l'app de test e2e pour que la garde ne
 * puisse pas régresser silencieusement. `makeStream` isole la dépendance à
 * node:stream (Readable.from) pour rester testable.
 */
export function registerRadiusStrictParsing(
  fastify: {
    addHook(
      name: 'preParsing',
      fn: (
        req: { url?: string },
        reply: unknown,
        payload: NodeJS.ReadableStream,
        done: (err: Error | null, stream?: NodeJS.ReadableStream) => void,
      ) => void,
    ): unknown;
  },
  makeStream: (raw: string) => NodeJS.ReadableStream,
): void {
  fastify.addHook('preParsing', (req, _reply, payload, done) => {
    if (!RADIUS_STRICT_URLS.has((req.url ?? '').split('?')[0])) {
      done(null, payload);
      return;
    }
    const chunks: Buffer[] = [];
    let received = 0;
    payload.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > RADIUS_MAX_BYTES) {
        (payload as unknown as { destroy(e: Error): void }).destroy(
          new Error('RADIUS body too large'),
        );
        return;
      }
      chunks.push(chunk);
    });
    payload.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      // IMPORTANT : on ne renvoie PAS les octets bruts. Fastify re-parse le flux
      // rendu ici avec le content-type parser natif (JSON.parse, last-key-wins),
      // qui ÉCRASERAIT req.body posé en preParsing → la garde deviendrait un
      // no-op. On renvoie donc le corps STRICT re-sérialisé : le parser natif
      // reconstruit exactement l'objet vetté (sans clé dupliquée). Une injection
      // de clé dupliquée (ou un JSON invalide) devient un corps que Zod rejette.
      let vetted: unknown;
      try {
        vetted = raw.length ? parseStrictJson(raw) : {};
      } catch (err) {
        vetted =
          err instanceof DuplicateJsonKeyError
            ? { __rejected: 'duplicate-key' }
            : {};
      }
      done(null, makeStream(JSON.stringify(vetted)));
    });
    payload.on('error', (err: Error) => done(err));
  });
}
