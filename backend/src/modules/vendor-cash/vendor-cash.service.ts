import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  AuditAction,
  CashRemittanceStatus,
  Prisma,
  UserRole,
  UserStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EventLogService } from '../events/event-log.service';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ErrorCode } from '../../common/error-codes';
import type { TenantContext } from '../../common/context/tenant-context';
import { assertCanCancelRemittance, assertCanReadCash } from './vendor-cash.authz';
import {
  computeCumulativeGap,
  computeExpected,
  computeGap,
  EMPTY_EXPECTED,
  type ClosedPeriod,
  type CountableTicket,
  type ExpectedValue,
  type Period,
} from './vendor-cash.gap';
import { isSplittable, resolvePick, type PickCandidate } from './vendor-cash.pick';
import type { FixRangeDto, HandOutDto, RecordRemittanceDto } from './dto/vendor-cash.schemas';

/**
 * Rapprochement de caisse vendeur — docs/CAISSE_RAPPROCHEMENT.md.
 *
 * Le service orchestre, il ne recalcule rien : la valorisation vient de
 * `valueVoucherLine` (règle canonique du revenu) via `vendor-cash.gap.ts`, et
 * les autorisations de `vendor-cash.authz.ts`.
 */

/** Tickets valorisables + prix courant du forfait, pour une lecture unique. */
const COUNTABLE_SELECT = {
  status: true,
  usedAt: true,
  priceXofAtActivation: true,
  priceSnapshotSource: true,
  plan: { select: { priceXof: true } },
} satisfies Prisma.VoucherSelect;

type CountableRow = Prisma.VoucherGetPayload<{ select: typeof COUNTABLE_SELECT }>;

function toCountable(row: CountableRow): CountableTicket {
  return {
    status: row.status,
    usedAt: row.usedAt,
    priceXofAtActivation: row.priceXofAtActivation,
    priceSnapshotSource: row.priceSnapshotSource,
    currentPlanPriceXof: row.plan?.priceXof,
  };
}

export interface VendorCashSummaryItem {
  vendorId: string;
  name: string | null;
  email: string;
  routerId: string | null;
  /** Compte archivé encore présent ici parce qu'il reste de l'argent en jeu. */
  archived: boolean;
  /** Null tant qu'aucun ticket ne lui a été confié. */
  since: string | null;
  expectedXof: number;
  handedOverXof: number;
  gapCumulativeXof: number;
  /** Tickets confiés non encore consommés : explique les écarts négatifs. */
  stockRemaining: number;
  lastRemittanceAt: string | null;
}

export interface VendorCashSummary {
  vendors: VendorCashSummaryItem[];
  /** Tickets consommés qu'aucun vendeur n'avait en main (stock exploitant). */
  unassigned: { ticketCount: number; valueXof: number };
}

/** Violation de contrainte d'unicité Prisma. */
function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
}

interface VendorState {
  period: Period | null;
  routerId: string | null;
  firstHandoutAt: Date | null;
  lastRemittanceAt: Date | null;
  openExpected: ExpectedValue;
  totalHandedOverXof: number;
  gapCumulativeXof: number;
  stockRemaining: number;
  activeCount: number;
}

function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const row of rows) {
    const k = key(row);
    const bucket = out.get(k);
    if (bucket) bucket.push(row);
    else out.set(k, [row]);
  }
  return out;
}

@Injectable()
export class VendorCashService {
  private readonly logger = new Logger(VendorCashService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventLog: EventLogService,
  ) {}

  // ─────────────────────────── Confiage ───────────────────────────

  /**
   * Confie `quantity` tickets (ou tout le reste) du lot à un vendeur, pris au
   * sommet de la pile. Renvoie les codes de début et de fin pour que
   * l'exploitant vérifie la liasse qu'il tient : c'est le seul garde-fou
   * contre une coupure faite dans l'autre sens.
   */
  async handOut(ctx: TenantContext, batchId: string, dto: HandOutDto) {
    assertCanReadCash(ctx);

    const batch = await this.prisma.voucherBatch.findFirst({
      where: { id: batchId },
      select: { id: true, routerId: true },
    });
    if (!batch) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.CASH_BATCH_NOT_FOUND,
        'Lot introuvable.',
      );
    }

    const vendor = await this.loadVendor(dto.vendorId, { forHandout: true });
    if (vendor.verifierAssignment?.routerId !== batch.routerId) {
      throw new BusinessException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        ErrorCode.CASH_VENDOR_ROUTER_MISMATCH,
        "Ce vendeur n'est pas affecté au routeur de ce lot.",
      );
    }

    const handout = await this.prisma.$transaction(async (tx) => {
      const candidates = await tx.voucher.findMany({
        where: { batchId: batch.id, handoutId: null },
        select: { id: true, seq: true, code: true },
        // L'ordre de la pile. `seq` nul (lot legacy/importé) trie en dernier
        // côté Postgres ; `resolvePick` refuse alors tout découpage.
        orderBy: [{ seq: 'asc' }, { code: 'asc' }],
      });
      const pick = resolvePick(candidates satisfies PickCandidate[], dto.quantity ?? null);

      const created = await tx.vendorTicketHandout.create({
        data: {
          tenantId: ctx.tenantId,
          batchId: batch.id,
          vendorId: vendor.id,
          routerId: batch.routerId,
          quantity: pick.quantity,
          seqFrom: pick.seqFrom,
          seqTo: pick.seqTo,
          codeFrom: pick.codeFrom,
          codeTo: pick.codeTo,
          handedById: ctx.userId,
        },
      });

      // `handoutId: null` dans le where : deux confiages simultanés ne peuvent
      // pas prendre les mêmes tickets. Si le compte ne tombe pas juste, un
      // autre confiage est passé entre la lecture et l'écriture → on annule
      // tout plutôt que de confier une liasse inexacte.
      const claimed = await tx.voucher.updateMany({
        where: { id: { in: pick.voucherIds }, handoutId: null },
        data: { handoutId: created.id },
      });
      if (claimed.count !== pick.quantity) {
        throw new BusinessException(
          HttpStatus.CONFLICT,
          ErrorCode.CASH_NOT_ENOUGH_UNASSIGNED,
          'Ces tickets viennent d\'être confiés par une autre opération. Réessayez.',
          { claimed: claimed.count, expected: pick.quantity },
        );
      }

      return created;
    });

    await this.eventLog.success(AuditAction.CREATE, 'VendorTicketHandout', handout.id, {
      batchId: batch.id,
      vendorId: vendor.id,
      quantity: handout.quantity,
    });

    return {
      id: handout.id,
      vendorId: handout.vendorId,
      vendorName: vendor.name,
      quantity: handout.quantity,
      seqFrom: handout.seqFrom,
      seqTo: handout.seqTo,
      codeFrom: handout.codeFrom,
      codeTo: handout.codeTo,
    };
  }

  /**
   * Reprend les invendus d'un confiage. Les tickets déjà consommés restent au
   * nom du vendeur : c'est cette règle qui rend une imputation datée inutile.
   */
  async returnUnsold(ctx: TenantContext, handoutId: string) {
    assertCanReadCash(ctx);
    const handout = await this.loadHandout(handoutId);
    if (handout.returnedAt !== null) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.CASH_HANDOUT_ALREADY_RETURNED,
        'Les invendus de ce confiage ont déjà été repris.',
      );
    }

    const released = await this.prisma.$transaction(async (tx) => {
      const count = await tx.voucher.updateMany({
        where: { handoutId: handout.id, usedAt: null },
        data: { handoutId: null },
      });
      await tx.vendorTicketHandout.update({
        where: { id: handout.id },
        // La quantité suit les tickets réellement encore imputés, sinon la
        // répartition d'un lot continue d'annoncer la quantité d'avant la reprise.
        data: { returnedAt: new Date(), quantity: handout.quantity - count.count },
      });
      return count.count;
    });

    await this.eventLog.success(AuditAction.UPDATE, 'VendorTicketHandout', handout.id, {
      released,
      vendorId: handout.vendorId,
    });
    return { id: handout.id, released, keptBecauseUsed: handout.quantity - released };
  }

  /**
   * Correction par plage, second rideau : l'exploitant a coupé la liasse
   * autrement que le système ne l'a supposé. On recale le confiage sur la
   * plage de `seq` réellement remise, sans jamais déplacer un ticket consommé.
   */
  async fixRange(ctx: TenantContext, handoutId: string, dto: FixRangeDto) {
    assertCanReadCash(ctx);
    const handout = await this.loadHandout(handoutId);
    // Un confiage dont les invendus sont repris n'est plus corrigeable : le
    // recalage reprendrait les tickets rendus au stock et les remettrait au
    // nom du vendeur, sur un confiage pourtant marqué rendu.
    if (handout.returnedAt !== null) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.CASH_HANDOUT_ALREADY_RETURNED,
        'Les invendus de ce confiage ont été repris : il ne peut plus être recalé.',
      );
    }

    const bounds = await this.prisma.voucher.findMany({
      where: { batchId: handout.batchId, code: { in: [dto.codeFrom, dto.codeTo] } },
      select: { code: true, seq: true },
    });
    const from = bounds.find((b) => b.code === dto.codeFrom);
    const to = bounds.find((b) => b.code === dto.codeTo);
    if (!from || !to || from.seq === null || to.seq === null) {
      throw new BusinessException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        ErrorCode.CASH_RANGE_UNKNOWN_CODE,
        "Ce code n'appartient pas à ce lot.",
      );
    }
    // Capturés hors de la transaction : le narrowing de `from.seq`/`to.seq`
    // n'est pas conservé à l'intérieur de la closure.
    const fromSeq: number = from.seq;
    const toSeq: number = to.seq;
    const seqFrom = Math.min(fromSeq, toSeq);
    const seqTo = Math.max(fromSeq, toSeq);

    const result = await this.prisma.$transaction(async (tx) => {
      const foreign = await tx.voucher.count({
        where: {
          batchId: handout.batchId,
          seq: { gte: seqFrom, lte: seqTo },
          handoutId: { not: null, notIn: [handout.id] },
        },
      });
      if (foreign > 0) {
        throw new BusinessException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          ErrorCode.CASH_RANGE_OVERLAPS,
          'Cette plage contient des tickets déjà confiés à quelqu\'un d\'autre.',
          { conflicting: foreign },
        );
      }
      // Un ticket consommé ne change jamais de main : on refuse de le retirer.
      const usedOutside = await tx.voucher.count({
        where: {
          handoutId: handout.id,
          usedAt: { not: null },
          OR: [{ seq: { lt: seqFrom } }, { seq: { gt: seqTo } }, { seq: null }],
        },
      });
      if (usedOutside > 0) {
        throw new BusinessException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          ErrorCode.CASH_RANGE_OVERLAPS,
          `${usedOutside} tickets de ce confiage ont déjà été utilisés : ils restent au nom du vendeur.`,
          { usedOutside },
        );
      }

      // `seq: null` compris : un ticket sans ordinal (lot antérieur à `Voucher.seq`)
      // n'est jamais « dans la plage ». Sans cette branche il restait attaché au
      // confiage alors que la plage enregistrée affirme le contraire, et la
      // quantité recomptée contredisait la plage.
      await tx.voucher.updateMany({
        where: {
          handoutId: handout.id,
          OR: [{ seq: { lt: seqFrom } }, { seq: { gt: seqTo } }, { seq: null }],
        },
        data: { handoutId: null },
      });
      await tx.voucher.updateMany({
        where: {
          batchId: handout.batchId,
          seq: { gte: seqFrom, lte: seqTo },
          handoutId: null,
        },
        data: { handoutId: handout.id },
      });
      const quantity = await tx.voucher.count({ where: { handoutId: handout.id } });
      return tx.vendorTicketHandout.update({
        where: { id: handout.id },
        data: {
          quantity,
          seqFrom,
          seqTo,
          codeFrom: fromSeq <= toSeq ? dto.codeFrom : dto.codeTo,
          codeTo: fromSeq <= toSeq ? dto.codeTo : dto.codeFrom,
        },
      });
    });

    await this.eventLog.success(AuditAction.UPDATE, 'VendorTicketHandout', handout.id, {
      seqFrom,
      seqTo,
      quantity: result.quantity,
    });
    return {
      id: result.id,
      quantity: result.quantity,
      seqFrom: result.seqFrom,
      seqTo: result.seqTo,
      codeFrom: result.codeFrom,
      codeTo: result.codeTo,
    };
  }

  /** Répartition d'un lot, non confiés compris : sans eux rien ne tombe juste. */
  async batchDistribution(ctx: TenantContext, batchId: string) {
    assertCanReadCash(ctx);
    const batch = await this.prisma.voucherBatch.findFirst({
      where: { id: batchId },
      select: { id: true, quantity: true },
    });
    if (!batch) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.CASH_BATCH_NOT_FOUND,
        'Lot introuvable.',
      );
    }

    const [handouts, vouchers] = await Promise.all([
      this.prisma.vendorTicketHandout.findMany({
        where: { batchId: batch.id },
        select: {
          id: true,
          quantity: true,
          seqFrom: true,
          seqTo: true,
          handedAt: true,
          returnedAt: true,
          vendor: { select: { id: true, name: true, email: true } },
        },
        orderBy: { handedAt: 'asc' },
      }),
      this.prisma.voucher.findMany({
        where: { batchId: batch.id },
        select: { seq: true, handoutId: true, usedAt: true },
      }),
    ]);

    const unassigned = vouchers.filter((v) => v.handoutId === null);
    const splittable = isSplittable(
      unassigned.map((v) => ({ id: '', seq: v.seq, code: '' })),
    );

    return {
      batchId: batch.id,
      totalTickets: vouchers.length,
      unassignedCount: unassigned.length,
      /** false = lot imprimé avant la migration, ou importé : non découpable. */
      splittable,
      handouts: handouts.map((h) => {
        const owned = vouchers.filter((v) => v.handoutId === h.id);
        return {
          id: h.id,
          vendorId: h.vendor.id,
          vendorName: h.vendor.name,
          vendorEmail: h.vendor.email,
          quantity: h.quantity,
          seqFrom: h.seqFrom,
          seqTo: h.seqTo,
          soldCount: owned.filter((v) => v.usedAt !== null).length,
          remainingCount: owned.filter((v) => v.usedAt === null).length,
          handedAt: h.handedAt.toISOString(),
          returnedAt: h.returnedAt?.toISOString() ?? null,
        };
      }),
    };
  }

  // ─────────────────────────── Caisse ───────────────────────────

  /** Vue d'ensemble : un vendeur par ligne, plus le stock non confié. */
  async summary(ctx: TenantContext): Promise<VendorCashSummary> {
    assertCanReadCash(ctx);

    // Un vendeur archivé qui a encore des tickets confiés reste à l'écran : sa
    // dette est de l'argent dû, elle ne doit pas disparaître avec son compte.
    // Sans ça, archiver un vendeur effaçait son écart cumulé du seul écran qui
    // l'affiche, alors que l'API continuait de répondre pour lui.
    const vendors = await this.prisma.user.findMany({
      where: {
        role: UserRole.TICKET_VERIFIER,
        OR: [
          { status: { not: UserStatus.DELETED } },
          { ticketHandouts: { some: {} } },
          { cashRemittances: { some: {} } },
        ],
      },
      select: {
        id: true,
        name: true,
        email: true,
        status: true,
        verifierAssignment: { select: { routerId: true } },
      },
      orderBy: { name: 'asc' },
    });

    // Un seul aller-retour par table, puis tout se calcule en mémoire. L'ancienne
    // version lançait quatre requêtes parallèles plus deux par vendeur : une
    // douzaine de vendeurs suffisait à ouvrir ~70 connexions simultanées sur un
    // écran ouvert en routine, avec des timeouts de pool à la clé.
    const states = await this.vendorStates(vendors.map((v) => v.id));

    const items = vendors.map((v) => {
        // `vendorStates` renseigne chaque identifiant demandé : un défaut est un
        // bug, pas un cas à rattraper en silence par une requête de secours.
        const state = states.get(v.id);
        if (!state) throw new Error(`VendorCash: état manquant pour ${v.id}`);
        return {
          vendorId: v.id,
          name: v.name,
          email: v.email,
          routerId: v.verifierAssignment?.routerId ?? null,
          archived: v.status === UserStatus.DELETED,
          since: state.firstHandoutAt?.toISOString() ?? null,
          expectedXof: state.openExpected.expectedXof,
          handedOverXof: state.totalHandedOverXof,
          gapCumulativeXof: state.gapCumulativeXof,
          stockRemaining: state.stockRemaining,
          lastRemittanceAt: state.lastRemittanceAt?.toISOString() ?? null,
        } satisfies VendorCashSummaryItem;
    });

    return { vendors: items, unassigned: await this.unassignedConsumed() };
  }

  /** Détail d'un vendeur : période ouverte, tickets confiés, historique. */
  async vendorDetail(ctx: TenantContext, vendorId: string) {
    assertCanReadCash(ctx);
    const vendor = await this.loadVendor(vendorId);
    const state = await this.vendorState(vendor.id);

    const [handouts, remittances] = await Promise.all([
      this.prisma.vendorTicketHandout.findMany({
        where: { vendorId: vendor.id, returnedAt: null },
        select: {
          id: true,
          quantity: true,
          seqFrom: true,
          seqTo: true,
          handedAt: true,
          batch: { select: { seq: true, plan: { select: { name: true } } } },
        },
        orderBy: { handedAt: 'desc' },
      }),
      this.prisma.cashRemittance.findMany({
        where: { vendorId: vendor.id },
        orderBy: { periodEnd: 'desc' },
        take: 50,
      }),
    ]);

    const liveCounts = await this.prisma.voucher.groupBy({
      by: ['handoutId'],
      where: { handoutId: { in: handouts.map((h) => h.id) }, usedAt: null },
      _count: { _all: true },
    });
    const remainingByHandout = new Map(
      liveCounts.map((row) => [row.handoutId, row._count._all]),
    );

    return {
      vendorId: vendor.id,
      name: vendor.name,
      email: vendor.email,
      routerId: vendor.verifierAssignment?.routerId ?? null,
      period: {
        start: state.period?.start.toISOString() ?? null,
        end: state.period?.end.toISOString() ?? null,
      },
      expectedXof: state.openExpected.expectedXof,
      ticketCount: state.openExpected.ticketCount,
      estimatedCount: state.openExpected.estimatedCount,
      unknownCount: state.openExpected.unknownCount,
      activeCount: state.activeCount,
      stockRemaining: state.stockRemaining,
      gapCumulativeXof: state.gapCumulativeXof,
      handouts: handouts.map((h) => {
        const remaining = remainingByHandout.get(h.id) ?? 0;
        return {
          id: h.id,
          batchSeq: h.batch.seq,
          planName: h.batch.plan.name,
          quantity: h.quantity,
          seqFrom: h.seqFrom,
          seqTo: h.seqTo,
          soldCount: h.quantity - remaining,
          remainingCount: remaining,
          handedAt: h.handedAt.toISOString(),
        };
      }),
      remittances: remittances.map((r) => ({
        id: r.id,
        periodStart: r.periodStart.toISOString(),
        periodEnd: r.periodEnd.toISOString(),
        amountXof: r.amountXof,
        expectedXof: r.expectedXof,
        adjustmentXof: r.adjustmentXof,
        adjustmentNote: r.adjustmentNote,
        note: r.note,
        ticketCount: r.ticketCount,
        estimatedCount: r.estimatedCount,
        status: r.status,
        gapXof:
          r.status === CashRemittanceStatus.CANCELLED
            ? 0
            : computeGap({
                expectedXof: r.expectedXof,
                adjustmentXof: r.adjustmentXof,
                amountXof: r.amountXof,
              }),
      })),
    };
  }

  /** Enregistre une remise et clôt la période ouverte du vendeur. */
  async recordRemittance(ctx: TenantContext, vendorId: string, dto: RecordRemittanceDto) {
    assertCanReadCash(ctx);
    const vendor = await this.loadVendor(vendorId);
    const state = await this.vendorState(vendor.id);
    if (!state.period || !state.routerId) {
      throw new BusinessException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        ErrorCode.CASH_NO_OPEN_PERIOD,
        'Aucune période ouverte pour ce vendeur. Confiez-lui d\'abord des tickets.',
      );
    }

    // Idempotence : une saisie déjà enregistrée est renvoyée telle quelle, sans
    // créer de second reçu. Sans ça, un POST qui expire côté réseau puis que
    // l'exploitant retape ouvre une deuxième remise sur la même période, et le
    // cumul compte deux fois le même argent.
    if (dto.clientRequestId) {
      const already = await this.prisma.cashRemittance.findFirst({
        where: { clientRequestId: dto.clientRequestId, vendorId: vendor.id },
      });
      if (already) return this.toRemittanceResult(already);
    }

    const created = await this.prisma.cashRemittance
      .create({
      data: {
        tenantId: ctx.tenantId,
        vendorId: vendor.id,
        routerId: state.routerId,
        clientRequestId: dto.clientRequestId ?? null,
        periodStart: state.period.start,
        periodEnd: state.period.end,
        amountXof: dto.amountXof,
        // Snapshots figés : un reçu passé ne change plus, même si des tickets
        // de la période s'activent après coup.
        expectedXof: state.openExpected.expectedXof,
        ticketCount: state.openExpected.ticketCount,
        estimatedCount: state.openExpected.estimatedCount,
        adjustmentXof: dto.adjustmentXof ?? 0,
        adjustmentNote: dto.adjustmentNote ?? null,
        note: dto.note ?? null,
        recordedById: ctx.userId,
      },
      })
      // Course entre deux envois simultanés de la même saisie : le perdant lit
      // le reçu du gagnant au lieu d'en créer un second.
      .catch(async (e: unknown) => {
        if (dto.clientRequestId && isUniqueViolation(e)) {
          const won = await this.prisma.cashRemittance.findFirst({
            where: { clientRequestId: dto.clientRequestId, vendorId: vendor.id },
          });
          if (won) return won;
        }
        throw e;
      });

    await this.eventLog.success(AuditAction.CREATE, 'CashRemittance', created.id, {
      vendorId: vendor.id,
      amountXof: created.amountXof,
      expectedXof: created.expectedXof,
    });

    return this.toRemittanceResult(created);
  }

  private toRemittanceResult(r: {
    id: string;
    periodStart: Date;
    periodEnd: Date;
    amountXof: number;
    expectedXof: number;
    adjustmentXof: number;
  }) {
    return {
      id: r.id,
      periodStart: r.periodStart.toISOString(),
      periodEnd: r.periodEnd.toISOString(),
      amountXof: r.amountXof,
      expectedXof: r.expectedXof,
      adjustmentXof: r.adjustmentXof,
      gapXof: computeGap({
        expectedXof: r.expectedXof,
        adjustmentXof: r.adjustmentXof,
        amountXof: r.amountXof,
      }),
    };
  }

  /** Annulation d'une erreur de saisie — propriétaire uniquement, jamais un DELETE. */
  async cancelRemittance(ctx: TenantContext, remittanceId: string) {
    assertCanCancelRemittance(ctx);
    const existing = await this.prisma.cashRemittance.findFirst({
      where: { id: remittanceId },
      select: { id: true, status: true, vendorId: true, periodEnd: true },
    });
    if (!existing) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.CASH_REMITTANCE_NOT_FOUND,
        'Remise introuvable.',
      );
    }
    if (existing.status === CashRemittanceStatus.CANCELLED) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.CASH_REMITTANCE_ALREADY_CANCELLED,
        'Cette remise est déjà annulée.',
      );
    }

    // Seule la dernière remise du vendeur est annulable. La période d'une remise
    // plus ancienne serait perdue sans retour possible : `vendorState` ouvre la
    // période courante au `periodEnd` de la dernière remise enregistrée, donc les
    // tickets de la période annulée ne figureraient plus dans aucun instantané
    // figé ni dans la période ouverte, et l'écart cumulé chuterait d'autant.
    const latest = await this.prisma.cashRemittance.findFirst({
      where: { vendorId: existing.vendorId, status: CashRemittanceStatus.RECORDED },
      select: { id: true },
      orderBy: { periodEnd: 'desc' },
    });
    if (latest && latest.id !== existing.id) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.CASH_REMITTANCE_NOT_LAST,
        'Seule la dernière remise du vendeur est annulable. Annulez d\'abord les plus récentes.',
      );
    }

    const updated = await this.prisma.cashRemittance.update({
      where: { id: existing.id },
      data: { status: CashRemittanceStatus.CANCELLED },
    });
    await this.eventLog.success(AuditAction.UPDATE, 'CashRemittance', updated.id, {
      vendorId: existing.vendorId,
      status: CashRemittanceStatus.CANCELLED,
    });
    return { id: updated.id, status: updated.status };
  }

  // ─────────────────────── Interne ───────────────────────

  /**
   * Un vendeur archivé reste lisible et peut encore solder sa caisse : sa dette
   * ne disparaît pas avec son compte. En revanche on ne lui confie plus rien —
   * `forHandout` ferme cette porte.
   */
  private async loadVendor(vendorId: string, opts: { forHandout?: boolean } = {}) {
    const vendor = await this.prisma.user.findFirst({
      where: { id: vendorId, role: UserRole.TICKET_VERIFIER },
      select: {
        id: true,
        name: true,
        email: true,
        status: true,
        verifierAssignment: { select: { routerId: true } },
      },
    });
    if (!vendor) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.CASH_VENDOR_NOT_FOUND,
        'Vendeur introuvable.',
      );
    }
    if (opts.forHandout && vendor.status === UserStatus.DELETED) {
      throw new BusinessException(
        HttpStatus.CONFLICT,
        ErrorCode.CASH_VENDOR_ARCHIVED,
        'Ce vendeur est archivé : on ne peut plus lui confier de tickets.',
      );
    }
    return vendor;
  }

  private async loadHandout(handoutId: string) {
    const handout = await this.prisma.vendorTicketHandout.findFirst({
      where: { id: handoutId },
      select: {
        id: true,
        batchId: true,
        vendorId: true,
        quantity: true,
        returnedAt: true,
      },
    });
    if (!handout) {
      throw new BusinessException(
        HttpStatus.NOT_FOUND,
        ErrorCode.CASH_HANDOUT_NOT_FOUND,
        'Confiage introuvable.',
      );
    }
    return handout;
  }

  /**
   * État de caisse d'un vendeur.
   *
   * Période ouverte = `]dernière remise, maintenant]`, ou
   * `]premier confiage, maintenant]` s'il n'y a pas encore eu de remise.
   * C'est la clôture séquentielle : aucune période n'est oubliée ni comptée
   * deux fois, donc le cumul des écarts égale l'écart depuis le début.
   */
  /**
   * État de plusieurs vendeurs en quatre requêtes au total, au lieu de six par
   * vendeur. Les chiffres sont produits par les mêmes fonctions pures que
   * `vendorState` : seule la façon de lire la base change.
   */
  private async vendorStates(vendorIds: readonly string[]): Promise<Map<string, VendorState>> {
    const out = new Map<string, VendorState>();
    if (vendorIds.length === 0) return out;
    const ids = [...vendorIds];

    const [handouts, remittances] = await Promise.all([
      this.prisma.vendorTicketHandout.findMany({
        where: { vendorId: { in: ids } },
        select: { id: true, vendorId: true, handedAt: true, routerId: true },
        orderBy: { handedAt: 'asc' },
      }),
      this.prisma.cashRemittance.findMany({
        where: { vendorId: { in: ids }, status: CashRemittanceStatus.RECORDED },
        select: {
          vendorId: true,
          periodEnd: true,
          expectedXof: true,
          adjustmentXof: true,
          amountXof: true,
        },
        orderBy: { periodEnd: 'asc' },
      }),
    ]);

    const handoutsBy = groupBy(handouts, (h) => h.vendorId);
    const remittancesBy = groupBy(remittances, (r) => r.vendorId);
    const ownerOf = new Map(handouts.map((h) => [h.id, h.vendorId]));
    const handoutIds = handouts.map((h) => h.id);
    const now = new Date();

    // Les périodes ouvertes diffèrent d'un vendeur à l'autre ; on lit large une
    // seule fois (depuis la plus ancienne), puis on filtre par vendeur en mémoire.
    const earliest = [...handoutsBy.values()]
      .map((hs) => {
        const vendorRems = remittancesBy.get(hs[0].vendorId) ?? [];
        const last = vendorRems[vendorRems.length - 1];
        return last?.periodEnd ?? hs[0].handedAt;
      })
      .reduce<Date | null>((min, d) => (min === null || d < min ? d : min), null);

    const [rows, stock] = await Promise.all([
      earliest === null
        ? Promise.resolve([])
        : this.prisma.voucher.findMany({
            where: { handoutId: { in: handoutIds }, usedAt: { gt: earliest, lte: now } },
            select: { ...COUNTABLE_SELECT, handoutId: true },
          }),
      this.prisma.voucher.groupBy({
        by: ['handoutId'],
        where: { handoutId: { in: handoutIds }, usedAt: null },
        _count: { _all: true },
      }),
    ]);

    const stockBy = new Map<string, number>();
    for (const g of stock) {
      const owner = g.handoutId === null ? null : ownerOf.get(g.handoutId);
      if (!owner) continue;
      stockBy.set(owner, (stockBy.get(owner) ?? 0) + g._count._all);
    }

    const rowsBy = new Map<string, CountableRow[]>();
    for (const row of rows) {
      const owner = row.handoutId === null ? null : ownerOf.get(row.handoutId);
      if (!owner) continue;
      const bucket = rowsBy.get(owner);
      if (bucket) bucket.push(row);
      else rowsBy.set(owner, [row]);
    }

    for (const vendorId of ids) {
      const vendorHandouts = handoutsBy.get(vendorId) ?? [];
      const vendorRems = remittancesBy.get(vendorId) ?? [];
      const closed: ClosedPeriod[] = vendorRems;
      const totalHandedOverXof = vendorRems.reduce((sum, r) => sum + r.amountXof, 0);
      const lastRemittance = vendorRems[vendorRems.length - 1] ?? null;
      const firstHandout = vendorHandouts[0] ?? null;
      const lastHandout = vendorHandouts[vendorHandouts.length - 1] ?? null;

      if (!firstHandout) {
        out.set(vendorId, {
          period: null,
          routerId: null,
          firstHandoutAt: null,
          lastRemittanceAt: lastRemittance?.periodEnd ?? null,
          openExpected: { ...EMPTY_EXPECTED },
          totalHandedOverXof,
          gapCumulativeXof: computeCumulativeGap(closed, 0),
          stockRemaining: 0,
          activeCount: 0,
        });
        continue;
      }

      const period: Period = {
        start: lastRemittance?.periodEnd ?? firstHandout.handedAt,
        end: now,
      };
      const tickets = (rowsBy.get(vendorId) ?? [])
        .filter((r) => r.usedAt !== null && r.usedAt > period.start && r.usedAt <= period.end)
        .map(toCountable);
      const openExpected = computeExpected(tickets, period);
      if (openExpected.unknownCount > 0) {
        this.logger.warn(
          `VendorCash: ${openExpected.unknownCount} tickets consommés sans valeur exploitable — exclus de l'attendu.`,
        );
      }

      out.set(vendorId, {
        period,
        routerId: lastHandout?.routerId ?? firstHandout.routerId,
        firstHandoutAt: firstHandout.handedAt,
        lastRemittanceAt: lastRemittance?.periodEnd ?? null,
        openExpected,
        totalHandedOverXof,
        gapCumulativeXof: computeCumulativeGap(closed, openExpected.expectedXof),
        stockRemaining: stockBy.get(vendorId) ?? 0,
        activeCount: tickets.filter((t) => t.status === 'ACTIVE').length,
      });
    }

    return out;
  }

  private async vendorState(vendorId: string): Promise<{
    period: Period | null;
    routerId: string | null;
    firstHandoutAt: Date | null;
    lastRemittanceAt: Date | null;
    openExpected: ExpectedValue;
    totalHandedOverXof: number;
    gapCumulativeXof: number;
    stockRemaining: number;
    activeCount: number;
  }> {
    // La période se mesure par VENDEUR, pas par couple (vendeur, routeur) : un
    // vendeur réaffecté d'un routeur à l'autre garde une seule caisse et une
    // seule dette. La contrainte d'unicité du schéma a été alignée sur ce choix.
    // `routerId` ci-dessous n'est qu'une étiquette : le routeur du dernier
    // confiage, celui où il travaille aujourd'hui.
    const [firstHandout, lastHandout, lastRemittance, remittances, handoutIds] =
      await Promise.all([
      this.prisma.vendorTicketHandout.findFirst({
        where: { vendorId },
        select: { handedAt: true, routerId: true },
        orderBy: { handedAt: 'asc' },
      }),
      this.prisma.vendorTicketHandout.findFirst({
        where: { vendorId },
        select: { routerId: true },
        orderBy: { handedAt: 'desc' },
      }),
      this.prisma.cashRemittance.findFirst({
        where: { vendorId, status: CashRemittanceStatus.RECORDED },
        select: { periodEnd: true },
        orderBy: { periodEnd: 'desc' },
      }),
      this.prisma.cashRemittance.findMany({
        where: { vendorId, status: CashRemittanceStatus.RECORDED },
        select: { expectedXof: true, adjustmentXof: true, amountXof: true },
      }),
      this.prisma.vendorTicketHandout.findMany({
        where: { vendorId },
        select: { id: true },
      }),
    ]);

    const closed: ClosedPeriod[] = remittances;
    const totalHandedOverXof = remittances.reduce((sum, r) => sum + r.amountXof, 0);

    if (!firstHandout) {
      return {
        period: null,
        routerId: null,
        firstHandoutAt: null,
        lastRemittanceAt: lastRemittance?.periodEnd ?? null,
        openExpected: { ...EMPTY_EXPECTED },
        totalHandedOverXof,
        gapCumulativeXof: computeCumulativeGap(closed, 0),
        stockRemaining: 0,
        activeCount: 0,
      };
    }

    const period: Period = {
      start: lastRemittance?.periodEnd ?? firstHandout.handedAt,
      end: new Date(),
    };
    const ids = handoutIds.map((h) => h.id);

    const [rows, stockRemaining] = await Promise.all([
      this.prisma.voucher.findMany({
        where: { handoutId: { in: ids }, usedAt: { gt: period.start, lte: period.end } },
        select: COUNTABLE_SELECT,
      }),
      this.prisma.voucher.count({ where: { handoutId: { in: ids }, usedAt: null } }),
    ]);

    const tickets = rows.map(toCountable);
    const openExpected = computeExpected(tickets, period);
    if (openExpected.unknownCount > 0) {
      this.logger.warn(
        `VendorCash: ${openExpected.unknownCount} tickets consommés sans valeur exploitable — exclus de l'attendu.`,
      );
    }

    return {
      period,
      routerId: lastHandout?.routerId ?? firstHandout.routerId,
      firstHandoutAt: firstHandout.handedAt,
      lastRemittanceAt: lastRemittance?.periodEnd ?? null,
      openExpected,
      totalHandedOverXof,
      gapCumulativeXof: computeCumulativeGap(closed, openExpected.expectedXof),
      stockRemaining,
      activeCount: tickets.filter((t) => t.status === 'ACTIVE').length,
    };
  }

  /**
   * Tickets consommés qu'aucun vendeur n'avait en main. Sans cette ligne, le
   * total ne tombe jamais juste : CA routeur = Σ vendeurs + non confiés +
   * ventes du portail (generationType AUTO, hors périmètre vendeur).
   */
  private async unassignedConsumed(): Promise<{ ticketCount: number; valueXof: number }> {
    // Borné au premier confiage du tenant, et pas « depuis toujours » : avant
    // ce confiage, AUCUN ticket n'était confié, donc la carte ne ferait que
    // répéter le chiffre d'affaires historique du routeur — et la lecture
    // chargerait tous les vouchers consommés du tenant.
    const firstHandout = await this.prisma.vendorTicketHandout.findFirst({
      select: { handedAt: true },
      orderBy: { handedAt: 'asc' },
    });
    if (!firstHandout) return { ticketCount: 0, valueXof: 0 };

    const period: Period = { start: firstHandout.handedAt, end: new Date() };
    const rows = await this.prisma.voucher.findMany({
      where: {
        handoutId: null,
        usedAt: { gt: period.start, lte: period.end },
      },
      select: COUNTABLE_SELECT,
    });
    const expected = computeExpected(rows.map(toCountable), period);
    return { ticketCount: expected.ticketCount, valueXof: expected.expectedXof };
  }
}
