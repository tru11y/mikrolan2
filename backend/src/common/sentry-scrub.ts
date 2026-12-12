/**
 * Nettoyage des données envoyées à Sentry : aucun secret (mot de passe, jeton, code de ticket,
 * identifiants RouterOS) ne doit sortir dans un événement ou un fil d'Ariane. Fonctions pures.
 */
const SENSITIVE_KEY = /pass(word)?|pwd|secret|token|authorization|cookie|api[-_]?key|credential|otp|mfa|code|cred/i;
const REDACTED = '[Filtré]';

// Texte libre : masque la valeur qui suit un mot sensible (`token=…`, `password: …`,
// `api_key -> …`), sans toucher au reste du message.
const SECRET_IN_TEXT = new RegExp(
  '((?:pass(?:word)?|pwd|secret|token|authorization|cookie|api[-_]?key|credential|otp|mfa|code|cred)\\s*[:=]\\s*)(\\S+)',
  'gi',
);

export function scrubMessage(message: string): string {
  return message.replace(SECRET_IN_TEXT, (_m, prefix: string) => `${prefix}${REDACTED}`);
}

export function scrubValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SENSITIVE_KEY.test(k) ? REDACTED : scrubValue(v, depth + 1),
      ]),
    );
  }
  return value;
}

export function scrubBreadcrumb<T extends { data?: Record<string, unknown>; message?: string }>(breadcrumb: T): T {
  if (breadcrumb.data) breadcrumb.data = scrubValue(breadcrumb.data) as Record<string, unknown>;
  if (typeof breadcrumb.message === 'string') breadcrumb.message = scrubMessage(breadcrumb.message);
  return breadcrumb;
}

export interface ScrubbableEvent {
  request?: { data?: unknown; headers?: Record<string, unknown>; cookies?: unknown; query_string?: unknown };
  user?: { ip_address?: string | null; email?: string; username?: string };
  extra?: Record<string, unknown>;
  breadcrumbs?: { data?: Record<string, unknown>; message?: string }[];
}

export function scrubEvent<T extends ScrubbableEvent>(event: T): T {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    if (event.request.headers) event.request.headers = scrubValue(event.request.headers) as Record<string, unknown>;
    if (event.request.query_string) event.request.query_string = REDACTED;
  }
  if (event.user) {
    delete event.user.ip_address;
    delete event.user.email;
    delete event.user.username;
  }
  if (event.extra) event.extra = scrubValue(event.extra) as Record<string, unknown>;
  if (event.breadcrumbs) event.breadcrumbs.forEach((b) => scrubBreadcrumb(b));
  return event;
}
