import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { UserRole, VoucherStatus } from '@prisma/client';
import { FastifyReply } from 'fastify';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { IdempotencyKey } from '../../common/decorators/idempotency-key.decorator';
import { VoucherService } from './voucher.service';
import { VoucherSearchService } from './voucher-search.service';
import { voucherSearchQuerySchema, type VoucherSearchQuery } from './dto/voucher-search.schemas';
import {
  confirmVouchersSchema,
  reportPushFailureSchema,
  generateVouchersSchema,
  type ConfirmVouchersDto,
  type ReportPushFailureDto,
  type GenerateVouchersDto,
} from './dto/voucher.schemas';

@Controller('routers/:id/vouchers')
export class VouchersController {
  constructor(
    private readonly vouchers: VoucherService,
    private readonly search: VoucherSearchService,
  ) {}

  @Post('generate')
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  async generate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(generateVouchersSchema)) dto: GenerateVouchersDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const result = await this.vouchers.generate(id, dto, idempotencyKey);
    // Replay d'un batch GENERATING récent : 202 + Retry-After. Le mobile peut
    // relancer le POST avec la même clé jusqu'à obtenir un statut terminal.
    if (result && typeof result === 'object' && '__replay' in result && result.__replay === 'in_progress') {
      res.status(HttpStatus.ACCEPTED);
      res.header('Retry-After', String(result.retryAfterSec));
      const { __replay: _r, retryAfterSec: _s, ...body } = result;
      return body;
    }
    if (result && typeof result === 'object' && '__replay' in result) {
      const { __replay: _r, ...body } = result;
      return body;
    }
    return result;
  }

  @Post('confirm')
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(confirmVouchersSchema)) dto: ConfirmVouchersDto,
  ) {
    return this.vouchers.confirmPush(id, dto);
  }

  @Post('push-failure')
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  reportPushFailure(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(reportPushFailureSchema)) dto: ReportPushFailureDto,
  ) {
    return this.vouchers.reportPushFailure(id, dto);
  }

  @Get()
  @Roles(UserRole.MEMBER)
  list(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('status') status?: string,
    @Query('batchId') batchId?: string,
    @Query('includeUnprovisioned') includeUnprovisioned?: string,
  ) {
    const s = this.asStatus(status);
    return this.vouchers.list(id, s, batchId, includeUnprovisioned === 'true');
  }

  @Get('batches')
  @Roles(UserRole.MEMBER)
  batches(@Param('id', ParseUUIDPipe) id: string) {
    return this.vouchers.listBatches(id);
  }

  // Recherche paginée (curseur) par préfixe de code — OWNER/ADMIN. Ne renvoie jamais le mot de passe.
  // Doit rester au-dessus des routes `:voucherId`.
  @Get('search')
  @Roles(UserRole.ADMIN)
  searchVouchers(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(voucherSearchQuerySchema)) query: VoucherSearchQuery,
  ) {
    return this.search.search(id, query);
  }

  // Réimpression d'un ticket précis : journalisée ; ticket utilisé = OWNER seulement.
  @Post(':voucherId/reprint')
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  reprint(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('voucherId', ParseUUIDPipe) voucherId: string,
  ) {
    return this.search.reprint(id, voucherId);
  }

  @Get('batches/:batchId/deletion-preview')
  @Roles(UserRole.ADMIN)
  previewBatchDeletion(@Param('batchId', ParseUUIDPipe) batchId: string) {
    return this.vouchers.previewBatchDeletion(batchId);
  }

  @Delete('batches/:batchId')
  @Roles(UserRole.ADMIN)
  removeBatch(@Param('batchId', ParseUUIDPipe) batchId: string) {
    return this.vouchers.removeBatch(batchId);
  }

  @Get('cleanup-preview')
  @Roles(UserRole.ADMIN)
  previewCleanup(@Param('id', ParseUUIDPipe) id: string) {
    return this.vouchers.previewRouterCleanup(id);
  }

  @Delete('cleanup')
  @Roles(UserRole.ADMIN)
  cleanup(@Param('id', ParseUUIDPipe) id: string) {
    return this.vouchers.removeAllEligible(id);
  }

  @Post(':voucherId/revoke')
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  revoke(
    @Param('voucherId', ParseUUIDPipe) voucherId: string,
    @Query('force') force?: string,
  ) {
    return this.vouchers.revoke(voucherId, force === 'true');
  }

  @Delete(':voucherId')
  @Roles(UserRole.ADMIN)
  remove(@Param('voucherId', ParseUUIDPipe) voucherId: string) {
    return this.vouchers.remove(voucherId);
  }

  private asStatus(value?: string): VoucherStatus | undefined {
    return value && value in VoucherStatus
      ? (value as VoucherStatus)
      : undefined;
  }
}
