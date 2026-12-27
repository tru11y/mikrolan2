import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import { ConfigService } from '@nestjs/config';
import {
  AuditAction,
  Prisma,
  SubscriptionPlan,
  SubscriptionStatus,
  User,
  UserRole,
  UserStatus,
} from '@prisma/client';
import type Redis from 'ioredis';
import * as argon2 from 'argon2';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import appleSignin from 'apple-signin-auth';
import { PrismaService } from '../../prisma/prisma.service';
import { TokenService, TokenPair } from './token.service';
import { MfaService } from './mfa.service';
import { LoginThrottleService } from './login-throttle.service';
import { TenantPurgeService } from '../tenant/tenant-purge.service';
import {
  SubscriptionsService,
  TRIAL_DAYS,
} from '../subscriptions/subscriptions.service';
import { MailService, maskEmail } from '../mail/mail.service';
import { logAndContinue } from '../../common/utils/log-and-continue';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { revokeUserAccess } from '../../common/guards/access-revocation';
import { EventLogService } from '../events/event-log.service';
import { LEGACY_LEGAL_VERSION, LEGAL_VERSIONS } from '../legal/legal.versions';
import {
  AcceptLegalDto,
  ChangePasswordDto,
  ConfirmEmailChangeDto,
  ConfirmPasswordResetDto,
  RequestEmailChangeDto,
  DeleteAccountDto,
  LoginDto,
  RequestPasswordResetDto,
  ResendVerificationDto,
  SetPasswordDto,
  SignupDto,
  UpdateNotificationsDto,
  UpdateProfileDto,
  VerifyEmailDto,
} from './dto/auth.schemas';

const RESET_CODE_EXPIRY_MINUTES = 10;
const RESET_MAX_ATTEMPTS_PER_HOUR = 5;
const RESET_MAX_CODE_GUESSES = 5;

const VERIFY_CODE_EXPIRY_MINUTES = 10;
const VERIFY_MAX_ATTEMPTS_PER_HOUR = 5;
const VERIFY_MAX_CODE_GUESSES = 5;

const EMAIL_CHANGE_CODE_EXPIRY_MINUTES = 15;
const EMAIL_CHANGE_MAX_REQUESTS_PER_HOUR = 5;
const EMAIL_CHANGE_MAX_CODE_GUESSES = 5;

// Argon2id params (fintech-grade) — see global profile.
const ARGON: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
};

function assertCurrentLegalVersions(dto: AcceptLegalDto): void {
  if (
    dto.termsVersion !== LEGAL_VERSIONS.terms ||
    dto.privacyVersion !== LEGAL_VERSIONS.privacy
  ) {
    throw new BusinessException(
      HttpStatus.CONFLICT,
      ErrorCode.LEGAL_VERSION_MISMATCH,
      'Les conditions ont été mises à jour. Relisez-les puis réessayez.',
    );
  }
}

// `attested` false = client publié avant la collecte de l'attestation : les textes sont bien
// acceptés, l'attestation reste « legacy » et sera redemandée dès que l'application saura
// l'envoyer. La refuser ici bloquerait toute application déjà installée.
function legalAcceptanceData(now: Date, attested: boolean) {
  return {
    termsAcceptedAt: now,
    termsVersion: LEGAL_VERSIONS.terms,
    privacyAcceptedAt: now,
    privacyVersion: LEGAL_VERSIONS.privacy,
    // Attestation de régularité : horodatée et versionnée au même titre que les textes.
    regulatoryAttestedAt: attested ? now : null,
    regulatoryAttestationVersion: attested ? LEGAL_VERSIONS.terms : LEGACY_LEGAL_VERSION,
  };
}

// Aucune date d'acceptation : rien n'a été accepté, la version legacy force juste le gate mobile.
function legacyLegalData() {
  return {
    termsAcceptedAt: null,
    termsVersion: LEGACY_LEGAL_VERSION,
    privacyAcceptedAt: null,
    privacyVersion: LEGACY_LEGAL_VERSION,
    regulatoryAttestedAt: null,
    regulatoryAttestationVersion: LEGACY_LEGAL_VERSION,
  };
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'tenant'}-${randomBytes(3).toString('hex')}`;
}

const SLUG_MAX_ATTEMPTS = 3;

/**
 * Champs visés par une violation d'unicité (P2002), null si ce n'en est pas
 * une. Prisma 5 renseigne `meta.target` en tableau de champs, parfois en nom
 * d'index ou en liste séparée par des virgules ; tableau vide si absent.
 */
function uniqueViolationTargets(e: unknown): string[] | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') {
    return null;
  }
  const target = (e.meta as { target?: unknown } | undefined)?.target;
  if (Array.isArray(target)) {
    return target.filter((t): t is string => typeof t === 'string');
  }
  if (typeof target === 'string') return target.split(',').map((t) => t.trim());
  return [];
}

function targetsField(targets: string[], model: string, field: string): boolean {
  return targets.some((t) => t === field || t === `${model}_${field}_key`);
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private googleClient: OAuth2Client | null = null;
  private readonly googleAudiences: string[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly subscriptions: SubscriptionsService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly mfa: MfaService,
    private readonly loginThrottle: LoginThrottleService,
    private readonly tenantPurge: TenantPurgeService,
    private readonly events: EventLogService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    const clientId = this.config.get<string>('GOOGLE_CLIENT_ID');
    if (clientId) {
      this.googleClient = new OAuth2Client(clientId);
      this.googleAudiences.push(clientId);
    }
    const androidClientId = this.config.get<string>('GOOGLE_ANDROID_CLIENT_ID');
    if (androidClientId) {
      this.googleAudiences.push(androidClientId);
    }
  }

  async signup(dto: SignupDto): Promise<TokenPair> {
    const acceptance =
      dto.termsVersion !== undefined && dto.privacyVersion !== undefined
        ? {
            termsVersion: dto.termsVersion,
            privacyVersion: dto.privacyVersion,
            regulatoryAttestation: dto.regulatoryAttestation,
          }
        : null;
    if (acceptance) assertCurrentLegalVersions(acceptance);
    const passwordHash = await argon2.hash(dto.password, ARGON);
    // Essai ouvert à l'inscription : accès PRO complet pendant TRIAL_DAYS, puis
    // retour au gratuit (gestion locale) tant qu'aucun forfait n'est payé.
    const now = new Date();

    let user: User;
    try {
      user = await this.createTenantWithOwner(
        { name: dto.tenantName, country: dto.country },
        {
          email: dto.email.toLowerCase(),
          passwordHash,
          hasPassword: true,
          ...(dto.country && { country: dto.country }),
          ...(acceptance
            ? legalAcceptanceData(now, acceptance.regulatoryAttestation === true)
            : legacyLegalData()),
        },
        now,
      );
    } catch (e) {
      const targets = uniqueViolationTargets(e);
      // Cible inconnue : seul l'e-mail est unique parmi les champs saisis.
      if (targets && (targets.length === 0 || targetsField(targets, 'User', 'email'))) {
        throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.AUTH_EMAIL_TAKEN, 'Cette adresse e-mail est déjà utilisée.');
      }
      throw e;
    }

    this.mail
      .sendWelcome(dto.email, dto.tenantName)
      .catch(logAndContinue(this.logger, 'Welcome mail'));

    // Vérification d'email best-effort : le compte est déjà créé
    // (emailVerifiedAt=null, SOFT), un échec ici ne doit pas faire échouer
    // l'inscription — l'utilisateur peut redemander un code.
    await this.issueEmailVerification(dto.email.toLowerCase()).catch(
      logAndContinue(this.logger, 'Email verification at signup'),
    );

    return this.tokens.issueTokens({
      id: user.id,
      tenantId: user.tenantId,
      role: user.role,
    });
  }

  /**
   * Crée le tenant (essai ouvert TRIAL_DAYS) et son OWNER dans une même
   * transaction. Le slug porte un suffixe aléatoire : une collision est
   * retentée avec un nouveau suffixe ; toute autre violation d'unicité remonte
   * à l'appelant.
   */
  private async createTenantWithOwner(
    tenant: { name: string; country?: string },
    owner: Omit<Prisma.UserUncheckedCreateInput, 'tenantId' | 'role' | 'status'>,
    now: Date,
  ): Promise<User> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const created = await tx.tenant.create({
            data: {
              name: tenant.name,
              slug: slugify(tenant.name),
              ...(tenant.country && { country: tenant.country, countryUpdatedAt: now }),
              subscription: {
                create: {
                  plan: SubscriptionPlan.FREE,
                  status: SubscriptionStatus.TRIALING,
                  currentPeriodStart: now,
                  currentPeriodEnd: new Date(now.getTime() + TRIAL_DAYS * 86_400_000),
                },
              },
            },
          });
          return tx.user.create({
            data: {
              ...owner,
              tenantId: created.id,
              role: UserRole.OWNER,
              status: UserStatus.ACTIVE,
            },
          });
        });
      } catch (e) {
        const targets = uniqueViolationTargets(e);
        if (targets && targetsField(targets, 'Tenant', 'slug') && attempt < SLUG_MAX_ATTEMPTS) {
          continue;
        }
        throw e;
      }
    }
  }

  async login(dto: LoginDto, ip: string): Promise<TokenPair> {
    const email = dto.email.toLowerCase();

    // Uniform failure to avoid user-enumeration.
    const invalid = new UnauthorizedException('Invalid credentials');

    // Verrou par IP, AVANT le lookup et argon2 : bride le brute-force d'une IP
    // et supprime le vecteur d'épuisement CPU. Keyé par IP (et non par e-mail)
    // pour qu'un tiers ne puisse PAS verrouiller le compte de la victime.
    if (await this.loginThrottle.isIpLocked(ip)) throw invalid;

    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user || user.status !== UserStatus.ACTIVE) {
      // Still spend time hashing to reduce timing signal.
      await argon2
        .hash(dto.password, ARGON)
        .catch(logAndContinue(this.logger, 'Dummy hash (anti-timing)'));
      await this.loginThrottle.recordIpFailure(ip);
      throw invalid;
    }

    const ok = await argon2.verify(user.passwordHash, dto.password);
    if (!ok) {
      await this.loginThrottle.recordIpFailure(ip);
      throw invalid;
    }
    // Mot de passe VALIDE : l'étape MFA utilise le verrou par compte (anti
    // brute-force du code TOTP), inarmable par un tiers sans le mot de passe.
    await this.assertMfaWithThrottle(user, dto.totpCode);
    await this.loginThrottle.resetIp(ip);

    // Le back-office affiche la dernière connexion pour distinguer un compte
    // abandonné d'un compte actif. Sans await bloquant sur l'échec : ne pas
    // savoir horodater ne doit pas empêcher quelqu'un de se connecter.
    await this.prisma.user
      .update({ where: { id: user.id }, data: { lastLoginAt: new Date() } })
      .catch(logAndContinue(this.logger, 'lastLoginAt update'));

    // Backfill : les comptes créés avant la vérification d'e-mail ont
    // emailVerifiedAt null et ne reçoivent jamais de code (émis seulement à
    // l'inscription). On en émet un à la connexion pour les faire converger ;
    // issueEmailVerification est lui-même plafonné par heure, donc une
    // reconnexion répétée ne spamme pas. Best-effort, hors du chemin de login.
    if (user.emailVerifiedAt === null) {
      void this.issueEmailVerification(email).catch(
        logAndContinue(this.logger, 'Email verification backfill'),
      );
    }

    return this.tokens.issueTokens({
      id: user.id,
      tenantId: user.tenantId,
      role: user.role,
    });
  }

  async me(userId: string, tenantId: string) {
    const [user, tenant, subscription] = await Promise.all([
      this.prisma.user.findFirst({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          name: true,
          country: true,
          role: true,
          status: true,
          notificationsEnabled: true,
          hasPassword: true,
          googleId: true,
          termsVersion: true,
          privacyVersion: true,
          regulatoryAttestationVersion: true,
          emailVerifiedAt: true,
        },
      }),
      this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          country: true,
          lastCountryReminderAt: true,
          remoteAccessAcceptedAt: true,
          remoteAccessVersion: true,
        },
      }),
      this.prisma.subscription.findUnique({
        where: { tenantId },
        select: { plan: true, status: true, currentPeriodEnd: true },
      }),
    ]);
    if (!user || !tenant) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_ACCOUNT_NOT_FOUND, 'Compte introuvable. Reconnectez-vous.');
    // L'app dessine ses cadenas à partir de ceci ; le serveur les applique.
    const entitlement =
      user.role === 'SUPER_ADMIN'
        ? { tier: 'PRO' as const, localAllowed: true, remoteAllowed: true, endsAt: null, daysLeft: null, tierKey: null, routerLimit: null, userLimit: null, cloudBackup: true, a4Printing: true, prioritySupport: true, routerLinking: true, onlineTicketSales: true }
        : await this.subscriptions.getEntitlement(tenantId);
    const { emailVerifiedAt, ...userRest } = user;
    return {
      user: { ...userRest, emailVerified: emailVerifiedAt !== null },
      tenant,
      subscription,
      entitlement,
      legal: LEGAL_VERSIONS,
    };
  }

  async acceptLegal(userId: string, dto: AcceptLegalDto): Promise<{ accepted: true }> {
    assertCurrentLegalVersions(dto);
    await this.prisma.user.update({
      where: { id: userId },
      data: legalAcceptanceData(new Date(), dto.regulatoryAttestation === true),
    });
    return { accepted: true };
  }

  async updateProfile(userId: string, tenantId: string, dto: UpdateProfileDto) {
    const data: Prisma.UserUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.country !== undefined) data.country = dto.country;

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data });
      if (dto.country !== undefined) {
        await tx.tenant.update({
          where: { id: tenantId },
          data: { country: dto.country, countryUpdatedAt: now },
        });
      }
    });
    const user = await this.prisma.user.findFirst({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        country: true,
        role: true,
        status: true,
        notificationsEnabled: true,
        hasPassword: true,
        googleId: true,
      },
    });
    return user;
  }

  async dismissCountryReminder(tenantId: string) {
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { lastCountryReminderAt: new Date() },
    });
    return { dismissed: true };
  }

  async changePassword(userId: string, dto: ChangePasswordDto): Promise<void> {
    const user = await this.prisma.user.findFirst({ where: { id: userId } });
    if (!user) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_ACCOUNT_NOT_FOUND, 'Compte introuvable. Reconnectez-vous.');
    if (!user.hasPassword) {
      throw new BusinessException(
        HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_UNSUPPORTED_METHOD,
        'Compte OAuth — utilisez « Définir un mot de passe » à la place.',
      );
    }

    const ok = await argon2.verify(user.passwordHash, dto.currentPassword);
    if (!ok) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_WRONG_PASSWORD, 'Mot de passe actuel incorrect');

    const passwordHash = await argon2.hash(dto.newPassword, ARGON);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });
    await this.prisma.refreshToken.updateMany({
      where: { userId, revoked: false },
      data: { revoked: true },
    });    this.tokens.recordSessionEvent('PASSWORD_CHANGED', userId, 'change_password');
  }

  /** Ré-authentification légère : vérifie le mot de passe sans créer de session. */
  async verifyPassword(userId: string, password: string): Promise<{ ok: true }> {
    const user = await this.prisma.user.findFirst({ where: { id: userId } });
    if (!user) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_ACCOUNT_NOT_FOUND, 'Compte introuvable. Reconnectez-vous.');
    if (!user.hasPassword) {
      throw new BusinessException(
        HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_UNSUPPORTED_METHOD,
        'Compte OAuth — définissez d’abord un mot de passe.',
      );
    }
    const ok = await argon2.verify(user.passwordHash, password);
    if (!ok) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_WRONG_PASSWORD, 'Mot de passe incorrect');
    return { ok: true };
  }

  /**
   * Demande de changement d'e-mail (self-serve). Ré-authentification par mot de
   * passe (+ MFA si activée) : l'ancienne adresse peut être inaccessible, la
   * preuve d'identité ne doit donc PAS en dépendre. Le code n'est envoyé qu'à la
   * NOUVELLE adresse. Rien n'est modifié ici tant que le code n'est pas confirmé.
   */
  async requestEmailChange(
    userId: string,
    dto: RequestEmailChangeDto,
  ): Promise<{ sent: true }> {
    const user = await this.prisma.user.findFirst({ where: { id: userId } });
    if (!user) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_ACCOUNT_NOT_FOUND, 'Compte introuvable. Reconnectez-vous.');
    if (!user.hasPassword) {
      throw new BusinessException(
        HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_UNSUPPORTED_METHOD,
        'Compte OAuth — définissez d’abord un mot de passe pour pouvoir changer d’adresse.',
      );
    }

    const ok = await argon2.verify(user.passwordHash, dto.password);
    if (!ok) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_WRONG_PASSWORD, 'Mot de passe incorrect');

    if (user.totpEnabledAt) {
      await this.assertMfaWithThrottle(user, dto.totpCode);
    }

    const newEmail = dto.newEmail.toLowerCase();
    if (newEmail === user.email.toLowerCase()) {
      throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.AUTH_EMAIL_TAKEN, 'Cette adresse est déjà la vôtre.');
    }
    const taken = await this.prisma.user.findUnique({ where: { email: newEmail }, select: { id: true } });
    if (taken) throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.AUTH_EMAIL_TAKEN, 'Cette adresse e-mail est déjà utilisée.');

    // Plafond d'envois par heure (par utilisateur), indépendant de l'IP. Au-delà,
    // on ne lève pas d'erreur (pas d'oracle d'abus) : succès générique sans envoi.
    const oneHourAgo = new Date(Date.now() - 3_600_000);
    const recentCount = await this.prisma.emailChangeCode.count({
      where: { userId, createdAt: { gte: oneHourAgo } },
    });
    if (recentCount >= EMAIL_CHANGE_MAX_REQUESTS_PER_HOUR) return { sent: true };

    const code = Array.from({ length: 6 }, () => randomInt(0, 10).toString()).join('');
    const codeHash = createHash('sha256').update(code).digest('hex');

    await this.prisma.emailChangeCode.create({
      data: {
        userId,
        newEmail,
        codeHash,
        expiresAt: new Date(Date.now() + EMAIL_CHANGE_CODE_EXPIRY_MINUTES * 60_000),
      },
    });

    this.mail
      .sendEmailChange(newEmail, code, EMAIL_CHANGE_CODE_EXPIRY_MINUTES)
      .catch(logAndContinue(this.logger, 'Email change mail'));

    return { sent: true };
  }

  /**
   * Confirme le changement : valide le code (lié à l'utilisateur), permute
   * l'adresse, marque le nouvel e-mail vérifié, révoque TOUTES les sessions
   * (re-login obligatoire après un changement d'identité) et alerte l'ancienne
   * adresse. Idempotence d'unicité re-vérifiée pour couvrir une course.
   */
  async confirmEmailChange(
    userId: string,
    dto: ConfirmEmailChangeDto,
  ): Promise<{ changed: true; email: string }> {
    const codeHash = createHash('sha256').update(dto.code).digest('hex');
    const b = Buffer.from(codeHash, 'hex');

    // Plusieurs demandes peuvent être en attente (jusqu'à 5/h) : on cherche le
    // code qui correspond parmi toutes, pas seulement la plus récente, sinon un
    // code valide d'une demande antérieure serait rejeté à tort.
    const pending = await this.prisma.emailChangeCode.findMany({
      where: { userId, used: false, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });

    const generic = new UnauthorizedException('Code invalide ou expiré.');
    if (pending.length === 0) throw generic;

    const record = pending.find((r) => {
      const a = Buffer.from(r.codeHash, 'hex');
      return a.length === b.length && timingSafeEqual(a, b);
    });
    if (!record) {
      // Aucun code ne correspond : on brûle une tentative sur TOUTES les demandes
      // en attente, pas une seule, sinon N demandes offriraient 5×N essais. On
      // gate sur la demande la PLUS avancée (max des tentatives), pas la plus
      // récente : sinon redemander (nouvelle ligne attempts:0) entre deux essais
      // remettrait le compteur à zéro et rendrait le plafond contournable.
      const maxAttempts = Math.max(...pending.map((r) => r.attempts));
      const burned = maxAttempts + 1 >= EMAIL_CHANGE_MAX_CODE_GUESSES;
      await this.prisma.emailChangeCode.updateMany({
        where: { userId, used: false, expiresAt: { gt: new Date() } },
        data: { attempts: { increment: 1 }, ...(burned && { used: true }) },
      });
      throw generic;
    }

    const user = await this.prisma.user.findFirst({ where: { id: userId }, select: { email: true } });
    if (!user) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_ACCOUNT_NOT_FOUND, 'Compte introuvable. Reconnectez-vous.');

    // Course : l'adresse a pu être prise entre la demande et la confirmation.
    const conflict = await this.prisma.user.findUnique({ where: { email: record.newEmail }, select: { id: true } });
    if (conflict && conflict.id !== userId) {
      await this.prisma.emailChangeCode.update({ where: { id: record.id }, data: { used: true } });
      throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.AUTH_EMAIL_TAKEN, 'Cette adresse e-mail est désormais utilisée par un autre compte.');
    }

    const oldEmail = user.email;

    await this.prisma.$transaction([
      this.prisma.emailChangeCode.update({ where: { id: record.id }, data: { used: true } }),
      // Les autres demandes en attente pour ce compte deviennent caduques.
      this.prisma.emailChangeCode.updateMany({
        where: { userId, used: false },
        data: { used: true },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: { email: record.newEmail, emailVerifiedAt: new Date() },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
    ]);

    this.tokens.recordSessionEvent('EMAIL_CHANGED', userId, 'change_email');

    // Alerte l'ancienne adresse (best-effort) : si compromission, la victime est
    // prévenue. Boîte morte → l'échec d'envoi n'a aucune incidence.
    this.mail
      .sendEmailChangeNotice(oldEmail, maskEmail(record.newEmail))
      .catch(logAndContinue(this.logger, 'Email change notice'));

    return { changed: true, email: record.newEmail };
  }

  async setPassword(userId: string, dto: SetPasswordDto): Promise<void> {
    const user = await this.prisma.user.findFirst({ where: { id: userId } });
    if (!user) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_ACCOUNT_NOT_FOUND, 'Compte introuvable. Reconnectez-vous.');
    if (user.hasPassword) {
      throw new BusinessException(
        HttpStatus.CONFLICT, ErrorCode.AUTH_UNSUPPORTED_METHOD,
        'Un mot de passe existe déjà — utilisez « Changer le mot de passe ».',
      );
    }

    const passwordHash = await argon2.hash(dto.password, ARGON);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, hasPassword: true },
    });
  }

  refresh(refreshToken: string): Promise<TokenPair> {
    return this.tokens.rotate(refreshToken);
  }

  async logout(refreshToken: string): Promise<{ revoked: true }> {
    await this.tokens.revoke(refreshToken);
    return { revoked: true };
  }

  async updateNotifications(userId: string, dto: UpdateNotificationsDto) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { notificationsEnabled: dto.enabled },
    });
    return { notificationsEnabled: dto.enabled };
  }

  async registerPushToken(
    userId: string,
    token: string,
  ): Promise<{ registered: true }> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { pushToken: token },
    });
    return { registered: true };
  }

  async unregisterPushToken(userId: string): Promise<{ registered: false }> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { pushToken: null },
    });
    return { registered: false };
  }

  /**
   * L'e-mail n'est pas vérifié à l'inscription : un mot de passe posé avant le
   * premier login OAuth peut venir d'un tiers (pré-détournement). Lier l'identité
   * OAuth prouve la possession de l'e-mail → on neutralise ce mot de passe et
   * toutes les sessions existantes.
   */
  private async linkOAuthIdentity(
    userId: string,
    hadPassword: boolean,
    identity: { googleId: string } | { appleId: string },
  ): Promise<void> {
    if (!hadPassword) {
      await this.prisma.user.update({ where: { id: userId }, data: identity });
      return;
    }
    const passwordHash = await argon2.hash(randomBytes(32).toString('hex'), ARGON);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { ...identity, passwordHash, hasPassword: false },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
    ]);
  }

  async googleLogin(idToken: string, nonce?: string, totpCode?: string): Promise<TokenPair> {
    if (!this.googleClient) {
      throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_GOOGLE_NOT_CONFIGURED, 'Google OAuth non configuré.');
    }

    let ticket;
    try {
      ticket = await this.googleClient.verifyIdToken({
        idToken,
        audience: this.googleAudiences,
      });
    } catch {
      throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_GOOGLE_INVALID, 'Token Google invalide.');
    }

    const payload = ticket.getPayload();
    if (!payload) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_GOOGLE_INVALID, 'Token Google invalide.');

    if (nonce) {
      const expectedHash = createHash('sha256').update(nonce).digest('hex');
      if (payload.nonce !== expectedHash) {
        throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_NONCE_INVALID, 'Nonce OAuth invalide (replay potentiel).');
      }
    }

    if (payload.email_verified !== true) {
      throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_EMAIL_UNVERIFIED, 'Adresse e-mail Google non vérifiée.');
    }

    const googleId = payload.sub;
    const email = payload.email?.toLowerCase();
    if (!email) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_EMAIL_REQUIRED, 'E-mail Google requis.');

    // Lookup by googleId first (returning user), then by email (account linking).
    const byGoogleId = await this.prisma.user.findUnique({ where: { googleId } });
    const existing = byGoogleId ?? await this.prisma.user.findUnique({ where: { email } });

    if (existing) {
      return this.signInExistingOAuthUser(existing, { googleId }, email, totpCode);
    }

    const name = payload.name || email.split('@')[0];
    return this.createOAuthAccount(name, email, { googleId }, totpCode);
  }

  /**
   * Connexion OAuth d'un compte existant. `attestedEmail` est une adresse que
   * le fournisseur certifie vérifiée (Google : email_verified exigé ; Apple :
   * email_verified exigé dès qu'un e-mail est fourni) : si c'est celle du
   * compte, elle est marquée vérifiée.
   */
  private async signInExistingOAuthUser(
    existing: User,
    identity: { googleId: string } | { appleId: string },
    attestedEmail: string | undefined,
    totpCode: string | undefined,
  ): Promise<TokenPair> {
    if (existing.status !== UserStatus.ACTIVE) {
      throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_ACCOUNT_DISABLED, 'Compte désactivé.');
    }
    await this.assertMfaWithThrottle(existing, totpCode);
    const linked = 'googleId' in identity ? existing.googleId : existing.appleId;
    if (!linked) {
      await this.linkOAuthIdentity(existing.id, existing.hasPassword, identity);
    }
    const now = new Date();
    const verifiesEmail =
      attestedEmail !== undefined &&
      existing.emailVerifiedAt === null &&
      existing.email.toLowerCase() === attestedEmail;
    await this.prisma.user
      .update({
        where: { id: existing.id },
        data: { lastLoginAt: now, ...(verifiesEmail && { emailVerifiedAt: now }) },
      })
      .catch(logAndContinue(this.logger, 'lastLoginAt update'));
    return this.tokens.issueTokens({
      id: existing.id,
      tenantId: existing.tenantId,
      role: existing.role,
    });
  }

  /**
   * Création d'un compte OAuth. L'e-mail est attesté vérifié par le fournisseur
   * (voir signInExistingOAuthUser), d'où emailVerifiedAt posé d'emblée.
   * Course : deux premières connexions simultanées passent toutes deux la
   * lecture « compte inexistant » ; la perdante bute sur l'unicité
   * (e-mail / identifiant fournisseur) et se connecte au compte créé par la
   * gagnante au lieu de renvoyer une 500.
   */
  private async createOAuthAccount(
    name: string,
    email: string,
    identity: { googleId: string } | { appleId: string },
    totpCode: string | undefined,
  ): Promise<TokenPair> {
    const now = new Date();
    const placeholderHash = await argon2.hash(randomBytes(32).toString('hex'), ARGON);

    let user: User;
    try {
      user = await this.createTenantWithOwner(
        { name },
        {
          email,
          name,
          passwordHash: placeholderHash,
          hasPassword: false,
          emailVerifiedAt: now,
          ...identity,
        },
        now,
      );
    } catch (e) {
      if (!uniqueViolationTargets(e)) throw e;
      const winner =
        (await this.prisma.user.findUnique({ where: identity })) ??
        (await this.prisma.user.findUnique({ where: { email } }));
      if (!winner) throw e;
      return this.signInExistingOAuthUser(winner, identity, email, totpCode);
    }

    return this.tokens.issueTokens({
      id: user.id,
      tenantId: user.tenantId,
      role: user.role,
    });
  }

  async appleLogin(
    identityToken: string,
    nonce?: string,
    fullName?: string,
    totpCode?: string,
  ): Promise<TokenPair> {
    const clientId = this.config.get<string>('APPLE_CLIENT_ID');
    if (!clientId) {
      throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_APPLE_NOT_CONFIGURED, 'Apple Sign-In non configuré.');
    }

    let payload;
    try {
      payload = await appleSignin.verifyIdToken(identityToken, {
        audience: clientId,
        nonce: nonce
          ? createHash('sha256').update(nonce).digest('hex')
          : undefined,
        ignoreExpiration: false,
      });
    } catch {
      throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_APPLE_INVALID, 'Token Apple invalide.');
    }

    if (payload.email && payload.email_verified !== 'true' && payload.email_verified !== true) {
      throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_EMAIL_UNVERIFIED, 'Adresse e-mail Apple non vérifiée.');
    }

    const appleId = payload.sub;
    // Apple ne renvoie l'e-mail (réel ou relais privé) qu'au tout premier
    // login — un retour sans e-mail signifie forcément un compte existant.
    const email = payload.email?.toLowerCase();

    const byAppleId = await this.prisma.user.findUnique({ where: { appleId } });
    const existing =
      byAppleId ?? (email ? await this.prisma.user.findUnique({ where: { email } }) : null);

    if (existing) {
      return this.signInExistingOAuthUser(existing, { appleId }, email, totpCode);
    }

    if (!email) {
      throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_EMAIL_REQUIRED, 'E-mail Apple requis pour la création de compte.');
    }

    const name = fullName || email.split('@')[0];
    return this.createOAuthAccount(name, email, { appleId }, totpCode);
  }

  async requestPasswordReset(dto: RequestPasswordResetDto): Promise<void> {
    const email = dto.email.toLowerCase();

    const oneHourAgo = new Date(Date.now() - 3_600_000);
    const recentCount = await this.prisma.passwordResetCode.count({
      where: { email, createdAt: { gte: oneHourAgo } },
    });
    if (recentCount >= RESET_MAX_ATTEMPTS_PER_HOUR) return;

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.status !== 'ACTIVE') return;

    const code = Array.from({ length: 6 }, () => randomInt(0, 10).toString()).join('');
    const codeHash = createHash('sha256').update(code).digest('hex');

    await this.prisma.passwordResetCode.create({
      data: {
        email,
        codeHash,
        expiresAt: new Date(Date.now() + RESET_CODE_EXPIRY_MINUTES * 60_000),
      },
    });

    // Non attendu : le temps de réponse ne doit pas révéler l'existence du compte.
    this.mail
      .sendPasswordReset(email, code, RESET_CODE_EXPIRY_MINUTES)
      .catch(logAndContinue(this.logger, 'Password reset mail'));
  }

  async confirmPasswordReset(dto: ConfirmPasswordResetDto): Promise<void> {
    const email = dto.email.toLowerCase();
    const codeHash = createHash('sha256').update(dto.code).digest('hex');

    const record = await this.prisma.passwordResetCode.findFirst({
      where: { email, used: false, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });

    const generic = new UnauthorizedException('Code invalide ou expiré.');
    if (!record) throw generic;

    const a = Buffer.from(record.codeHash, 'hex');
    const b = Buffer.from(codeHash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      // Compteur par code : au-delà de N essais le code est brûlé, quelle que soit l'IP.
      const burned = record.attempts + 1 >= RESET_MAX_CODE_GUESSES;
      await this.prisma.passwordResetCode.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 }, ...(burned && { used: true }) },
      });
      throw generic;
    }

    const passwordHash = await argon2.hash(dto.newPassword, ARGON);

    await this.prisma.$transaction([
      this.prisma.passwordResetCode.update({
        where: { id: record.id },
        data: { used: true },
      }),
      this.prisma.user.update({
        where: { email },
        data: { passwordHash, hasPassword: true },
      }),
      this.prisma.refreshToken.updateMany({
        where: { user: { email }, revoked: false },
        data: { revoked: true },
      }),
    ]);
  }

  /**
   * Émet un code de vérification d'email (best-effort). Rate-limité par heure.
   * L'appelant est responsable de ne l'invoquer que pour un compte légitime.
   */
  private async issueEmailVerification(email: string): Promise<void> {
    const oneHourAgo = new Date(Date.now() - 3_600_000);
    const recentCount = await this.prisma.emailVerificationCode.count({
      where: { email, createdAt: { gte: oneHourAgo } },
    });
    if (recentCount >= VERIFY_MAX_ATTEMPTS_PER_HOUR) return;

    const code = Array.from({ length: 6 }, () => randomInt(0, 10).toString()).join('');
    const codeHash = createHash('sha256').update(code).digest('hex');

    await this.prisma.emailVerificationCode.create({
      data: {
        email,
        codeHash,
        expiresAt: new Date(Date.now() + VERIFY_CODE_EXPIRY_MINUTES * 60_000),
      },
    });

    // Non attendu : l'inscription/renvoi ne doit pas dépendre de l'envoi SMTP.
    this.mail
      .sendEmailVerification(email, code, VERIFY_CODE_EXPIRY_MINUTES)
      .catch(logAndContinue(this.logger, 'Email verification mail'));
  }

  /**
   * MFA TOTP sur les chemins OAuth (Google/Apple) avec le MÊME throttle par
   * compte que login() : le throttle IP seul est contournable en changeant
   * d'IP, ce qui laissait brute-forcer le code 6 chiffres via /auth/google.
   * Un compte sans MFA ne déclenche jamais recordFailure (assertLogin est un
   * no-op), donc pas de verrouillage abusif d'un login OAuth sans MFA.
   */
  private async assertMfaWithThrottle(
    user: { email: string; totpSecretEnc: string | null; totpEnabledAt: Date | null },
    totpCode?: string,
  ): Promise<void> {
    // Pas de MFA active : assertLogin est un no-op et AUCUN verrou n'est lu —
    // une connexion Google/Apple sans MFA n'est donc jamais bloquée par
    // l'activité du chemin mot de passe.
    if (!user.totpEnabledAt) {
      this.mfa.assertLogin(user, totpCode);
      return;
    }
    if (await this.loginThrottle.isMfaLocked(user.email)) {
      throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_MFA_INVALID, 'Code de vérification invalide.');
    }
    try {
      this.mfa.assertLogin(user, totpCode);
    } catch (err) {
      await this.loginThrottle.recordMfaFailure(user.email);
      throw err;
    }
    await this.loginThrottle.resetMfa(user.email);
  }

  async verifyEmail(dto: VerifyEmailDto): Promise<{ verified: true }> {
    const email = dto.email.toLowerCase();

    // Pas de court-circuit sur l'état « déjà vérifié » : cela constituait un
    // oracle d'énumération (200 avant vérification du code pour un compte
    // existant & vérifié, 401 sinon). On exige un code valide dans tous les
    // cas ; la ré-soumission d'un code valide par un compte déjà vérifié reste
    // idempotente (succès) car l'update emailVerifiedAt est lui-même idempotent.
    const codeHash = createHash('sha256').update(dto.code).digest('hex');

    const record = await this.prisma.emailVerificationCode.findFirst({
      where: { email, used: false, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });

    const generic = new UnauthorizedException('Code invalide ou expiré.');
    if (!record) throw generic;

    const a = Buffer.from(record.codeHash, 'hex');
    const b = Buffer.from(codeHash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      // Compteur par code : au-delà de N essais le code est brûlé, quelle que soit l'IP.
      const burned = record.attempts + 1 >= VERIFY_MAX_CODE_GUESSES;
      await this.prisma.emailVerificationCode.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 }, ...(burned && { used: true }) },
      });
      throw generic;
    }

    await this.prisma.$transaction([
      this.prisma.emailVerificationCode.update({
        where: { id: record.id },
        data: { used: true },
      }),
      this.prisma.user.update({
        where: { email },
        data: { emailVerifiedAt: new Date() },
      }),
    ]);
    return { verified: true };
  }

  async resendEmailVerification(dto: ResendVerificationDto): Promise<void> {
    const email = dto.email.toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { status: true, emailVerifiedAt: true },
    });
    // Réponse indifférenciée : ne révèle pas l'existence ni l'état du compte.
    if (!user || user.status !== 'ACTIVE' || user.emailVerifiedAt) return;
    await this.issueEmailVerification(email);
  }

  async revokeAllSessions(userId: string): Promise<{ revoked: true }> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revoked: false },
      data: { revoked: true },
    });
    this.tokens.recordSessionEvent('LOGOUT_ALL_SESSIONS', userId, 'user_logout_all');
    return { revoked: true };
  }

  async deleteAccount(userId: string, dto: DeleteAccountDto): Promise<void> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId },
      include: { verifierAssignment: { select: { routerId: true } } },
    });
    if (!user) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_ACCOUNT_NOT_FOUND, 'Compte introuvable. Reconnectez-vous.');
    // Le compte plateforme porte le tenant d'administration : une purge
    // self-service le détruirait. Même règle que le back-office.
    if (user.role === UserRole.SUPER_ADMIN) {
      throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ADMIN_SELF_DELETE, 'Un compte administrateur de la plateforme ne peut pas être supprimé depuis l’application.');
    }

    if (user.hasPassword) {
      if (!dto.password) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_PASSWORD_REQUIRED, 'Mot de passe requis.');
      const ok = await argon2.verify(user.passwordHash, dto.password);
      if (!ok) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_WRONG_PASSWORD, 'Mot de passe incorrect');
    } else if (dto.googleIdToken) {
      if (!this.googleClient) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_GOOGLE_NOT_CONFIGURED, 'Google OAuth non configuré.');
      try {
        const ticket = await this.googleClient.verifyIdToken({
          idToken: dto.googleIdToken,
          audience: this.googleAudiences,
        });
        const payload = ticket.getPayload();
        if (payload?.sub !== user.googleId) {
          throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_GOOGLE_WRONG_ACCOUNT, 'Compte Google incorrect.');
        }
      } catch (e) {
        if (e instanceof BusinessException) throw e;
        throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_GOOGLE_INVALID, 'Token Google invalide.');
      }
    } else if (dto.appleIdentityToken && dto.appleNonce) {
      const clientId = this.config.get<string>('APPLE_CLIENT_ID');
      if (!clientId) throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_APPLE_NOT_CONFIGURED, 'Apple Sign-In non configuré.');
      let sub: string;
      try {
        ({ sub } = await appleSignin.verifyIdToken(dto.appleIdentityToken, {
          audience: clientId,
          // Nonce obligatoire ici : un jeton Apple volé ne doit pas suffire à supprimer un compte.
          nonce: createHash('sha256').update(dto.appleNonce).digest('hex'),
          ignoreExpiration: false,
        }));
      } catch {
        throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_APPLE_INVALID, 'Token Apple invalide.');
      }
      if (!user.appleId || sub !== user.appleId) {
        throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_APPLE_INVALID, 'Compte Apple incorrect.');
      }
    } else {
      throw new BusinessException(
        HttpStatus.UNAUTHORIZED, ErrorCode.AUTH_UNSUPPORTED_METHOD,
        'Vérification requise pour supprimer le compte.',
      );
    }

    // Même contrat que requestEmailChange : la ré-authentification ne suffit
    // pas quand la MFA est activée (mot de passe ou jeton OAuth volé).
    if (user.totpEnabledAt) {
      await this.assertMfaWithThrottle(user, dto.totpCode);
    }

    // Tout utilisateur non supprimé (actif ou suspendu) garde le tenant en vie.
    const others = await this.prisma.user.count({
      where: { tenantId: user.tenantId, id: { not: userId }, status: { not: UserStatus.DELETED } },
    });
    // Sans propriétaire plus personne ne peut gérer l'autorisation d'accès distant.
    if (user.role === UserRole.OWNER && others > 0) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.OWNER_TRANSFER_REQUIRED,
        // Pas d'endpoint de transfert de propriété : seuls les vendeurs peuvent
        // être ajoutés à un compte, et le propriétaire peut les supprimer.
        'Des utilisateurs (vendeurs) sont encore rattachés à ce compte : supprimez-les depuis l’écran Vendeurs, puis supprimez le compte.',
      );
    }

    // Dernier utilisateur : le compte entier est supprimé DÉFINITIVEMENT
    // (toutes ses données purgées, slug et e-mails libérés) afin qu'un retour
    // reparte de zéro. La purge coupe aussi l'accès WireGuard des routeurs.
    if (others === 0) {
      await this.tenantPurge.purgeTenant(user.tenantId);
      await this.revokeAccessTokens(userId);
      return;
    }

    // D'autres utilisateurs restent : on ne supprime que ce compte-ci. Ses
    // données personnelles sont anonymisées à J+30 (ComplianceCron).
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      // Comme la suppression d'un vendeur par le propriétaire
      // (ticket-verifiers.service softDelete) : FK RESTRICT, et une affectation
      // laissée sur un compte supprimé pointerait encore vers un routeur.
      if (user.verifierAssignment) {
        await tx.ticketVerifierAssignment.delete({ where: { userId } });
      }
      await tx.user.update({
        where: { id: userId },
        data: { status: UserStatus.DELETED, deletedAt: now },
      });
      await tx.refreshToken.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      });
    });
    await this.revokeAccessTokens(userId);
    await this.events.emit({
      action: AuditAction.DELETE,
      entityType: 'User',
      entityId: userId,
      outcome: 'SUCCESS',
      metadata: {
        kind: 'ACCOUNT_SELF_DELETED',
        role: user.role,
        hadAssignmentOnRouterId: user.verifierAssignment?.routerId ?? null,
      },
      tenantId: user.tenantId,
      userId,
    });
  }

  /**
   * Les refresh tokens sont révoqués en base ; les access tokens déjà émis
   * (JWT sans état) sont refusés par JwtAuthGuard jusqu'à leur expiration.
   * Best-effort : la suppression est déjà effective, un échec Redis laisse
   * seulement le jeton courant vivre jusqu'à JWT_ACCESS_TTL.
   */
  private async revokeAccessTokens(userId: string): Promise<void> {
    const ttl = this.config.get<number>('JWT_ACCESS_TTL') ?? 900;
    await revokeUserAccess(this.redis, userId, ttl).catch(
      logAndContinue(this.logger, 'Access token revocation'),
    );
  }
}
