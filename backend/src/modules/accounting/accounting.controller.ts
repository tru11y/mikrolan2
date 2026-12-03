import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import {
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Body,
} from '@nestjs/common';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AccountingService } from './accounting.service';
import {
  generateInvoiceSchema,
  type GenerateInvoiceDto,
} from './dto/accounting.schemas';

@Roles(UserRole.MEMBER)
@Controller('accounting')
export class AccountingController {
  constructor(private readonly accounting: AccountingService) {}

  @Get('revenue/by-period')
  revenueByPeriod(@Query('months') months?: string) {
    return this.accounting.revenueByPeriod(
      months ? Math.min(Number(months), 24) : 12,
    );
  }

  @Get('revenue/by-router')
  revenueByRouter(
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.accounting.revenueByRouter(from, to);
  }

  @Get('invoices')
  invoices(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.accounting.invoices(
      page ? Number(page) : 1,
      limit ? Math.min(Number(limit), 100) : 20,
    );
  }

  @Post('invoices/generate')
  @Roles(UserRole.ADMIN)
  @HttpCode(201)
  generateInvoice(
    @Body(new ZodValidationPipe(generateInvoiceSchema)) body: GenerateInvoiceDto,
  ) {
    return this.accounting.generateInvoice(body.periodStart, body.periodEnd);
  }
}
