import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { TenantContext } from '../../common/context/tenant-context';
import { VendorCashService } from './vendor-cash.service';
import {
  fixRangeSchema,
  handOutSchema,
  recordRemittanceSchema,
  type FixRangeDto,
  type HandOutDto,
  type RecordRemittanceDto,
} from './dto/vendor-cash.schemas';

/**
 * Rapprochement de caisse vendeur — docs/CAISSE_RAPPROCHEMENT.md §5.
 *
 * `@Roles(ADMIN)` écarte MEMBER (rang inférieur) et TICKET_VERIFIER (rôle
 * disjoint, deny-by-default). Le service refuse EN PLUS SUPER_ADMIN : la
 * caisse d'un vendeur est une donnée commerciale du tenant, pas de la
 * supervision plateforme, et le guard laisse passer SUPER_ADMIN partout.
 */
@Controller('vendor-cash')
@Roles(UserRole.ADMIN)
export class VendorCashController {
  constructor(private readonly svc: VendorCashService) {}

  @Get('summary')
  summary(@CurrentUser() ctx: TenantContext) {
    return this.svc.summary(ctx);
  }

  @Get('vendors/:vendorId')
  vendorDetail(
    @CurrentUser() ctx: TenantContext,
    @Param('vendorId', ParseUUIDPipe) vendorId: string,
  ) {
    return this.svc.vendorDetail(ctx, vendorId);
  }

  @Get('batches/:batchId/handouts')
  distribution(
    @CurrentUser() ctx: TenantContext,
    @Param('batchId', ParseUUIDPipe) batchId: string,
  ) {
    return this.svc.batchDistribution(ctx, batchId);
  }

  @Post('batches/:batchId/handouts')
  @HttpCode(201)
  handOut(
    @CurrentUser() ctx: TenantContext,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body(new ZodValidationPipe(handOutSchema)) dto: HandOutDto,
  ) {
    return this.svc.handOut(ctx, batchId, dto);
  }

  @Patch('handouts/:id')
  fixRange(
    @CurrentUser() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(fixRangeSchema)) dto: FixRangeDto,
  ) {
    return this.svc.fixRange(ctx, id, dto);
  }

  @Post('handouts/:id/return')
  @HttpCode(200)
  returnUnsold(@CurrentUser() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.returnUnsold(ctx, id);
  }

  @Post('vendors/:vendorId/remittances')
  @HttpCode(201)
  recordRemittance(
    @CurrentUser() ctx: TenantContext,
    @Param('vendorId', ParseUUIDPipe) vendorId: string,
    @Body(new ZodValidationPipe(recordRemittanceSchema)) dto: RecordRemittanceDto,
  ) {
    return this.svc.recordRemittance(ctx, vendorId, dto);
  }

  @Post('remittances/:id/cancel')
  @HttpCode(200)
  cancelRemittance(@CurrentUser() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.cancelRemittance(ctx, id);
  }
}
