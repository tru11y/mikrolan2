import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditAction, ManagementMode, Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { getTenantContext } from '../../common/context/tenant-context';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import {
  defaultHtmlDirectoryFor,
  deployLoginPage,
  restoreLoginPage,
} from '../../common/routeros/hotspot.ops';
import type { AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';
import { EventLogService } from '../events/event-log.service';
import { RemoteRouterService } from '../remote-access/remote-router.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import type { DeployLoginPageDto, PreviewLoginPageQueryDto } from './dto/hotspot.schemas';
import {
  LOGIN_PAGE_TEMPLATES,
  loginPageLabel,
  renderLoginPage,
  renderLoginPagePreview,
  type LoginPageFile,
  type LoginPageTemplateId,
} from './login-page.templates';

/** Le routeur vient chercher sa page dans la foulée : au-delà, le lien ne sert plus à rien. */
const PENDING_TTL_MS = 2 * 60_000;
/** Le téléchargement par le routeur passe par sa propre connexion internet. */
const DEPLOY_TIMEOUT_MS = 30_000;

/** Ce qui est en service sur le routeur, tel que rangé dans `Router.loginPage`. */
const loginPageStateSchema = z.object({
  template: z.enum(LOGIN_PAGE_TEMPLATES),
  title: z.string(),
  server: z.string(),
  directory: z.string(),
  /** Dossier de pages en service avant nous : c'est là que « revenir » ramène. */
  previousDirectory: z.string(),
  withPayButton: z.boolean(),
  deployedAt: z.string(),
});
type LoginPageState = z.infer<typeof loginPageStateSchema>;

export interface LoginPageStatus {
  templates: { id: LoginPageTemplateId; label: string }[];
  current: { template: LoginPageTemplateId; title: string; deployedAt: string } | null;
  /** Le bouton « Payer ici » sera présent à la prochaine publication. */
  payButton: boolean;
  /** La page en service ne reflète plus l'état du portail : à republier. */
  outdated: boolean;
}

const TEMPLATES = LOGIN_PAGE_TEMPLATES.map((id) => ({ id, label: loginPageLabel(id) }));

@Injectable()
export class LoginPageService {
  /** Fichiers rendus en attente de téléchargement par leur routeur, par jeton éphémère. */
  private readonly pending = new Map<string, { files: Map<string, string>; expiresAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly remote: RemoteRouterService,
    private readonly subscriptions: SubscriptionsService,
    private readonly eventLog: EventLogService,
  ) {}

  async status(routerId: string): Promise<LoginPageStatus> {
    const { tenantId } = this.context();
    const router = await this.findRouter(tenantId, routerId);
    const state = this.readState(router.loginPage);
    const payButton = this.payUrl(router.portalToken) !== null;
    return {
      templates: TEMPLATES,
      current: state
        ? { template: state.template, title: state.title, deployedAt: state.deployedAt }
        : null,
      payButton,
      outdated: state !== null && state.withPayButton !== payButton,
    };
  }

  /** Aperçu fidèle : le même rendu que celui envoyé au routeur, variables RouterOS neutralisées. */
  async preview(routerId: string, query: PreviewLoginPageQueryDto): Promise<{ html: string }> {
    const { tenantId } = this.context();
    const router = await this.findRouter(tenantId, routerId);
    return {
      html: renderLoginPagePreview({
        template: query.template,
        hotspotName: query.title ?? router.tenant.name,
        payUrl: this.payUrl(router.portalToken),
      }),
    };
  }

  async deploy(routerId: string, dto: DeployLoginPageDto): Promise<LoginPageStatus> {
    const { tenantId, userId } = this.context();
    await this.subscriptions.assertOnlineTicketSales(tenantId);
    const baseUrl = this.baseUrl();
    if (!baseUrl) {
      throw new BusinessException(
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCode.PORTAL_UNAVAILABLE,
        "La publication de la page de connexion n'est pas disponible pour le moment.",
      );
    }
    const router = await this.findRouter(tenantId, routerId);
    this.assertRemote(router.mode);

    const title = dto.title ?? router.tenant.name;
    const payUrl = this.payUrl(router.portalToken);
    const files = renderLoginPage({ template: dto.template, hotspotName: title, payUrl });
    const token = this.hold(files);
    let deployed;
    try {
      deployed = await this.remote.run(
        routerId,
        (client) =>
          deployLoginPage(client, {
            serverName: dto.server,
            files: files.map((file) => ({
              ...file,
              url: `${baseUrl}/public/login-pages/${token}/${file.name}`,
            })),
            walledGardenHosts: payUrl ? this.paymentHosts(baseUrl) : [],
          }),
        { timeoutMs: DEPLOY_TIMEOUT_MS },
      );
    } finally {
      this.pending.delete(token);
    }

    const previous = this.readState(router.loginPage);
    const state: LoginPageState = {
      template: dto.template,
      title,
      server: dto.server,
      directory: deployed.directory,
      // Le routeur fait foi : s'il était ailleurs que chez nous, c'est là qu'il faut pouvoir revenir.
      previousDirectory:
        deployed.previousDirectory ??
        previous?.previousDirectory ??
        defaultHtmlDirectoryFor(deployed.directory),
      withPayButton: payUrl !== null,
      deployedAt: new Date().toISOString(),
    };
    await this.prisma.router.updateMany({
      where: { id: routerId, tenantId },
      data: { loginPage: state },
    });
    await this.eventLog.success(
      AuditAction.UPDATE,
      'Router',
      routerId,
      { feature: 'login-page', template: dto.template },
      { tenantId, userId },
    );
    return this.status(routerId);
  }

  /** Revient à la page que le routeur servait avant mikrolan. */
  async restore(routerId: string): Promise<void> {
    const { tenantId, userId } = this.context();
    const router = await this.findRouter(tenantId, routerId);
    const state = this.readState(router.loginPage);
    if (!state) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.LOGIN_PAGE_NOT_DEPLOYED,
        "Ce routeur utilise déjà sa page de connexion d'origine.",
      );
    }
    this.assertRemote(router.mode);
    await this.remote.run(routerId, (client) =>
      restoreLoginPage(client, {
        serverName: state.server,
        previousDirectory: state.previousDirectory,
      }),
    );
    await this.prisma.router.updateMany({
      where: { id: routerId, tenantId },
      data: { loginPage: Prisma.DbNull },
    });
    await this.eventLog.success(
      AuditAction.REVOKE,
      'Router',
      routerId,
      { feature: 'login-page' },
      { tenantId, userId },
    );
  }

  /** Remet un fichier à son routeur, une seule fois. */
  take(token: string, name: string): string | null {
    const entry = this.pending.get(token);
    if (!entry || entry.expiresAt <= Date.now()) return null;
    const content = entry.files.get(name);
    entry.files.delete(name);
    return content ?? null;
  }

  private hold(files: LoginPageFile[]): string {
    const now = Date.now();
    for (const [key, entry] of this.pending) {
      if (entry.expiresAt <= now) this.pending.delete(key);
    }
    const token = randomBytes(24).toString('base64url');
    this.pending.set(token, {
      files: new Map(files.map((file) => [file.name, file.content])),
      expiresAt: now + PENDING_TTL_MS,
    });
    return token;
  }

  private baseUrl(): string {
    return this.config.get('PORTAL_BASE_URL', { infer: true });
  }

  private payUrl(portalToken: string | null): string | null {
    const baseUrl = this.baseUrl();
    return portalToken && baseUrl ? `${baseUrl}/p/${portalToken}` : null;
  }

  private paymentHosts(baseUrl: string): string[] {
    const extra: string[] = this.config.get('PORTAL_WALLED_GARDEN_HOSTS', { infer: true });
    return [...new Set([new URL(baseUrl).hostname, ...extra])];
  }

  /** Un état illisible (format ancien, saisie manuelle) vaut « rien en service ». */
  private readState(raw: Prisma.JsonValue | null): LoginPageState | null {
    const parsed = loginPageStateSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  private context(): { tenantId: string; userId: string } {
    const ctx = getTenantContext();
    if (!ctx) {
      throw new BusinessException(
        HttpStatus.UNAUTHORIZED,
        ErrorCode.TENANT_CONTEXT_MISSING,
        'Session invalide.',
      );
    }
    return ctx;
  }

  private assertRemote(mode: ManagementMode): void {
    if (mode !== ManagementMode.REMOTE) {
      throw new BusinessException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.ROUTER_CREDS_MISSING,
        "La page de connexion se publie à distance : activez d'abord l'accès distant de ce routeur.",
      );
    }
  }

  private async findRouter(tenantId: string, routerId: string) {
    const router = await this.prisma.router.findFirst({
      where: { id: routerId, tenantId, deletedAt: null },
      select: {
        mode: true,
        portalToken: true,
        loginPage: true,
        tenant: { select: { name: true } },
      },
    });
    if (!router) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.ROUTER_NOT_FOUND,
        'Routeur introuvable — il a peut-être été supprimé.',
      );
    }
    return router;
  }
}
