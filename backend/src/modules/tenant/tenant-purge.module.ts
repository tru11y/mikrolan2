import { Module } from '@nestjs/common';
import { CryptoModule } from '../../common/crypto/crypto.module';
import { RadiusModule } from '../radius/radius.module';
import { RoutersModule } from '../routers/routers.module';
import { RgpdExportWritableCron } from './rgpd-export-writable.cron';
import { RgpdExportService } from './rgpd-export.service';
import { RgpdRetentionCron } from './rgpd-retention.cron';
import { TenantPurgeService } from './tenant-purge.service';

@Module({
  imports: [RoutersModule, CryptoModule, RadiusModule],
  providers: [TenantPurgeService, RgpdExportService, RgpdRetentionCron, RgpdExportWritableCron],
  exports: [TenantPurgeService],
})
export class TenantPurgeModule {}
