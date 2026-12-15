import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  AuditAction,
  PlanStatus,
  RouterLinkAuthMode,
  RouterLinkStatus,
  VoucherBatchStatus,
} from '@prisma/client';
import type { AppConfig } from '../../config/configuration';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { PrismaService } from '../../prisma/prisma.service';
import { RemoteRouterService } from '../remote-access/remote-router.service';
import { EventLogService } from '../events/event-log.service';
import { getTenantContext } from '../../common/context/tenant-context';
import { listHotspotUsers, type RouterHotspotUser } from '../../common/routeros/hotspot.ops';
import { assertObservedRouterIdentity } from '../../common/routeros/router-identity.guard';
import type { ImportRouterUsersDto } from './dto/voucher.schemas';

// Un routeur chargé (plusieurs milliers de tickets) met plus que le timeout par défaut à répondre.
const ROUTER_READ_TIMEOUT_MS = 60_000;
const CHUNK = 1000;
// Colonnes Voucher.code / password : mêmes bornes que la vérification de ticket.
const MAX_CREDENTIAL_LENGTH = 64;

export type UnmatchedReason = 'NO_PLAN' | 'SEVERAL_PLANS';

export interface ImportPlan {
  id: string;
  name: string;
  userProfile: string;
}

export interface RouterImportPreview {
  totalOnRouter: number;
  importable: number;
  alreadyInMikrolan: number;
  alreadyUsed: number;
  disabled: number;
  invalid: number;
  byPlan: { planId: string; planName: string; profile: string; count: number }[];
  unmatchedProfiles: { profile: string; count: number; reason: UnmatchedReason }[];
}

export interface RouterImportResult extends RouterImportPreview {
  imported: number;
  batchIds: string[];
}

interface Classification {
  preview: RouterImportPreview;
  toImport: Map<string, RouterHotspotUser[]>;
}

/** Un ticket jamais utilisé a un uptime nul ("0s", ou "00:00:00" sur d'anciens RouterOS). */
function neverUsed(uptime: string): boolean {
  return /^(0s|0+(:0+)*)$/.test(uptime);
}

/**
 * Trie les hotspot users lus sur le routeur. Seuls les tickets jamais utilisés,
 * actifs, inconnus de MikroLan et dont le profil correspond à UN forfait sont
 * importables : un ticket déjà consommé fausserait le revenu, un profil sans
 * forfait n'a pas de prix.
 */
export function classifyRouterUsers(
  users: RouterHotspotUser[],
  knownCodes: ReadonlySet<string>,
  plans: ImportPlan[],
): Classification {
  const plansByProfile = new Map<string, ImportPlan[]>();
  for (const plan of plans) {
    plansByProfile.set(plan.userProfile, [...(plansByProfile.get(plan.userProfile) ?? []), plan]);
  }

  const toImport = new Map<string, RouterHotspotUser[]>();
  const unmatched = new Map<string, { count: number; reason: UnmatchedReason }>();
  const seen = new Set<string>();
  let alreadyInMikrolan = 0;
  let alreadyUsed = 0;
  let disabled = 0;
  let invalid = 0;

  for (const user of users) {
    if (knownCodes.has(user.name)) alreadyInMikrolan++;
    else if (
      seen.has(user.name) ||
      user.name.length > MAX_CREDENTIAL_LENGTH ||
      user.password.length > MAX_CREDENTIAL_LENGTH
    ) invalid++;
    else if (user.disabled) disabled++;
    else if (!neverUsed(user.uptime)) alreadyUsed++;
    else {
      const candidates = plansByProfile.get(user.profile) ?? [];
      if (candidates.length === 1) {
        const planId = candidates[0].id;
        toImport.set(planId, [...(toImport.get(planId) ?? []), user]);
      } else {
        const entry = unmatched.get(user.profile) ?? {
          count: 0,
          reason: candidates.length === 0 ? ('NO_PLAN' as const) : ('SEVERAL_PLANS' as const),
        };
        entry.count++;
        unmatched.set(user.profile, entry);
      }
    }
    seen.add(user.name);
  }

  const plansById = new Map(plans.map((p) => [p.id, p]));
  const byPlan = [...toImport.entries()].map(([planId, list]) => {
    const plan = plansById.get(planId) as ImportPlan;
    return { planId, planName: plan.name, profile: plan.userProfile, count: list.length };
  });

  return {
    toImport,
    preview: {
      totalOnRouter: users.length,
      importable: byPlan.reduce((sum, p) => sum + p.count, 0),
      alreadyInMikrolan,
      alreadyUsed,
      disabled,
      invalid,
      byPlan,
      unmatchedProfiles: [...unmatched.entries()].map(([profile, e]) => ({ profile, ...e })),
    },
  };
}

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/**
 * Reprise des tickets déjà présents sur le routeur (créés avec WinBox, Mikhmon…).
 * LECTURE SEULE côté RouterOS : rien n'est modifié ni supprimé sur le routeur,
 * MikroLan enregistre seulement les tickets existants pour les suivre.
 */
@Injectable()
export class VoucherImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly remote: RemoteRouterService,
    private readonly eventLog: EventLogService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /** Routeur en accès distant : le serveur lit lui-même le MikroTik par le tunnel. */
  async preview(routerId: string): Promise<RouterImportPreview> {
    await this.assertImportable(routerId);
    return (await this.classify(routerId, await this.readRouter(routerId))).preview;
  }

  async import(routerId: string): Promise<RouterImportResult> {
    await this.assertImportable(routerId);
    return this.persist(routerId, await this.classify(routerId, await this.readRouter(routerId)));
  }

  /** Routeur LOCAL : le mobile a lu le MikroTik sur le LAN et envoie les candidats. */
  async previewLan(routerId: string, dto: ImportRouterUsersDto): Promise<RouterImportPreview> {
    await this.assertLanReport(routerId, dto);
    return (await this.classify(routerId, lanUsers(dto))).preview;
  }

  async importLan(routerId: string, dto: ImportRouterUsersDto): Promise<RouterImportResult> {
    await this.assertLanReport(routerId, dto);
    return this.persist(routerId, await this.classify(routerId, lanUsers(dto)));
  }

  /**
   * Un routeur membre d'un lien RADIUS actif authentifie ses clients auprès de
   * FreeRADIUS : un ticket local importé y serait refusé ou hors quota partagé.
   */
  private async assertImportable(routerId: string): Promise<{ identity: string; tenantId: string }> {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, deletedAt: null },
      select: { identity: true, tenantId: true },
    });
    if (!router) {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable — il a peut-être été supprimé.');
    }
    if (this.config.get('RADIUS_ENABLED', { infer: true })) {
      const radius = await this.prisma.routerLinkMember.findFirst({
        where: { routerId, link: { authMode: RouterLinkAuthMode.RADIUS, status: RouterLinkStatus.ACTIVE } },
        select: { linkId: true },
      });
      if (radius) {
        throw new BusinessException(
          HttpStatus.CONFLICT,
          ErrorCode.VOUCHER_IMPORT_RADIUS_UNSUPPORTED,
          'Ce routeur fait partie d’un réseau multi-routeurs : ses anciens tickets ne peuvent pas être importés.',
        );
      }
    }
    return router;
  }

  private async assertLanReport(routerId: string, dto: ImportRouterUsersDto): Promise<void> {
    const router = await this.assertImportable(routerId);
    await assertObservedRouterIdentity({
      routerId,
      expectedIdentity: router.identity,
      observedRouterIdentity: dto.observedRouterIdentity,
      operation: 'LAN_VOUCHER_IMPORT',
      audit: (reason, meta) =>
        this.eventLog.warning(AuditAction.REJECT, 'Router', routerId, { reason, ...meta }, { tenantId: router.tenantId }),
    });
  }

  private readRouter(routerId: string): Promise<RouterHotspotUser[]> {
    return this.remote.run(routerId, listHotspotUsers, { timeoutMs: ROUTER_READ_TIMEOUT_MS });
  }

  private async persist(routerId: string, { preview, toImport }: Classification): Promise<RouterImportResult> {
    const ctx = getTenantContext();
    if (!ctx?.tenantId) {
      throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.TENANT_CONTEXT_MISSING, 'Contexte tenant manquant');
    }

    let imported = 0;
    const batchIds: string[] = [];
    for (const [planId, users] of toImport) {
      const batchId = randomUUID();
      await this.prisma.voucherBatch.create({
        data: {
          id: batchId,
          tenantId: ctx.tenantId,
          planId,
          routerId,
          quantity: users.length,
          status: VoucherBatchStatus.GENERATING,
          createdById: ctx.userId,
          // Déjà sur le routeur : aucun push à rejouer, ni serveur ni LAN.
          pushedByServer: true,
        },
      });
      let created = 0;
      for (const part of chunks(users)) {
        const res = await this.prisma.voucher.createMany({
          data: part.map((u) => ({
            tenantId: ctx.tenantId,
            planId,
            routerId,
            batchId,
            code: u.name,
            password: u.password,
            mikrotikId: u.id,
            createdById: ctx.userId,
          })),
          // Deux imports concurrents : @@unique([tenantId, code]) départage sans erreur.
          skipDuplicates: true,
        });
        created += res.count;
      }
      await this.prisma.voucherBatch.update({
        where: { id: batchId },
        data: { status: VoucherBatchStatus.COMPLETED, generated: created, completedAt: new Date() },
      });
      await this.eventLog.success(AuditAction.CREATE, 'VoucherBatch', batchId, {
        routerId,
        planId,
        totalCount: created,
        via: 'router-import',
      });
      imported += created;
      batchIds.push(batchId);
    }
    return { ...preview, imported, batchIds };
  }

  private async classify(routerId: string, users: RouterHotspotUser[]): Promise<Classification> {
    const plans = await this.prisma.plan.findMany({
      where: { routerId, deletedAt: null, status: PlanStatus.ACTIVE },
      select: { id: true, name: true, userProfile: true },
    });
    // Voucher.code est unique par tenant (tous routeurs confondus) : la recherche
    // n'est donc pas restreinte à ce routeur.
    const known = new Set<string>();
    for (const part of chunks(users.map((u) => u.name))) {
      const rows = await this.prisma.voucher.findMany({
        where: { code: { in: part } },
        select: { code: true },
      });
      for (const row of rows) known.add(row.code);
    }
    return classifyRouterUsers(users, known, plans);
  }
}

/** Les candidats LAN sont déjà filtrés par le mobile : jamais utilisés et actifs. */
function lanUsers(dto: ImportRouterUsersDto): RouterHotspotUser[] {
  return dto.items.map((i) => ({
    id: i.mikrotikId,
    name: i.name,
    password: i.password,
    profile: i.profile,
    uptime: '0s',
    disabled: false,
  }));
}
