export const EXPIRY_CUT_MODES = ['off', 'dry', 'on'] as const;
export type ExpiryCutMode = (typeof EXPIRY_CUT_MODES)[number];

/**
 * Interrupteur de la coupure automatique des tickets échus (`VOUCHER_EXPIRY_CUT_MODE`).
 * Absente : `on`. Inconnue : `dry` (on journalise, on ne supprime rien).
 */
export function expiryCutMode(): ExpiryCutMode {
  const value = process.env.VOUCHER_EXPIRY_CUT_MODE;
  if (value === undefined) return 'on';
  return EXPIRY_CUT_MODES.find((mode) => mode === value) ?? 'dry';
}
