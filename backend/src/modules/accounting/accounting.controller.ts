import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { Controller, Get, Query } from '@nestjs/common';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AccountingService } from './accounting.service';
import {
  invoicesQuerySchema,
  revenueByPeriodQuerySchema,
  revenueByRouterQuerySchema,
  type InvoicesQueryDto,
  type RevenueByPeriodQueryDto,
  type RevenueByRouterQueryDto,
} from './dto/accounting.schemas';

@Roles(UserRole.MEMBER)
@Controller('accounting')
export class AccountingController {
  constructor(private readonly accounting: AccountingService) {}

  @Get('revenue/by-period')
  revenueByPeriod(
    @Query(new ZodValidationPipe(revenueByPeriodQuerySchema))
    q: RevenueByPeriodQueryDto,
  ) {
    return this.accounting.revenueByPeriod(q.months);
  }

  @Get('revenue/by-router')
  revenueByRouter(
    @Query(new ZodValidationPipe(revenueByRouterQuerySchema))
    q: RevenueByRouterQueryDto,
  ) {
    return this.accounting.revenueByRouter(q.from, q.to);
  }

  @Get('invoices')
  invoices(
    @Query(new ZodValidationPipe(invoicesQuerySchema)) q: InvoicesQueryDto,
  ) {
    return this.accounting.invoices(q.page, q.limit);
  }
}
