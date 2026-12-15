import { Module } from '@nestjs/common';
import { VendorCashController } from './vendor-cash.controller';
import { VendorCashService } from './vendor-cash.service';

@Module({
  controllers: [VendorCashController],
  providers: [VendorCashService],
})
export class VendorCashModule {}
