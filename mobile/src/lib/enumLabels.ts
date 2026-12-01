import type { TFunction } from 'i18next';

/**
 * Couche unique de libellés localisés pour les enums exposés dans l'UI.
 * Les libellés vivent dans le namespace i18n `enums.*` (fr/en). Un enum
 * inconnu retombe sur sa valeur brute plutôt que d'afficher une clé vide.
 */
function label(t: TFunction, group: string, value: string | null | undefined): string {
  if (value == null || value === '') return '—';
  return t(`enums.${group}.${value}`, { defaultValue: value });
}

export const modeLabel = (t: TFunction, v: string | null | undefined) => label(t, 'mode', v);
export const paymentStatusLabel = (t: TFunction, v: string | null | undefined) =>
  label(t, 'paymentStatus', v);
export const subscriptionStatusLabel = (t: TFunction, v: string | null | undefined) =>
  label(t, 'subscriptionStatus', v);
export const healthLabel = (t: TFunction, v: string | null | undefined) => label(t, 'health', v);
export const voucherStatusLabel = (t: TFunction, v: string | null | undefined) =>
  label(t, 'voucherStatus', v);
export const stalenessLabel = (t: TFunction, v: string | null | undefined) =>
  label(t, 'staleness', v);
export const roleLabel = (t: TFunction, v: string | null | undefined) => label(t, 'role', v);
export const planLabel = (t: TFunction, v: string | null | undefined) => label(t, 'plan', v);
export const billingPeriodLabel = (t: TFunction, v: string | null | undefined) =>
  label(t, 'billingPeriod', v);
export const accountStatusLabel = (t: TFunction, v: string | null | undefined) =>
  label(t, 'accountStatus', v);
