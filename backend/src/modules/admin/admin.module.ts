import { Module } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RemoteAccessModule } from '../remote-access/remote-access.module';
import { RoutersModule } from '../routers/routers.module';
import { TenantPurgeModule } from '../tenant/tenant-purge.module';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminWireGuardService } from './admin-wireguard.service';
import { AdminRouterDiagnosticsService } from './router-diagnostics.service';
import { PurgeScheduleCron } from './purge-schedule.cron';

@Module({
  imports: [SubscriptionsModule, NotificationsModule, RemoteAccessModule, RoutersModule, TenantPurgeModule, TelemetryModule],
  controllers: [AdminController],
  providers: [AdminService, AdminWireGuardService, AdminRouterDiagnosticsService, PurgeScheduleCron],
})
export class AdminModule {}
