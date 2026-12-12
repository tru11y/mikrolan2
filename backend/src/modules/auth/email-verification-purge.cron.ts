import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Purge des codes de vérification email (`EmailVerificationCode`).
 *
 * Ces codes (double opt-in email) restent en base après usage (`used = true`)
 * ou expiration (`expiresAt` dépassé) et s'accumulent indéfiniment. Ce cron
 * quotidien les supprime, en gardant une courte fenêtre de grâce
 * (`EMAIL_VERIFICATION_CODE_RETENTION_HOURS`, défaut 24h) pour le debug :
 *   - les codes expirés sont supprimés quand `expiresAt < now - grâce` ;
 *   - les codes consommés quand `used = true` et `createdAt < now - grâce`
 *     (le modèle n'a pas de `consumedAt`, `createdAt` sert d'approximation).
 */
@Injectable()
export class EmailVerificationPurgeCron {
  private readonly logger = new Logger(EmailVerificationPurgeCron.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron('30 4 * * *')
  async purgeStaleCodes(): Promise<void> {
    const graceHours = this.graceHours();
    const cutoff = new Date(Date.now() - graceHours * 60 * 60 * 1000);

    const where: Prisma.EmailVerificationCodeWhereInput = {
      OR: [{ expiresAt: { lt: cutoff } }, { used: true, createdAt: { lt: cutoff } }],
    };

    const changeWhere: Prisma.EmailChangeCodeWhereInput = {
      OR: [{ expiresAt: { lt: cutoff } }, { used: true, createdAt: { lt: cutoff } }],
    };

    try {
      const { count } = await this.prisma.emailVerificationCode.deleteMany({ where });
      const { count: changeCount } = await this.prisma.emailChangeCode.deleteMany({ where: changeWhere });
      this.logger.log(
        `Purge codes email: ${count} vérification + ${changeCount} changement supprimé(s) (expirés ou consommés, grâce ${graceHours}h)`,
      );
    } catch (err) {
      this.logger.error(
        `Purge codes vérification email échouée: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private graceHours(): number {
    const raw = Number(process.env.EMAIL_VERIFICATION_CODE_RETENTION_HOURS);
    return Number.isFinite(raw) && raw >= 0 ? raw : 24;
  }
}
