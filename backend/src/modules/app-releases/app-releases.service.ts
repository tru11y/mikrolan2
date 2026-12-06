import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { AuditAction, Prisma, type AppRelease } from '@prisma/client';
import { TenantContext } from '../../common/context/tenant-context';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { PrismaService } from '../../prisma/prisma.service';
import { EventLogService } from '../events/event-log.service';
import {
  APK_CONTENT_TYPE,
  ReleaseStorageService,
  ReleaseStorageUnavailableError,
} from './release-storage.service';
import type {
  CreateReleaseDto,
  ListReleasesQueryDto,
  UploadUrlDto,
} from './dto/app-release.schemas';

/** Nom proposé au téléchargement : lisible (« mikrolan-1.1.6.apk »), sans le suffixe aléatoire de la clé. */
export function apkFileName(versionName: string): string {
  return `mikrolan-${versionName}.apk`;
}

export interface ReleaseView {
  id: string;
  versionName: string;
  versionCode: number;
  minVersionCode: number;
  /** Plancher réellement appliqué : versionCode si la release est obligatoire. */
  effectiveMinVersionCode: number;
  releaseNotes: string;
  fileSize: number;
  storageKey: string;
  sha256: string | null;
  isActive: boolean;
  isRequired: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  createdById: string;
  createdByEmail: string | null;
}

export interface UploadTarget {
  storageKey: string;
  uploadUrl: string;
  headers: Record<string, string>;
}

export interface ReleasePage {
  items: ReleaseView[];
  nextCursor: string | null;
}

/** Vue tenant : jamais de storageKey ni de createdById. */
export interface TenantReleaseView {
  id: string;
  versionName: string;
  versionCode: number;
  /** Version minimale tolérée (versionCode si la release est obligatoire). */
  minVersionCode: number;
  releaseNotes: string;
  fileSize: number;
  sha256: string | null;
  publishedAt: Date;
  isActive: boolean;
  isRequired: boolean;
}

export const HISTORY_SIZE = 5;

export function toTenantView(r: AppRelease): TenantReleaseView {
  return {
    id: r.id,
    versionName: r.versionName,
    versionCode: r.versionCode,
    minVersionCode: r.isRequired ? r.versionCode : r.minVersionCode,
    releaseNotes: r.releaseNotes,
    fileSize: r.fileSize,
    sha256: r.sha256,
    publishedAt: r.createdAt,
    isActive: r.isActive,
    isRequired: r.isRequired,
  };
}

type ReleaseRow = AppRelease & { createdBy?: { email: string } | null };

export function toView(r: ReleaseRow): ReleaseView {
  return {
    id: r.id,
    versionName: r.versionName,
    versionCode: r.versionCode,
    minVersionCode: r.minVersionCode,
    effectiveMinVersionCode: r.isRequired ? r.versionCode : r.minVersionCode,
    releaseNotes: r.releaseNotes,
    fileSize: r.fileSize,
    storageKey: r.storageKey,
    sha256: r.sha256,
    isActive: r.isActive,
    isRequired: r.isRequired,
    archivedAt: r.archivedAt,
    createdAt: r.createdAt,
    createdById: r.createdById,
    createdByEmail: r.createdBy?.email ?? null,
  };
}

// Clé du verrou advisory des transitions d'état des releases (arbitraire, unique au module).
const STATE_LOCK_KEY = 7_410_001;

@Injectable()
export class AppReleasesService {
  private readonly logger = new Logger(AppReleasesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ReleaseStorageService,
    private readonly eventLog: EventLogService,
  ) {}

  async create(dto: CreateReleaseDto, actor: TenantContext): Promise<ReleaseView> {
    const existing = await this.prisma.appRelease.findUnique({
      where: { versionCode: dto.versionCode },
      select: { id: true },
    });
    if (existing) throw this.versionExists(dto.versionCode);

    const size = await this.headSize(dto.storageKey);
    if (size === null) {
      throw new BusinessException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.RELEASE_FILE_MISSING,
        'Fichier APK introuvable dans le stockage',
      );
    }
    if (size !== dto.fileSize) {
      throw new BusinessException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.RELEASE_FILE_SIZE_MISMATCH,
        'La taille déclarée ne correspond pas au fichier stocké',
        { declared: dto.fileSize, stored: size },
      );
    }

    // Empreinte d'intégrité calculée côté serveur depuis l'objet réellement
    // stocké (autoritaire) : permet au client de vérifier l'APK au
    // téléchargement. Si le publieur a déclaré un sha256, on le recoupe pour
    // détecter une corruption entre son calcul local et S3.
    const sha256 = await this.storage.sha256(dto.storageKey);
    if (sha256 === null) {
      throw new BusinessException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.RELEASE_FILE_MISSING,
        'Fichier APK introuvable dans le stockage',
      );
    }
    if (dto.sha256 && dto.sha256 !== sha256) {
      throw new BusinessException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.RELEASE_SHA256_MISMATCH,
        'Le SHA-256 déclaré ne correspond pas au fichier stocké',
        { declared: dto.sha256, stored: sha256 },
      );
    }

    let row: AppRelease;
    try {
      row = await this.prisma.appRelease.create({
        data: { ...dto, sha256, createdById: actor.userId },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw this.versionExists(dto.versionCode);
      }
      throw err;
    }

    await this.audit(actor, AuditAction.CREATE, row.id, {
      versionName: row.versionName,
      versionCode: row.versionCode,
    });
    return toView(row);
  }

  /** URL signée de dépôt direct ; refuse d'emblée un versionCode déjà pris. */
  async createUploadTarget(dto: UploadUrlDto, actor: TenantContext): Promise<UploadTarget> {
    const existing = await this.prisma.appRelease.findUnique({
      where: { versionCode: dto.versionCode },
      select: { id: true },
    });
    if (existing) throw this.versionExists(dto.versionCode);

    const storageKey = `releases/android/mikrolan-${dto.versionCode}-${randomBytes(6).toString('hex')}.apk`;
    let uploadUrl: string;
    try {
      uploadUrl = await this.storage.presignUpload(storageKey, dto.fileSize);
    } catch (err) {
      if (err instanceof ReleaseStorageUnavailableError) {
        throw new BusinessException(
          HttpStatus.SERVICE_UNAVAILABLE,
          ErrorCode.RELEASE_STORAGE_UNAVAILABLE,
          'Stockage des APK indisponible',
        );
      }
      throw err;
    }
    await this.audit(actor, AuditAction.UPLOAD, storageKey, {
      versionCode: dto.versionCode,
      fileSize: dto.fileSize,
    });
    return { storageKey, uploadUrl, headers: { 'Content-Type': APK_CONTENT_TYPE } };
  }

  async list(query: ListReleasesQueryDto): Promise<ReleasePage> {
    const rows = await this.prisma.appRelease.findMany({
      where: query.includeArchived === 'true' ? {} : { archivedAt: null },
      include: { createdBy: { select: { email: true } } },
      orderBy: [{ versionCode: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    return {
      items: items.map(toView),
      nextCursor: hasMore ? items[items.length - 1].id : null,
    };
  }

  /** Release active + URL signée de courte durée (null si le stockage est indisponible). */
  async latest(): Promise<ReleaseView & { downloadUrl: string | null }> {
    const row = await this.prisma.appRelease.findFirst({
      where: { isActive: true, archivedAt: null },
      orderBy: [{ versionCode: 'desc' }, { id: 'desc' }],
    });
    if (!row) throw this.notFound();

    let downloadUrl: string | null = null;
    try {
      downloadUrl = await this.storage.presignDownload(row.storageKey, apkFileName(row.versionName));
    } catch (err) {
      if (!(err instanceof ReleaseStorageUnavailableError)) throw err;
      this.logger.warn('Stockage APK indisponible : downloadUrl omis');
    }
    return { ...toView(row), downloadUrl };
  }

  /** Release active côté tenant : métadonnées + URL signée (null si stockage indisponible). */
  async latestForTenant(): Promise<TenantReleaseView & { downloadUrl: string | null }> {
    const row = await this.prisma.appRelease.findFirst({
      where: { isActive: true, archivedAt: null },
      orderBy: [{ versionCode: 'desc' }, { id: 'desc' }],
    });
    if (!row) throw this.notFound();

    let downloadUrl: string | null = null;
    try {
      // Une URL signée vers un fichier disparu donnerait une page d'erreur XML : on vérifie d'abord.
      if ((await this.storage.headSize(row.storageKey)) === null) {
        throw new BusinessException(
          HttpStatus.NOT_FOUND,
          ErrorCode.RELEASE_FILE_MISSING,
          'Le fichier de cette version est introuvable',
        );
      }
      downloadUrl = await this.storage.presignDownload(row.storageKey, apkFileName(row.versionName));
    } catch (err) {
      if (!(err instanceof ReleaseStorageUnavailableError)) throw err;
      this.logger.warn('Stockage APK indisponible : downloadUrl omis');
    }
    return { ...toTenantView(row), downloadUrl };
  }

  async history(): Promise<TenantReleaseView[]> {
    const rows = await this.prisma.appRelease.findMany({
      where: { archivedAt: null },
      orderBy: [{ versionCode: 'desc' }, { id: 'desc' }],
      take: HISTORY_SIZE,
    });
    return rows.map(toTenantView);
  }

  /** Trace un téléchargement. Seule la release active et non archivée est téléchargeable. */
  async logDownload(id: string, actor: TenantContext): Promise<{ id: string }> {
    const release = await this.prisma.appRelease.findUnique({ where: { id } });
    if (!release || release.archivedAt) throw this.notFound();
    if (!release.isActive) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.RELEASE_INACTIVE,
        'Cette version n’est plus disponible au téléchargement',
      );
    }
    const row = await this.prisma.releaseDownload.create({
      data: { releaseId: id, tenantId: actor.tenantId, userId: actor.userId },
      select: { id: true },
    });
    return row;
  }

  async activate(id: string, actor: TenantContext): Promise<ReleaseView> {
    const row = await this.withStateLock(async (tx) => {
      await this.getLive(tx, id);
      await tx.appRelease.updateMany({
        where: { isActive: true, id: { not: id } },
        data: { isActive: false },
      });
      return tx.appRelease.update({ where: { id }, data: { isActive: true } });
    });
    await this.audit(actor, AuditAction.ACTIVATE, id, { versionCode: row.versionCode });
    return toView(row);
  }

  async setRequired(id: string, required: boolean, actor: TenantContext): Promise<ReleaseView> {
    const row = await this.withStateLock(async (tx) => {
      await this.getLive(tx, id);
      return tx.appRelease.update({ where: { id }, data: { isRequired: required } });
    });
    await this.audit(actor, AuditAction.UPDATE, id, { isRequired: required });
    return toView(row);
  }

  async archive(id: string, actor: TenantContext): Promise<ReleaseView> {
    const row = await this.withStateLock(async (tx) => {
      const release = await this.getLive(tx, id);
      if (release.isActive) {
        throw new BusinessException(
          HttpStatus.CONFLICT,
          ErrorCode.RELEASE_ACTIVE_CANNOT_ARCHIVE,
          'Activez une autre release avant d’archiver celle-ci',
        );
      }
      return tx.appRelease.update({ where: { id }, data: { archivedAt: new Date() } });
    });
    await this.audit(actor, AuditAction.REVOKE, id, { versionCode: row.versionCode });
    return toView(row);
  }

  /**
   * Toute transition d'état (activer, archiver, rendre obligatoire) s'exécute
   * dans une transaction qui prend d'abord un verrou advisory transactionnel
   * global : les transitions sont sérialisées et chacune relit l'état *après*
   * avoir obtenu le verrou. Le verrou est relâché au COMMIT/ROLLBACK, donc un
   * échec en cours de route annule tout et ne bloque personne.
   * Filet de sécurité : l'index unique partiel `AppRelease_single_active_idx`.
   */
  private withStateLock<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(${STATE_LOCK_KEY}::bigint)`);
      return fn(tx);
    });
  }

  private async getLive(tx: Prisma.TransactionClient, id: string): Promise<AppRelease> {
    const row = await tx.appRelease.findUnique({ where: { id } });
    if (!row) throw this.notFound();
    if (row.archivedAt) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.RELEASE_ARCHIVED,
        'Release archivée',
      );
    }
    return row;
  }

  private async headSize(key: string): Promise<number | null> {
    try {
      return await this.storage.headSize(key);
    } catch (err) {
      if (err instanceof ReleaseStorageUnavailableError) {
        throw new BusinessException(
          HttpStatus.SERVICE_UNAVAILABLE,
          ErrorCode.RELEASE_STORAGE_UNAVAILABLE,
          'Stockage des APK indisponible',
        );
      }
      throw err;
    }
  }

  private notFound(): BusinessException {
    return new BusinessException(
      HttpStatus.NOT_FOUND,
      ErrorCode.RELEASE_NOT_FOUND,
      'Release introuvable',
    );
  }

  private versionExists(versionCode: number): BusinessException {
    return new BusinessException(
      HttpStatus.CONFLICT,
      ErrorCode.RELEASE_VERSION_EXISTS,
      'Ce versionCode existe déjà',
      { versionCode },
    );
  }

  private audit(
    actor: TenantContext,
    action: AuditAction,
    entityId: string,
    metadata: Prisma.InputJsonObject,
  ): Promise<void> {
    return this.eventLog.success(action, 'AppRelease', entityId, metadata, {
      tenantId: actor.tenantId,
      userId: actor.userId,
    });
  }
}
