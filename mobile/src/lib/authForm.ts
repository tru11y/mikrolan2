/**
 * Logique pure de l'écran Connexion : ce qui manque encore pour envoyer le
 * formulaire, et la recherche dans la liste de pays. Aucun rendu ici, pour que
 * les règles de validité restent testables sans monter l'écran.
 */

export type AuthMode = 'login' | 'signup';

export type AuthFormValues = {
  email: string;
  password: string;
  tenantName: string;
  acceptedLegal: boolean;
};

/** Longueur minimale imposée au mot de passe à l'inscription (le serveur la revérifie). */
export const SIGNUP_PASSWORD_MIN = 10;

/** Champ encore incomplet, nommé dans l'ordre où l'écran le demande. */
export type AuthBlocker = 'orgName' | 'email' | 'password' | 'legal';

export function authFormBlockers(mode: AuthMode, v: AuthFormValues): AuthBlocker[] {
  const blockers: AuthBlocker[] = [];
  if (mode === 'signup' && v.tenantName.trim().length < 2) blockers.push('orgName');
  if (v.email.trim().length <= 3) blockers.push('email');
  if (v.password.length < (mode === 'signup' ? SIGNUP_PASSWORD_MIN : 1)) blockers.push('password');
  if (mode === 'signup' && !v.acceptedLegal) blockers.push('legal');
  return blockers;
}

export function canSubmitAuth(mode: AuthMode, v: AuthFormValues): boolean {
  return authFormBlockers(mode, v).length === 0;
}

export type CountryOption = { code: string; name: string };

/** Minuscules sans accents, pour que « cote » trouve « Côte d'Ivoire ». */
function fold(s: string): string {
  const lowered = s.toLowerCase();
  // Hermes n'expose pas toujours String.prototype.normalize selon la variante Intl.
  if (typeof lowered.normalize !== 'function') return lowered;
  return lowered.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

export function filterCountries<T extends CountryOption>(countries: readonly T[], query: string): readonly T[] {
  const q = fold(query.trim());
  if (q === '') return countries;
  return countries.filter((c) => fold(c.name).includes(q) || fold(c.code).includes(q));
}
