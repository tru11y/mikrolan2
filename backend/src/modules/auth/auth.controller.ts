import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Ip,
  Patch,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator';
import { AlwaysAllowed } from '../../common/decorators/always-allowed.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { TenantContext } from '../../common/context/tenant-context';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuthService } from './auth.service';
import { MfaService } from './mfa.service';
import {
  acceptLegalSchema,
  appleOAuthSchema,
  changePasswordSchema,
  confirmEmailChangeSchema,
  type ConfirmEmailChangeDto,
  confirmPasswordResetSchema,
  requestEmailChangeSchema,
  type RequestEmailChangeDto,
  mfaCodeSchema,
  mfaDisableSchema,
  type MfaCodeDto,
  type MfaDisableDto,
  deleteAccountSchema,
  googleOAuthSchema,
  loginSchema,
  refreshSchema,
  registerPushTokenSchema,
  requestPasswordResetSchema,
  resendVerificationSchema,
  type ResendVerificationDto,
  setPasswordSchema,
  signupSchema,
  verifyEmailSchema,
  type VerifyEmailDto,
  verifyPasswordSchema,
  type VerifyPasswordDto,
  updateNotificationsSchema,
  updateProfileSchema,
  type AcceptLegalDto,
  type AppleOAuthDto,
  type ChangePasswordDto,
  type ConfirmPasswordResetDto,
  type DeleteAccountDto,
  type GoogleOAuthDto,
  type LoginDto,
  type RefreshDto,
  type RegisterPushTokenDto,
  type RequestPasswordResetDto,
  type SetPasswordDto,
  type SignupDto,
  type UpdateNotificationsDto,
  type UpdateProfileDto,
} from './dto/auth.schemas';

@Controller('auth')
@AlwaysAllowed() // se connecter et consulter son compte restent possibles
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
  ) {}

  @Public()
  @Post('signup')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  signup(@Body(new ZodValidationPipe(signupSchema)) dto: SignupDto) {
    return this.auth.signup(dto);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  login(
    @Ip() ip: string,
    @Body(new ZodValidationPipe(loginSchema)) dto: LoginDto,
  ) {
    return this.auth.login(dto, ip);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  refresh(@Body(new ZodValidationPipe(refreshSchema)) dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @Get('me')
  me(@CurrentUser() user: TenantContext) {
    return this.auth.me(user.userId, user.tenantId);
  }

  @Patch('me')
  updateProfile(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(updateProfileSchema)) dto: UpdateProfileDto,
  ) {
    return this.auth.updateProfile(user.userId, user.tenantId, dto);
  }

  @Post('dismiss-country-reminder')
  @HttpCode(200)
  dismissCountryReminder(@CurrentUser() user: TenantContext) {
    return this.auth.dismissCountryReminder(user.tenantId);
  }

  @Post('change-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  changePassword(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(changePasswordSchema)) dto: ChangePasswordDto,
  ) {
    return this.auth.changePassword(user.userId, dto);
  }

  @Post('verify-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verifyPassword(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(verifyPasswordSchema)) dto: VerifyPasswordDto,
  ) {
    return this.auth.verifyPassword(user.userId, dto.password);
  }

  /** Demande de changement d'e-mail : code envoyé à la nouvelle adresse. */
  @Post('change-email/request')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  requestEmailChange(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(requestEmailChangeSchema)) dto: RequestEmailChangeDto,
  ) {
    return this.auth.requestEmailChange(user.userId, dto);
  }

  /** Confirmation du changement d'e-mail via le code reçu sur la nouvelle adresse. */
  @Post('change-email/confirm')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 900_000 } })
  confirmEmailChange(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(confirmEmailChangeSchema)) dto: ConfirmEmailChangeDto,
  ) {
    return this.auth.confirmEmailChange(user.userId, dto);
  }

  @Post('set-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  setPassword(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(setPasswordSchema)) dto: SetPasswordDto,
  ) {
    return this.auth.setPassword(user.userId, dto);
  }

  @Public()
  @Post('password-reset/request')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  requestPasswordReset(
    @Body(new ZodValidationPipe(requestPasswordResetSchema)) dto: RequestPasswordResetDto,
  ) {
    return this.auth.requestPasswordReset(dto);
  }

  @Public()
  @Post('password-reset/confirm')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  confirmPasswordReset(
    @Body(new ZodValidationPipe(confirmPasswordResetSchema)) dto: ConfirmPasswordResetDto,
  ) {
    return this.auth.confirmPasswordReset(dto);
  }

  @Public()
  @Post('verify-email')
  @HttpCode(200)
  // Anti-brute-force du code de vérification : 10 tentatives / 15 min.
  @Throttle({ default: { limit: 10, ttl: 900_000 } })
  verifyEmail(@Body(new ZodValidationPipe(verifyEmailSchema)) dto: VerifyEmailDto) {
    return this.auth.verifyEmail(dto);
  }

  @Public()
  @Post('resend-verification')
  @HttpCode(200)
  // Anti-abus d'envoi d'e-mails : limite stricte 3 renvois / 15 min.
  @Throttle({ default: { limit: 3, ttl: 900_000 } })
  resendVerification(
    @Body(new ZodValidationPipe(resendVerificationSchema)) dto: ResendVerificationDto,
  ) {
    return this.auth.resendEmailVerification(dto);
  }

  @Public()
  @Post('google')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  googleLogin(@Body(new ZodValidationPipe(googleOAuthSchema)) dto: GoogleOAuthDto) {
    return this.auth.googleLogin(dto.idToken, dto.nonce, dto.totpCode);
  }

  @Public()
  @Post('apple')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  appleLogin(@Body(new ZodValidationPipe(appleOAuthSchema)) dto: AppleOAuthDto) {
    return this.auth.appleLogin(dto.identityToken, dto.nonce, dto.fullName, dto.totpCode);
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  logout(@Body(new ZodValidationPipe(refreshSchema)) dto: RefreshDto) {
    return this.auth.logout(dto.refreshToken);
  }

  @Patch('me/notifications')
  updateNotifications(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(updateNotificationsSchema))
    dto: UpdateNotificationsDto,
  ) {
    return this.auth.updateNotifications(user.userId, dto);
  }

  @Post('push-token')
  @HttpCode(200)
  registerPushToken(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(registerPushTokenSchema))
    dto: RegisterPushTokenDto,
  ) {
    return this.auth.registerPushToken(user.userId, dto.token);
  }

  @Delete('push-token')
  @HttpCode(200)
  unregisterPushToken(@CurrentUser() user: TenantContext) {
    return this.auth.unregisterPushToken(user.userId);
  }

  @Post('legal-consent')
  @HttpCode(200)
  acceptLegal(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(acceptLegalSchema)) dto: AcceptLegalDto,
  ) {
    return this.auth.acceptLegal(user.userId, dto);
  }

  @Post('mfa/setup')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  mfaSetup(@CurrentUser() user: TenantContext) {
    return this.mfa.setup(user.userId);
  }

  @Post('mfa/enable')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  mfaEnable(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(mfaCodeSchema)) dto: MfaCodeDto,
  ) {
    return this.mfa.enable(user.userId, dto.code);
  }

  @Post('mfa/disable')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  mfaDisable(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(mfaDisableSchema)) dto: MfaDisableDto,
  ) {
    return this.mfa.disable(user.userId, dto.password, dto.code);
  }

  @Post('logout-all')
  @HttpCode(200)
  logoutAll(@CurrentUser() user: TenantContext) {
    return this.auth.revokeAllSessions(user.userId);
  }

  // Pas d'EmailVerifiedGuard : la ré-authentification (+ MFA) prouve
  // l'identité, et supprimer son compte doit rester possible sans e-mail vérifié.
  @Delete('me')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  deleteAccount(
    @CurrentUser() user: TenantContext,
    @Body(new ZodValidationPipe(deleteAccountSchema)) dto: DeleteAccountDto,
  ) {
    return this.auth.deleteAccount(user.userId, dto);
  }
}
