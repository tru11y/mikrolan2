/**
 * Écran d'argent : la lecture d'un statut de paiement et le formatage du montant
 * sont isolés ici pour qu'aucun refactor de rendu ne puisse leur faire changer
 * de sens. Les libellés restent des clés i18n, résolues par l'écran.
 */
import { formatNumber } from './format.ts';

export type PaymentIntentStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED' | 'EXPIRED';

export type PaymentOutcome = {
  titleKey: string;
  detailKey: string;
  tone: 'success' | 'danger';
  icon: 'checkmark-circle' | 'close-circle';
};

/** Verdict final d'un paiement, ou `null` tant qu'il est en attente. */
export function paymentOutcome(status: PaymentIntentStatus): PaymentOutcome | null {
  switch (status) {
    case 'PENDING':
      return null;
    case 'SUCCESS':
      return {
        titleKey: 'saspay.success',
        detailKey: 'saspay.successDetail',
        tone: 'success',
        icon: 'checkmark-circle',
      };
    case 'CANCELLED':
      return {
        titleKey: 'saspay.cancelled',
        detailKey: 'saspay.failedDetail',
        tone: 'danger',
        icon: 'close-circle',
      };
    case 'EXPIRED':
      return {
        titleKey: 'saspay.expired',
        detailKey: 'saspay.failedDetail',
        tone: 'danger',
        icon: 'close-circle',
      };
    case 'FAILED':
      return {
        titleKey: 'saspay.failed',
        detailKey: 'saspay.failedDetail',
        tone: 'danger',
        icon: 'close-circle',
      };
  }
}

/** Clé i18n de la périodicité facturée. */
export function billingPeriodKey(period: 'MONTHLY' | 'ANNUAL'): string {
  return period === 'ANNUAL' ? 'saspay.periodAnnual' : 'saspay.periodMonthly';
}

/**
 * Montant facturé, séparateurs selon la langue active. La devise vient du
 * serveur dès qu'une intention a été lue ; avant cela, le flux SasPay (pilote
 * Côte d'Ivoire) facture en FCFA.
 */
export const DEFAULT_CURRENCY = 'FCFA';

/**
 * Le serveur facture en `XOF`, mais personne ne dit « XOF » en Afrique de
 * l'Ouest : sur un écran de paiement on affiche le nom usuel, FCFA.
 */
export function currencyLabel(currency: string | null): string {
  if (!currency) return DEFAULT_CURRENCY;
  return currency.toUpperCase() === 'XOF' ? DEFAULT_CURRENCY : currency;
}

export function formatPaymentAmount(
  amount: number | null,
  currency: string | null,
  lang: string | undefined,
): string | null {
  if (amount == null) return null;
  return `${formatNumber(amount, lang)} ${currencyLabel(currency)}`;
}
