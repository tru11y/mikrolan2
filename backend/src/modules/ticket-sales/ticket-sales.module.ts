import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { JekoClient } from './jeko.client';
import { MerchantAccountController } from './merchant-account.controller';
import { MerchantAccountService } from './merchant-account.service';
import { PortalController } from './portal.controller';
import { PortalService } from './portal.service';
import { PublicPortalController } from './public-portal.controller';
import { TicketOrderService } from './ticket-order.service';

@Module({
  imports: [PrismaModule, SubscriptionsModule],
  controllers: [MerchantAccountController, PortalController, PublicPortalController],
  providers: [JekoClient, MerchantAccountService, PortalService, TicketOrderService],
})
export class TicketSalesModule {}
