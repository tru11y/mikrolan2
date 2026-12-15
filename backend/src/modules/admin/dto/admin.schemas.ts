import { z } from 'zod';
import {
  AuditAction,
  BillingPeriod,
  EventOutcome,
  PaymentProvider,
  PaymentStatus,
  RouterHealth,
  SubscriptionPlan,
  SubscriptionStatus,
  TenantStatus,
  TicketStatus,
  UserStatus,
} from '@prisma/client';

/**
 * Pagination par curseur : l'id du dernier élément reçu. Un `offset` dérive dès
 * qu'une ligne est insérée pendant la consultation, et coûte de plus en plus
 * cher à mesure que la table grandit.
 */
const cursor = z.string().uuid().optional();
const limit = z.coerce.number().int().min(1).max(100).default(25);

// Recherche à partir de 3 caractères seulement : en dessous, `?q=a` revient à
// énumérer les adresses e-mail de la plateforme.
const search = z.string().trim().min(3).max(120).optional();

export const listTenantsQuerySchema = z.object({
  status: z.nativeEnum(TenantStatus).optional(),
  q: search,
  cursor,
  limit,
});
export type ListTenantsQueryDto = z.infer<typeof listTenantsQuerySchema>;

export const listUsersQuerySchema = z.object({
  tenantId: z.string().uuid().optional(),
  status: z.nativeEnum(UserStatus).optional(),
  q: search,
  cursor,
  limit,
});
export type ListUsersQueryDto = z.infer<typeof listUsersQuerySchema>;

export const listInvoicesQuerySchema = z.object({
  // Absent = tous les statuts (le back-office « Tous les statuts » n'envoie rien).
  status: z.nativeEnum(PaymentStatus).optional(),
  cursor,
  limit,
});
export type ListInvoicesQueryDto = z.infer<typeof listInvoicesQuerySchema>;

export const listAuditQuerySchema = z.object({
  tenantId: z.string().uuid().optional(),
  action: z.nativeEnum(AuditAction).optional(),
  entityType: z.string().max(50).optional(),
  category: z
    .enum(['TICKETS', 'VAULT', 'ROUTERS', 'DIAGNOSTICS', 'PAYMENTS', 'SUPPORT', 'ACCOUNT'])
    .optional(),
  outcome: z.nativeEnum(EventOutcome).optional(),
  errorCode: z.string().max(50).optional(),
  cursor,
  limit,
});
export type ListAuditQueryDto = z.infer<typeof listAuditQuerySchema>;

// Seuls deux états sont pilotables : `DELETED` relève de la suppression de
// compte par son propriétaire, pas d'une décision d'administration.
export const setTenantStatusSchema = z.object({
  status: z.enum([TenantStatus.ACTIVE, TenantStatus.SUSPENDED]),
  reason: z.string().trim().max(280).optional(),
});
export type SetTenantStatusDto = z.infer<typeof setTenantStatusSchema>;

export const setUserStatusSchema = z.object({
  status: z.enum([UserStatus.ACTIVE, UserStatus.SUSPENDED]),
  reason: z.string().trim().max(280).optional(),
});
export type SetUserStatusDto = z.infer<typeof setUserStatusSchema>;

// Changement d'e-mail forcé par le support : dernier recours quand le client est
// totalement bloqué (ancienne boîte morte + mot de passe oublié). Tracé en audit.
export const adminChangeEmailSchema = z.object({
  newEmail: z.string().email().max(160),
  reason: z.string().trim().min(1).max(500),
});
export type AdminChangeEmailDto = z.infer<typeof adminChangeEmailSchema>;

export const listTenantRoutersQuerySchema = z.object({ cursor, limit });
export type ListTenantRoutersQueryDto = z.infer<typeof listTenantRoutersQuerySchema>;

export const validateInvoiceSchema = z.object({
  periodDays: z.coerce.number().int().min(1).max(3650).optional(),
  tierId: z.string().uuid().optional(),
  months: z.coerce.number().int().min(1).max(120).optional(),
  provider: z.nativeEnum(PaymentProvider).optional(),
  providerRef: z.string().trim().max(120).optional(),
});
export type ValidateInvoiceDto = z.infer<typeof validateInvoiceSchema>;

export const patchSubscriptionSchema = z.object({
  tierId: z.string().uuid().optional(),
  plan: z.nativeEnum(SubscriptionPlan).optional(),
  status: z.nativeEnum(SubscriptionStatus).optional(),
  billingPeriod: z.nativeEnum(BillingPeriod).nullable().optional(),
  currentPeriodEnd: z.coerce.date().optional(),
  routerLimitOverride: z.number().int().min(1).max(10_000).nullable().optional(),
  userLimitOverride: z.number().int().min(1).max(10_000).nullable().optional(),
});
export type PatchSubscriptionDto = z.infer<typeof patchSubscriptionSchema>;

export const rejectInvoiceSchema = z.object({
  reason: z.string().trim().min(1).max(280),
});
export type RejectInvoiceDto = z.infer<typeof rejectInvoiceSchema>;

export const updateConfigSchema = z.record(
  z.string().min(1).max(60),
  z.string().max(500),
);
export type UpdateConfigDto = z.infer<typeof updateConfigSchema>;

export const listTicketsQuerySchema = z.object({
  status: z.nativeEnum(TicketStatus).optional(),
  tenantId: z.string().uuid().optional(),
  cursor,
  limit,
});
export type ListTicketsQueryDto = z.infer<typeof listTicketsQuerySchema>;

export const setTicketStatusSchema = z.object({
  status: z.nativeEnum(TicketStatus),
});
export type SetTicketStatusDto = z.infer<typeof setTicketStatusSchema>;

export const adminTicketMessageSchema = z.object({
  body: z.string().trim().min(1).max(2000),
});
export type AdminTicketMessageDto = z.infer<typeof adminTicketMessageSchema>;

export const listFleetQuerySchema = z.object({
  health: z.nativeEnum(RouterHealth).optional(),
  q: search,
  cursor,
  limit,
});
export type ListFleetQueryDto = z.infer<typeof listFleetQuerySchema>;

export const rebootConfirmSchema = z.object({
  confirmToken: z.string().uuid(),
});
export type RebootConfirmDto = z.infer<typeof rebootConfirmSchema>;

// Historique de revenu : fenêtre bornée à 60 mois pour éviter une requête/boucle non bornée.
export const revenueHistoryQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(60).default(12),
});
export type RevenueHistoryQueryDto = z.infer<typeof revenueHistoryQuerySchema>;

// ── WireGuard (vue d'exploitation) ──────────────────────

export const listWgPeersQuerySchema = z.object({
  state: z
    .enum(['HEALTHY', 'STALE', 'NEVER', 'UNKNOWN', 'PENDING', 'REVOKED', 'ERROR'])
    .optional(),
  // Inactivité mesurée sur la durée (persistée), distincte de `state` qui vient du `wg` live : voir wg-stale.logic.
  staleness: z.enum(['STALE_24H', 'NEVER_CONNECTED']).optional(),
  q: search,
  tenantId: z.string().uuid().optional(),
  // Pas de curseur : l'état vient de `wg` en direct et le nombre de peers est borné par le sous-réseau.
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type ListWgPeersQueryDto = z.infer<typeof listWgPeersQuerySchema>;

export const revokeWgPeerSchema = z.object({
  reason: z.string().trim().min(3).max(200),
  // Alias ou identité du routeur, ressaisi par l'admin : remplace un jeton de confirmation.
  confirmName: z.string().trim().min(1).max(120),
});
export type RevokeWgPeerDto = z.infer<typeof revokeWgPeerSchema>;
