import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { TenantContext } from '../context/tenant-context';
import { BusinessException } from '../exceptions/business.exception';
import { ErrorCode } from '../error-codes';

/**
 * Refuse l'accès (403 EMAIL_NOT_VERIFIED) tant que l'utilisateur courant n'a
 * pas vérifié son e-mail (User.emailVerifiedAt === null). À poser uniquement
 * sur les actions sensibles ; jamais sur le login/signup/verify/resend ni les
 * lectures, pour ne pas casser l'onboarding. Tourne après le JwtAuthGuard
 * global, donc req.user est déjà renseigné.
 */
@Injectable()
export class EmailVerifiedGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<{ user?: TenantContext }>();
    const user = req.user;
    if (!user) {
      throw new ForbiddenException('Session invalide, reconnectez-vous.');
    }

    const record = await this.prisma.user.findUnique({
      where: { id: user.userId },
      select: { emailVerifiedAt: true },
    });

    if (!record || record.emailVerifiedAt === null) {
      throw new BusinessException(
        HttpStatus.FORBIDDEN,
        ErrorCode.EMAIL_NOT_VERIFIED,
        'Vérifiez votre adresse e-mail pour effectuer cette action.',
      );
    }

    return true;
  }
}
