import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { TokenService } from './token.service';
import { MfaService } from './mfa.service';
import { LoginThrottleService } from './login-throttle.service';
import { EmailVerificationPurgeCron } from './email-verification-purge.cron';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { AuthEventsModule } from './auth-events.module';
import { TenantPurgeModule } from '../tenant/tenant-purge.module';

@Module({
  imports: [JwtModule.register({}), SubscriptionsModule, AuthEventsModule, TenantPurgeModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    TokenService,
    MfaService,
    LoginThrottleService,
    EmailVerificationPurgeCron,
  ],
})
export class AuthModule {}
