import { Module } from '@nestjs/common';
import { VouchersController } from './vouchers.controller';
import { VouchersGlobalController } from './vouchers-global.controller';
import { VoucherService } from './voucher.service';
import { VoucherSearchService } from './voucher-search.service';
import { VoucherImportService } from './voucher-import.service';
import { TicketVaultService } from './ticket-vault.service';
import { VoucherExpiryCron } from './voucher-expiry.cron';
import { RemoteAccessModule } from '../remote-access/remote-access.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  imports: [RemoteAccessModule, SubscriptionsModule],
  controllers: [VouchersController, VouchersGlobalController],
  providers: [VoucherService, VoucherSearchService, VoucherImportService, TicketVaultService, VoucherExpiryCron],
  exports: [TicketVaultService, VoucherService],
})
export class VouchersModule {}
