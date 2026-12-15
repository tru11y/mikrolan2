import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { z } from 'zod';
import { AlwaysAllowed } from '../../common/decorators/always-allowed.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { TenantContext } from '../../common/context/tenant-context';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { TiersService } from '../subscriptions/tiers.service';
import { RemoteRouterService } from '../remote-access/remote-router.service';
import {
  createTierSchema,
  updateTierSchema,
  type CreateTierDto,
  type UpdateTierDto,
} from '../subscriptions/dto/tier.schemas';
import { AdminBypassInterceptor } from '../../common/interceptors/admin-bypass.interceptor';
import { AdminService } from './admin.service';
import { AdminWireGuardService } from './admin-wireguard.service';
import { AdminRouterDiagnosticsService } from './router-diagnostics.service';
import {
  adminTicketMessageSchema,
  listAuditQuerySchema,
  listFleetQuerySchema,
  listInvoicesQuerySchema,
  listTenantsQuerySchema,
  listWgPeersQuerySchema,
  listTenantRoutersQuerySchema,
  listTicketsQuerySchema,
  listUsersQuerySchema,
  rejectInvoiceSchema,
  revokeWgPeerSchema,
  setTenantStatusSchema,
  setTicketStatusSchema,
  setUserStatusSchema,
  adminChangeEmailSchema,
  type AdminChangeEmailDto,
  updateConfigSchema,
  validateInvoiceSchema,
  type AdminTicketMessageDto,
  type ListAuditQueryDto,
  type ListFleetQueryDto,
  type ListInvoicesQueryDto,
  type ListTenantsQueryDto,
  type ListTenantRoutersQueryDto,
  type ListTicketsQueryDto,
  type ListUsersQueryDto,
  type ListWgPeersQueryDto,
  type RejectInvoiceDto,
  type RevokeWgPeerDto,
  type SetTenantStatusDto,
  type SetTicketStatusDto,
  type SetUserStatusDto,
  type PatchSubscriptionDto,
  type UpdateConfigDto,
  type ValidateInvoiceDto,
  patchSubscriptionSchema,
  rebootConfirmSchema,
  type RebootConfirmDto,
  revenueHistoryQuerySchema,
  type RevenueHistoryQueryDto,
} from './dto/admin.schemas';

/** Grace period : fenêtre de 1 à 90 jours avant purge définitive. */
const schedulePurgeSchema = z.object({ days: z.number().int().min(1).max(90) });
type SchedulePurgeDto = z.infer<typeof schedulePurgeSchema>;

/**
 * Back-office plateforme.
 *
 * `@Roles(SUPER_ADMIN)` est posé sur la classe : toute route ajoutée ici est
 * fermée par défaut, on ne peut pas oublier de la protéger. `@AlwaysAllowed`
 * neutralise le paywall — le tenant technique de la plateforme n'a pas
 * d'abonnement à jour et n'a pas à en avoir un.
 */
@Controller('admin')
@Roles(UserRole.SUPER_ADMIN)
@AlwaysAllowed()
@UseInterceptors(AdminBypassInterceptor)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly tiers: TiersService,
    private readonly remoteRouter: RemoteRouterService,
    private readonly adminWg: AdminWireGuardService,
    private readonly routerDiag: AdminRouterDiagnosticsService,
  ) {}

  // ── Comptes clients ────────────────────────────────────

  @Get('tenants')
  listTenants(
    @Query(new ZodValidationPipe(listTenantsQuerySchema)) query: ListTenantsQueryDto,
  ) {
    return this.admin.listTenants(query);
  }

  @Get('tenants/:id')
  getTenant(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.getTenant(id);
  }

  @Patch('tenants/:id/status')
  @HttpCode(200)
  setTenantStatus(
    @CurrentUser() actor: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(setTenantStatusSchema)) dto: SetTenantStatusDto,
  ) {
    return this.admin.setTenantStatus(id, actor, dto);
  }

  /** Aperçu (dry-run) de la purge : lignes qui seraient supprimées par table, avant confirmation. */
  @Get('tenants/:id/purge-preview')
  previewPurgeTenant(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.previewPurgeTenant(id);
  }

  /** Suppression définitive (hard delete) d'un compte client et de toutes ses données. */
  @Delete('tenants/:id')
  @HttpCode(200)
  purgeTenant(
    @CurrentUser() actor: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.admin.purgeTenant(id, actor);
  }

  /** Programme une suppression définitive réversible (grace period). */
  @Post('tenants/:id/schedule-purge')
  @HttpCode(200)
  scheduleTenantPurge(
    @CurrentUser() actor: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(schedulePurgeSchema)) dto: SchedulePurgeDto,
  ) {
    return this.admin.scheduleTenantPurge(id, actor, dto.days);
  }

  /** Annule une suppression planifiée (réintégration du compte). */
  @Delete('tenants/:id/schedule-purge')
  @HttpCode(200)
  cancelScheduledPurge(
    @CurrentUser() actor: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.admin.cancelScheduledPurge(id, actor);
  }

  @Patch('tenants/:id/subscription')
  @HttpCode(200)
  patchSubscription(
    @CurrentUser() actor: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(patchSubscriptionSchema)) dto: PatchSubscriptionDto,
  ) {
    return this.admin.patchSubscription(id, actor, dto);
  }

  // ── Utilisateurs ───────────────────────────────────────

  @Get('users')
  listUsers(
    @Query(new ZodValidationPipe(listUsersQuerySchema)) query: ListUsersQueryDto,
  ) {
    return this.admin.listUsers(query);
  }

  @Patch('users/:id/status')
  @HttpCode(200)
  setUserStatus(
    @CurrentUser() actor: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(setUserStatusSchema)) dto: SetUserStatusDto,
  ) {
    return this.admin.setUserStatus(id, actor, dto);
  }

  /** Changement d'e-mail forcé (support) — dernier recours, client bloqué. */
  @Post('users/:id/change-email')
  @HttpCode(200)
  adminChangeUserEmail(
    @CurrentUser() actor: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(adminChangeEmailSchema)) dto: AdminChangeEmailDto,
  ) {
    return this.admin.adminChangeUserEmail(id, actor, dto);
  }

  // ── Demandes d'activation ──────────────────────────────

  @Get('invoices')
  listInvoices(
    @Query(new ZodValidationPipe(listInvoicesQuerySchema)) query: ListInvoicesQueryDto,
  ) {
    return this.admin.listInvoices(query);
  }

  // ── Chiffres ───────────────────────────────────────────

  @Get('metrics')
  metrics() {
    return this.admin.metrics();
  }

  // ── Journal d'audit ────────────────────────────────────

  @Get('audit')
  listAudit(
    @Query(new ZodValidationPipe(listAuditQuerySchema)) query: ListAuditQueryDto,
  ) {
    return this.admin.listAudit(query);
  }

  // ── Grille tarifaire ───────────────────────────────────

  @Get('tiers')
  listTiers() {
    return this.tiers.listAll();
  }

  @Post('tiers')
  @HttpCode(201)
  createTier(@Body(new ZodValidationPipe(createTierSchema)) dto: CreateTierDto) {
    return this.tiers.create(dto);
  }

  @Patch('tiers/:id')
  @HttpCode(200)
  updateTier(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateTierSchema)) dto: UpdateTierDto,
  ) {
    return this.tiers.update(id, dto);
  }

  /** Archivage : des factures émises pointent dessus, on ne les orpheline pas. */
  @Delete('tiers/:id')
  @HttpCode(200)
  archiveTier(@Param('id', ParseUUIDPipe) id: string) {
    return this.tiers.archive(id);
  }

  // ── Routeurs d'un tenant ──────────────────────────────

  @Get('tenants/:id/routers')
  listTenantRouters(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(listTenantRoutersQuerySchema)) query: ListTenantRoutersQueryDto,
  ) {
    return this.admin.listTenantRouters(id, query);
  }

  /** Suppression définitive d'un routeur d'un compte client par le SUPER_ADMIN. */
  @Delete('tenants/:tenantId/routers/:routerId')
  @HttpCode(200)
  removeTenantRouter(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('routerId', ParseUUIDPipe) routerId: string,
  ) {
    return this.admin.removeRouter(tenantId, routerId);
  }

  // ── Validation / rejet de facture ─────────────────────

  @Get('invoices/:id/proofs')
  getInvoiceProofs(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.getInvoiceProofs(id);
  }

  @Post('invoices/:id/validate')
  @HttpCode(200)
  validateInvoice(
    @CurrentUser() actor: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(validateInvoiceSchema)) dto: ValidateInvoiceDto,
  ) {
    return this.admin.validateInvoice(id, actor, dto);
  }

  @Post('invoices/:id/reject')
  @HttpCode(200)
  rejectInvoice(
    @CurrentUser() actor: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(rejectInvoiceSchema)) dto: RejectInvoiceDto,
  ) {
    return this.admin.rejectInvoice(id, actor, dto);
  }

  // ── Tickets SAV ───────────────────────────────────────

  @Get('tickets')
  listTickets(
    @Query(new ZodValidationPipe(listTicketsQuerySchema)) query: ListTicketsQueryDto,
  ) {
    return this.admin.listTickets(query);
  }

  @Get('tickets/:id')
  getTicket(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.getTicket(id);
  }

  @Post('tickets/:id/messages')
  @HttpCode(201)
  replyToTicket(
    @CurrentUser() actor: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(adminTicketMessageSchema)) dto: AdminTicketMessageDto,
  ) {
    return this.admin.replyToTicket(id, actor.userId, dto.body);
  }

  @Patch('tickets/:id/status')
  @HttpCode(200)
  setTicketStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(setTicketStatusSchema)) dto: SetTicketStatusDto,
  ) {
    return this.admin.setTicketStatus(id, dto);
  }

  // ── Sécurité ──────────────────────────────────────────

  @Get('security-audit')
  securityAudit() {
    return this.admin.securityAudit();
  }

  // ── Config plateforme ─────────────────────────────────

  @Get('config')
  getConfig() {
    return this.admin.getConfig();
  }

  @Patch('config')
  @HttpCode(200)
  updateConfig(
    @Body(new ZodValidationPipe(updateConfigSchema)) dto: UpdateConfigDto,
  ) {
    return this.admin.updateConfig(dto);
  }

  // ── Fleet (vue cross-tenant routeurs payants) ─────────

  @Get('fleet')
  listFleet(
    @Query(new ZodValidationPipe(listFleetQuerySchema)) query: ListFleetQueryDto,
  ) {
    return this.admin.listFleet(query);
  }

  // ── WireGuard (vue d'exploitation cross-tenant) ───────

  @Get('wireguard/peers')
  listWireguardPeers(
    @Query(new ZodValidationPipe(listWgPeersQuerySchema)) query: ListWgPeersQueryDto,
  ) {
    return this.adminWg.listPeers(query);
  }

  @Post('wireguard/peers/:routerId/resync')
  @HttpCode(200)
  resyncWireguardPeer(
    @Param('routerId', ParseUUIDPipe) routerId: string,
    @CurrentUser() actor: TenantContext,
  ) {
    return this.adminWg.resync(routerId, actor);
  }

  @Post('wireguard/peers/:routerId/revoke')
  @HttpCode(200)
  revokeWireguardPeer(
    @Param('routerId', ParseUUIDPipe) routerId: string,
    @Body(new ZodValidationPipe(revokeWgPeerSchema)) dto: RevokeWgPeerDto,
    @CurrentUser() actor: TenantContext,
  ) {
    return this.adminWg.revoke(routerId, dto, actor);
  }

  // ── Router diagnostics (P0-05/P0-06) ──────────────────

  @Get('tenants/:tenantId/routers/:routerId/diagnostics')
  routerDiagnostics(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('routerId', ParseUUIDPipe) routerId: string,
  ) {
    return this.remoteRouter.adminSystemResource(tenantId, routerId);
  }

  // ── Router full self-diagnose + auto-fix (SUPER_ADMIN) ─

  @Get('tenants/:tenantId/routers/:routerId/diagnose')
  routerDiagnose(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('routerId', ParseUUIDPipe) routerId: string,
  ) {
    return this.routerDiag.diagnose(tenantId, routerId);
  }

  @Post('tenants/:tenantId/routers/:routerId/auto-fix')
  @HttpCode(200)
  routerAutoFix(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('routerId', ParseUUIDPipe) routerId: string,
    @CurrentUser() actor: TenantContext,
  ) {
    return this.routerDiag.autoFix(tenantId, routerId, actor);
  }

  @Post('tenants/:tenantId/routers/:routerId/enter-diagnostic')
  @HttpCode(200)
  enterDiagnostic(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('routerId', ParseUUIDPipe) routerId: string,
    @CurrentUser() actor: TenantContext,
  ) {
    return this.admin.enterDiagnosticMode(tenantId, routerId, actor);
  }

  @Post('tenants/:tenantId/routers/:routerId/reboot')
  @HttpCode(200)
  routerReboot(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('routerId', ParseUUIDPipe) routerId: string,
    @Body(new ZodValidationPipe(rebootConfirmSchema)) body: RebootConfirmDto,
    @CurrentUser() actor: TenantContext,
  ) {
    return this.admin.confirmedReboot(tenantId, routerId, body.confirmToken, actor);
  }

  // ── Système ───────────────────────────────────────────

  @Post('system/restart')
  @HttpCode(202)
  restartApi(@CurrentUser() actor: TenantContext) {
    return this.admin.restartApi(actor);
  }

  // ── Revenue history (P0-05) ────────────────────────────

  @Get('revenue-history')
  revenueHistory(
    @Query(new ZodValidationPipe(revenueHistoryQuerySchema)) query: RevenueHistoryQueryDto,
  ) {
    return this.admin.revenueHistory(query.months);
  }

  // ── Billing audit (P0-07) ─────────────────────────────

  @Get('billing-audit')
  billingAudit() {
    return this.admin.billingAudit();
  }
}
