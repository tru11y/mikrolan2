// Mapping entre le status/action retournés par POST /ticket-verification/verify
// et le rendu visuel. Testé en isolation : évite tout .text ou any dans l'UI.
import type {
  TicketVerificationAction,
  TicketVerificationResponse,
  TicketVerificationStatus,
} from './api';

export type ToneKey = 'success' | 'warning' | 'danger' | 'muted' | 'primary';

export interface VerdictView {
  /** Clé i18n (namespace `verifier.result.*`), jamais un texte serveur. */
  title: string;
  /** Clé i18n (namespace `verifier.result.*`) ou null. */
  subtitle: string | null;
  tone: ToneKey;
  /** Clé i18n (namespace `verifier.action.*`). */
  actionLabel: string;
}

/** Codes d'action stables → clés i18n affichables (jamais utilisés
 * comme logique métier, c'est le code `recommendedAction` qui pilote). */
export function actionLabel(a: TicketVerificationAction): string {
  switch (a) {
    case 'ALLOW_CUSTOMER':
      return 'verifier.action.ALLOW_CUSTOMER';
    case 'DO_NOT_REPLACE':
      return 'verifier.action.DO_NOT_REPLACE';
    case 'SELL_NEW_TICKET':
      return 'verifier.action.SELL_NEW_TICKET';
    case 'RETRY_LATER':
      return 'verifier.action.RETRY_LATER';
    case 'CHECK_ENTERED_CODE':
      return 'verifier.action.CHECK_ENTERED_CODE';
  }
}

/** Mapping status → rendu (clé titre, tonalité, clé sous-message).
 * Les textes serveurs sont volontairement ignorés (jamais utilisés comme
 * source de vérité) ; on renvoie des clés i18n locales. */
export function verdictView(res: TicketVerificationResponse): VerdictView {
  const action = actionLabel(res.recommendedAction);
  switch (res.status) {
    case 'VALID':
      return {
        title: 'verifier.result.VALID',
        subtitle: null,
        tone: 'success',
        actionLabel: action,
      };
    case 'ALREADY_USED':
      return {
        title: 'verifier.result.ALREADY_USED',
        subtitle: null,
        tone: 'warning',
        actionLabel: action,
      };
    case 'EXPIRED':
      return {
        title: 'verifier.result.EXPIRED',
        subtitle: null,
        tone: 'danger',
        actionLabel: action,
      };
    case 'NOT_FOUND':
      return {
        title: 'verifier.result.NOT_FOUND',
        subtitle: 'verifier.result.NOT_FOUND_SUB',
        tone: 'muted',
        actionLabel: action,
      };
    case 'TEMPORARILY_UNAVAILABLE':
      return {
        title: 'verifier.result.TEMPORARILY_UNAVAILABLE',
        subtitle: 'verifier.result.TEMPORARILY_UNAVAILABLE_SUB',
        tone: 'primary',
        actionLabel: action,
      };
  }
}

/** Erreurs HTTP → tonalité et message utilisateur locaux.
 * Jamais la "raison" interne du guard, jamais le détail du 403. */
export interface HttpErrorView {
  /** Clé i18n (namespace `verifier.httpError.*`). */
  title: string;
  /** Clé i18n (namespace `verifier.httpError.*`). */
  subtitle: string;
  tone: ToneKey;
  // Si true, l'écran principal doit basculer en mode "bloqué" (ne plus
  // permettre la saisie).
  blocking: boolean;
}

export function httpErrorView(status: number | undefined): HttpErrorView {
  if (status === 400) {
    return {
      title: 'verifier.httpError.invalidTitle',
      subtitle: 'verifier.httpError.invalidSub',
      tone: 'warning',
      blocking: false,
    };
  }
  if (status === 429) {
    return {
      title: 'verifier.httpError.rateTitle',
      subtitle: 'verifier.httpError.rateSub',
      tone: 'warning',
      blocking: false,
    };
  }
  if (status === 403) {
    return {
      title: 'verifier.httpError.forbiddenTitle',
      subtitle: 'verifier.httpError.forbiddenSub',
      tone: 'danger',
      blocking: true,
    };
  }
  // 401 handled upstream by the auth refresh interceptor; if it reaches here
  // it means refresh failed → the auth provider pushes to login.
  return {
    title: 'verifier.httpError.defaultTitle',
    subtitle: 'verifier.httpError.defaultSub',
    tone: 'primary',
    blocking: false,
  };
}

/** Validation locale alignée sur le DTO backend (trim-first + min 1 + max 64).
 * Ne modifie pas la casse (le backend fait un match insensible). */
export function normalizeTicketCode(raw: string): string {
  return raw.trim();
}

export function isValidLength(code: string): boolean {
  const t = normalizeTicketCode(code);
  return t.length > 0 && t.length <= 64;
}

/** Codes stables ou fallback pour UI exhaustive sans utiliser `any`. */
export const KNOWN_STATUSES: readonly TicketVerificationStatus[] = [
  'VALID',
  'ALREADY_USED',
  'EXPIRED',
  'NOT_FOUND',
  'TEMPORARILY_UNAVAILABLE',
] as const;
