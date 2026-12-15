import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { VouchersModule } from '../vouchers/vouchers.module';
import { JekoClient } from './jeko.client';
import { JekoWebhookController } from './jeko-webhook.controller';
import { MerchantAccountController } from './merchant-account.controller';
import { MerchantAccountService } from './merchant-account.service';
import { PortalController } from './portal.controller';
import { PortalPageController } from './portal-page.controller';
import { PortalService } from './portal.service';
import { PublicPortalController } from './public-portal.controller';
import { TicketFulfillmentService } from './ticket-fulfillment.service';
import { TicketOrderCron } from './ticket-order.cron';
import { TicketOrderService } from './ticket-order.service';

@Module({
  imports: [PrismaModule, SubscriptionsModule, VouchersModule],
  controllers: [
    MerchantAccountController,
    PortalController,
    PublicPortalController,
    PortalPageController,
    JekoWebhookController,
  ],
  providers: [
    JekoClient,
    MerchantAccountService,
    PortalService,
    TicketOrderService,
    TicketFulfillmentService,
    TicketOrderCron,
  ],
})
export class TicketSalesModule {}
