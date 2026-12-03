import { Module } from '@nestjs/common';
import { RoutersModule } from '../routers/routers.module';
import { TenantPurgeService } from './tenant-purge.service';

@Module({
  imports: [RoutersModule],
  providers: [TenantPurgeService],
  exports: [TenantPurgeService],
})
export class TenantPurgeModule {}
