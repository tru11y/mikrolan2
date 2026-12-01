import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post, Put } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { getTenantContext } from '../../common/context/tenant-context';
import { Roles } from '../../common/decorators/roles.decorator';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  upsertMerchantAccountSchema,
  type UpsertMerchantAccountDto,
} from './dto/merchant-account.dto';
import { MerchantAccountService } from './merchant-account.service';

function requireTenantContext() {
  const ctx = getTenantContext();
  if (!ctx) {
    throw new BusinessException(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.TENANT_CONTEXT_MISSING,
      'Session invalide.',
    );
  }
  return ctx;
}

/** Clés d'encaissement : réservées au propriétaire du compte. */
@Roles(UserRole.OWNER)
@Controller('merchant-account')
export class MerchantAccountController {
  constructor(private readonly service: MerchantAccountService) {}

  @Get()
  get() {
    return this.service.get(requireTenantContext().tenantId);
  }

  @Put()
  upsert(
    @Body(new ZodValidationPipe(upsertMerchantAccountSchema)) dto: UpsertMerchantAccountDto,
  ) {
    const ctx = requireTenantContext();
    return this.service.upsert(ctx.tenantId, ctx.userId, dto);
  }

  @Post('test')
  @HttpCode(HttpStatus.NO_CONTENT)
  async test(): Promise<void> {
    await this.service.verify(requireTenantContext().tenantId);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(): Promise<void> {
    const ctx = requireTenantContext();
    await this.service.remove(ctx.tenantId, ctx.userId);
  }
}
