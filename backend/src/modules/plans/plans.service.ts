import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { AuditAction, Prisma, VoucherStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EventLogService } from '../events/event-log.service';
import { CreatePlanDto, UpdatePlanDto } from './dto/plan.schemas';

const PLAN_PUBLIC = {
  id: true,
  name: true,
  slug: true,
  description: true,
  durationMinutes: true,
  priceXof: true,
  downloadKbps: true,
  uploadKbps: true,
  dataLimitMb: true,
  sharedUsers: true,
  expirationMode: true,
  userProfile: true,
  codePrefix: true,
  codeLength: true,
  codeFormat: true,
  status: true,
  displayOrder: true,
  publicSaleEnabled: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.PlanSelect;

// RouterOS profile name: lowercase alphanumerics + dashes, no spaces/accents.
function slugify(name: string): string {
  return name
    .normalize('NFD')
    // strip combining diacritics (accents)
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'plan';
}

@Injectable()
export class PlansService {
  private readonly logger = new Logger(PlansService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly eventLog: EventLogService,
  ) {}

  create(routerId: string, dto: CreatePlanDto) {
    return this.eventLog.track(
      { action: AuditAction.CREATE, entityType: 'Plan', metadata: { routerId } },
      () => this.createPlan(routerId, dto),
      (plan) => ({ entityId: plan.id, metadata: { slug: plan.slug } }),
    );
  }

  private async createPlan(routerId: string, dto: CreatePlanDto) {
    await this.assertRouter(routerId);
    const slug = await this.uniqueSlug(routerId, slugify(dto.name));
    const created = await this.prisma.plan.create({
      // tenantId injected by the Prisma tenant middleware.
      data: {
        routerId,
        name: dto.name,
        slug,
        description: dto.description,
        durationMinutes: dto.durationMinutes,
        priceXof: dto.priceXof,
        downloadKbps: dto.downloadKbps ?? null,
        uploadKbps: dto.uploadKbps ?? null,
        dataLimitMb: dto.dataLimitMb ?? null,
        sharedUsers: dto.sharedUsers,
        expirationMode: dto.expirationMode ?? 'RADIO_PAUSE',
        userProfile: slug,
        codePrefix: dto.codePrefix || null,
        codeLength: dto.codeLength ?? 8,
        codeFormat: dto.codeFormat ?? 'ALPHANUMERIC',
        displayOrder: dto.displayOrder ?? 0,
      } as unknown as Prisma.PlanUncheckedCreateInput,
      select: PLAN_PUBLIC,
    });
    return created;
  }

  findAll(routerId: string) {
    return this.prisma.plan.findMany({
      where: { routerId, deletedAt: null },
      select: PLAN_PUBLIC,
      orderBy: [{ displayOrder: 'asc' }, { createdAt: 'desc' }],
    });
  }

  async findOne(routerId: string, id: string) {
    const plan = await this.prisma.plan.findFirst({
      where: { id, routerId, deletedAt: null },
      select: PLAN_PUBLIC,
    });
    if (!plan) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.PLAN_NOT_FOUND, 'Forfait introuvable.');
    return plan;
  }

  update(routerId: string, id: string, dto: UpdatePlanDto) {
    return this.eventLog.track(
      { action: AuditAction.UPDATE, entityType: 'Plan', entityId: id, metadata: { routerId } },
      () => this.updatePlan(routerId, id, dto),
    );
  }

  private async updatePlan(routerId: string, id: string, dto: UpdatePlanDto) {
    const current = await this.findOne(routerId, id); // ownership + existence (404 cross-tenant/router)

    // L'expiration d'un ticket est recalculée sur la durée COURANTE du forfait :
    // la changer expirerait (ou prolongerait) rétroactivement les tickets déjà
    // vendus, alors que leur limit-uptime reste figé sur le routeur.
    if (dto.durationMinutes !== undefined && dto.durationMinutes !== current.durationMinutes) {
      const inCirculation = await this.prisma.voucher.count({
        where: {
          planId: id,
          status: { in: [VoucherStatus.GENERATED, VoucherStatus.ACTIVE] },
        },
      });
      if (inCirculation > 0) {
        throw new BusinessException(
          HttpStatus.CONFLICT,
          ErrorCode.PLAN_DURATION_LOCKED,
          `La durée ne peut pas changer : ${inCirculation} ticket(s) de ce forfait sont encore en circulation. Créez un nouveau forfait.`,
        );
      }
    }

    const data: Prisma.PlanUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.durationMinutes !== undefined)
      data.durationMinutes = dto.durationMinutes;
    if (dto.priceXof !== undefined) data.priceXof = dto.priceXof;
    if (dto.downloadKbps !== undefined) data.downloadKbps = dto.downloadKbps;
    if (dto.uploadKbps !== undefined) data.uploadKbps = dto.uploadKbps;
    if (dto.dataLimitMb !== undefined) data.dataLimitMb = dto.dataLimitMb;
    if (dto.sharedUsers !== undefined) data.sharedUsers = dto.sharedUsers;
    if (dto.expirationMode !== undefined)
      data.expirationMode = dto.expirationMode;
    if (dto.displayOrder !== undefined) data.displayOrder = dto.displayOrder;
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.publicSaleEnabled !== undefined)
      data.publicSaleEnabled = dto.publicSaleEnabled;
    if (dto.codePrefix !== undefined) data.codePrefix = dto.codePrefix || null;
    if (dto.codeLength !== undefined) data.codeLength = dto.codeLength;
    if (dto.codeFormat !== undefined) data.codeFormat = dto.codeFormat;

    // Middleware rewrites update→updateMany (tenant-scoped); no select here.
    await this.prisma.plan.update({ where: { id }, data });
    return this.findOne(routerId, id);
  }

  remove(routerId: string, id: string) {
    return this.eventLog.track(
      { action: AuditAction.DELETE, entityType: 'Plan', entityId: id, metadata: { routerId } },
      () => this.removePlan(routerId, id),
    );
  }

  private async removePlan(routerId: string, id: string) {
    await this.findOne(routerId, id);
    await this.prisma.plan.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    return { deleted: true };
  }

  // Ensures the router exists within the caller's tenant (404 otherwise).
  private async assertRouter(routerId: string): Promise<void> {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, deletedAt: null },
      select: { id: true },
    });
    if (!router) throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.ROUTER_NOT_FOUND, 'Routeur introuvable — il a peut-être été supprimé.');
  }

  // Unique per router, counting soft-deleted rows (they keep the slug via the
  // (tenantId, routerId, slug) unique index).
  private async uniqueSlug(routerId: string, base: string): Promise<string> {
    const rows = await this.prisma.plan.findMany({
      where: { routerId, slug: { startsWith: base } },
      select: { slug: true },
    });
    const taken = new Set(rows.map((r) => r.slug));
    if (!taken.has(base)) return base;
    let i = 2;
    while (taken.has(`${base}-${i}`)) i += 1;
    return `${base}-${i}`;
  }
}
