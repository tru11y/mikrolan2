import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { MerchantAccountController } from './merchant-account.controller';
import { MerchantAccountService } from './merchant-account.service';

@Module({
  imports: [PrismaModule, SubscriptionsModule],
  controllers: [MerchantAccountController],
  providers: [MerchantAccountService],
  exports: [MerchantAccountService],
})
export class TicketSalesModule {}
