import {
  MiddlewareConsumer,
  Module,
  NestModule,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnv } from './config/configuration';
import { BullModule } from '@nestjs/bullmq';
import { PrismaModule } from './prisma/prisma.module';
import { CryptoModule } from './common/crypto/crypto.module';
import { RedisModule } from './common/redis/redis.module';
import { HealthModule } from './modules/health/health.module';
import { LegalModule } from './modules/legal/legal.module';
import { ComplianceModule } from './modules/compliance/compliance.module';
import { AuthModule } from './modules/auth/auth.module';
import { RoutersModule } from './modules/routers/routers.module';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module';
import { RemoteAccessModule } from './modules/remote-access/remote-access.module';
import { PlansModule } from './modules/plans/plans.module';
import { HotspotModule } from './modules/hotspot/hotspot.module';
import { VouchersModule } from './modules/vouchers/vouchers.module';
import { TicketVerificationModule } from './modules/ticket-verification/ticket-verification.module';
import { TicketVerifiersModule } from './modules/ticket-verifiers/ticket-verifiers.module';
import { VendorCashModule } from './modules/vendor-cash/vendor-cash.module';
import { SessionsModule } from './modules/sessions/sessions.module';
import { MetricsModule } from './modules/metrics/metrics.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { EventsModule } from './modules/events/events.module';
import { AdminModule } from './modules/admin/admin.module';
import { AppReleasesModule } from './modules/app-releases/app-releases.module';
import { AccountingModule } from './modules/accounting/accounting.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { OpsHealthModule } from './modules/ops-health/ops-health.module';
import { MailModule } from './modules/mail/mail.module';
import { SupportModule } from './modules/support/support.module';
import { TelemetryModule } from './modules/telemetry/telemetry.module';
import { SaspayModule } from './modules/payments/saspay/saspay.module';
import { TicketSalesModule } from './modules/ticket-sales/ticket-sales.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { RolesGuard } from './common/guards/roles.guard';
import { EntitlementGuard } from './common/guards/entitlement.guard';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { TenantContextMiddleware } from './common/context/tenant-context.middleware';
import { RouterGatewayModule } from './modules/router-gateway/router-gateway.module';
import { RadiusModule } from './modules/radius/radius.module';
import { AlertingModule } from './modules/alerting/alerting.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
    BullModule.forRootAsync({
      useFactory: () => ({
        connection: {
          host: process.env['REDIS_HOST'] || 'localhost',
          port: parseInt(process.env['REDIS_PORT'] || '6380', 10),
        },
      }),
    }),
    JwtModule.register({}),
    PrismaModule,
    CryptoModule,
    RedisModule,
    EventsModule,
    AuthModule,
    AdminModule,
    OpsHealthModule,
    AppReleasesModule,
    SubscriptionsModule,
    RoutersModule,
    RemoteAccessModule,
    ComplianceModule,
    PlansModule,
    HotspotModule,
    VouchersModule,
    TicketVerificationModule,
    TicketVerifiersModule,
    VendorCashModule,
    SessionsModule,
    RouterGatewayModule,
    MetricsModule,
    NotificationsModule,
    AccountingModule,
    AnalyticsModule,
    MailModule,
    SupportModule,
    TelemetryModule,
    HealthModule,
    LegalModule,
    SaspayModule,
    TicketSalesModule,
    RadiusModule,
    AlertingModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: EntitlementGuard },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(TenantContextMiddleware).forRoutes('*');
  }
}
