// Couche unique de libellés localisés (FR) pour les enums exposés dans l'UI.
// Ne jamais afficher un enum brut : passer par ces helpers.

function label(map: Record<string, string>, value: string | null | undefined): string {
  if (value == null || value === '') return '—';
  return map[value] ?? value;
}

const MODE: Record<string, string> = {
  LOCAL: 'Local',
  REMOTE: 'Accès distant',
};

const PAYMENT_STATUS: Record<string, string> = {
  PENDING: 'En attente',
  PAID: 'Payée',
  FAILED: 'Échouée',
  REFUNDED: 'Remboursée',
};

const SUBSCRIPTION_STATUS: Record<string, string> = {
  ACTIVE: 'Actif',
  SUSPENDED: 'Suspendu',
  PAST_DUE: 'Impayé',
  CANCELED: 'Annulé',
};

const HEALTH: Record<string, string> = {
  ONLINE: 'En ligne',
  OFFLINE: 'Hors ligne',
  DEGRADED: 'Dégradé',
  UNKNOWN: 'Inconnu',
};

const STALENESS: Record<string, string> = {
  OK: 'À jour',
  STALE_24H: 'Pas de contact depuis 24 h',
  NEVER_CONNECTED: 'Jamais connecté',
};

const ROLE: Record<string, string> = {
  SUPER_ADMIN: 'Super administrateur',
  ADMIN: 'Administrateur',
  MEMBER: 'Membre',
  TICKET_VERIFIER: 'Vérificateur',
};

const PLAN: Record<string, string> = {
  FREE: 'Gratuit',
  PRO: 'Pro',
};

const BILLING_PERIOD: Record<string, string> = {
  MONTHLY: 'Mensuel',
  ANNUAL: 'Annuel',
};

const WG_PEER_STATUS: Record<string, string> = {
  PENDING: 'En attente',
  ACTIVE: 'Actif',
  REVOKED: 'Révoqué',
  ERROR: 'Erreur',
};

const TENANT_STATUS: Record<string, string> = {
  ACTIVE: 'Actif',
  SUSPENDED: 'Suspendu',
  DELETED: 'Supprimé',
};

const TICKET_STATUS: Record<string, string> = {
  OPEN: 'Ouvert',
  PENDING: 'En attente',
  IN_PROGRESS: 'En cours',
  ANSWERED: 'Répondu',
  CLOSED: 'Clôturé',
  RESOLVED: 'Résolu',
};

const VERIFIER_STATUS: Record<string, string> = {
  ACTIVE: 'Actif',
  SUSPENDED: 'Suspendu',
};

const PAYMENT_METHOD: Record<string, string> = {
  WAVE: 'Wave',
  ORANGE_MONEY: 'Orange Money',
};

const INVOICE_STATUS: Record<string, string> = {
  DRAFT: 'Brouillon',
  SENT: 'Envoyée',
  PAID: 'Payée',
  OVERDUE: 'En retard',
  FAILED: 'Échouée',
  REFUNDED: 'Remboursée',
};

const DATA_QUALITY: Record<string, string> = {
  EXACT: 'Exact',
  ESTIMATED: 'Estimé',
  MIXED: 'Mixte',
  INCOMPLETE: 'Incomplet',
  NO_DATA: 'Aucune donnée',
};

export const modeLabel = (v: string | null | undefined) => label(MODE, v);
export const paymentStatusLabel = (v: string | null | undefined) => label(PAYMENT_STATUS, v);
export const subscriptionStatusLabel = (v: string | null | undefined) => label(SUBSCRIPTION_STATUS, v);
export const healthLabel = (v: string | null | undefined) => label(HEALTH, v);
export const stalenessLabel = (v: string | null | undefined) => label(STALENESS, v);
export const roleLabel = (v: string | null | undefined) => label(ROLE, v);
export const planLabel = (v: string | null | undefined) => label(PLAN, v);
export const billingPeriodLabel = (v: string | null | undefined) => label(BILLING_PERIOD, v);
export const tenantStatusLabel = (v: string | null | undefined) => label(TENANT_STATUS, v);
export const wgPeerStatusLabel = (v: string | null | undefined) => label(WG_PEER_STATUS, v);
export const ticketStatusLabel = (v: string | null | undefined) => label(TICKET_STATUS, v);
export const verifierStatusLabel = (v: string | null | undefined) => label(VERIFIER_STATUS, v);
export const paymentMethodLabel = (v: string | null | undefined) => label(PAYMENT_METHOD, v);
export const invoiceStatusLabel = (v: string | null | undefined) => label(INVOICE_STATUS, v);
export const dataQualityLabel = (v: string | null | undefined) => label(DATA_QUALITY, v);
