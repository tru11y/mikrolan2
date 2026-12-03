import { Module } from '@nestjs/common';
import { RoutersModule } from '../routers/routers.module';
import { RgpdExportService } from './rgpd-export.service';
import { TenantPurgeService } from './tenant-purge.service';

@Module({
  imports: [RoutersModule],
  providers: [TenantPurgeService, RgpdExportService],
  exports: [TenantPurgeService],
})
export class TenantPurgeModule {}
