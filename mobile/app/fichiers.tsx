export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useRef, useState } from 'react';
import { FlatList, ScrollView, Share, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  extractErrorMessage,
  type BatchDeletionPreview,
  type BulkDeletionResult,
  type RouterImportPreview,
  type VoucherBatch,
  type VoucherItem,
} from '@/src/lib/api';
import { printTickets, printTicketsDirect } from '@/src/lib/ticketsPdf';
import { reportSilent } from '@/src/lib/report';
import { Badge, Banner, Button, ConfirmDialog, Empty, ErrorState, Press, Skeleton, withAlpha } from '@/src/components/ui';
import { filterByCode, isArchived, groupByMonth, monthOptions, nextBatchSort, toBatchRow, type BatchRow, type BatchSort } from '@/src/lib/batchList';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';
import { lotState, plural } from '@/src/lib/lotState';
import { buildImportMessage } from '@/src/lib/routerImport';
import { LanImportBlockedError, runLanImport, scanLanImport, type LanImportScan } from '@/src/lib/routerImportLan';
import { voucherStatusLabel } from '@/src/lib/enumLabels';

const STATUS_TONE: Record<
  VoucherItem['status'],
  'muted' | 'success' | 'danger' | 'warning' | 'primary'
> = {
  GENERATED: 'primary',
  ACTIVE: 'success',
  USED: 'muted',
  EXPIRED: 'warning',
  REVOKED: 'danger',
};


type BatchAction = { batchId: string; kind: 'download' | 'print' | 'share' } | null;

function buildDeletionMessage(
  t: (key: string, opts?: Record<string, unknown>) => string,
  eligibleKey: string,
  preview: { eligible: number; keptForHistory: number; connectedNow: number },
): string {
  const lines = [t(eligibleKey, { count: preview.eligible })];
  if (preview.keptForHistory > 0) {
    lines.push(t('fichiers.protectedHistoryLine', { count: preview.keptForHistory }));
  }
  if (preview.connectedNow > 0) {
    lines.push(t('fichiers.protectedConnectedLine', { count: preview.connectedNow }));
  }
  return lines.join('\n\n');
}

function ActionButton({
  icon,
  label,
  color,
  onPress,
  disabled,
  loading,
}: {
  icon: string;
  label: string;
  color: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
}) {
  return (
    <Press
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      style={{
        flex: 1,
        alignItems: 'center',
        gap: 4,
        paddingVertical: 10,
        borderRadius: 10,
        backgroundColor: withAlpha(color, 0.08),
        opacity: loading ? 0.5 : 1,
      }}
    >
      <Ionicons name={icon as any} size={18} color={color} />
      <Text style={{ color, fontSize: 11, fontWeight: '600' }}>{label}</Text>
    </Press>
  );
}

// Tickets montés à la fois (liste virtualisée).
const VOUCHERS_PAGE = 20;

function VoucherSeparator() {
  return <View style={{ height: 8 }} />;
}

export default function FichiersScreen() {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const { routerId } = useLocalSearchParams<{ routerId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const navHeight = useBottomNavHeight();
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'lots' | 'tickets'>('lots');
  const [month, setMonth] = useState<string | null>(null);
  const [sort, setSort] = useState<BatchSort>('recent');
  const [openBatch, setOpenBatch] = useState<string | null>(null);
  const [openTicket, setOpenTicket] = useState<string | null>(null);
  const [codeQuery, setCodeQuery] = useState('');
  const [showArchive, setShowArchive] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState<VoucherItem | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [shownCount, setShownCount] = useState(VOUCHERS_PAGE);
  const [busy, setBusy] = useState<BatchAction>(null);
  const [confirmVoucher, setConfirmVoucher] = useState<VoucherItem | null>(null);
  const [confirmBatch, setConfirmBatch] = useState<VoucherBatch | null>(null);
  const [batchPreview, setBatchPreview] = useState<BatchDeletionPreview | null>(null);
  const [batchPreviewLoading, setBatchPreviewLoading] = useState(false);
  const [batchPreviewError, setBatchPreviewError] = useState<string | null>(null);
  // Garde anti-réponse périmée : si l'opérateur change de lot avant la fin du
  // preview, on ignore la réponse du lot précédent.
  const previewReqRef = useRef<string | null>(null);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [cleanupPreview, setCleanupPreview] = useState<Omit<BatchDeletionPreview, 'batchId'> | null>(null);
  const [cleanupPreviewLoading, setCleanupPreviewLoading] = useState(false);
  const [cleanupPreviewError, setCleanupPreviewError] = useState<string | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [deleteResult, setDeleteResult] = useState<BulkDeletionResult | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [confirmImport, setConfirmImport] = useState(false);
  const [importPreview, setImportPreview] = useState<RouterImportPreview | null>(null);
  const [importPreviewLoading, setImportPreviewLoading] = useState(false);
  const [importPreviewError, setImportPreviewError] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  // Routeur LOCAL : tickets lus en direct par le téléphone, à renvoyer tels quels à la confirmation.
  const [lanScan, setLanScan] = useState<LanImportScan | null>(null);
  const [importedCount, setImportedCount] = useState<number | null>(null);

  const routerQuery = useQuery({
    queryKey: ['router', routerId],
    queryFn: () => api.routers.get(routerId),
    enabled: Boolean(routerId),
  });
  const plansQuery = useQuery({
    queryKey: ['plans', routerId],
    queryFn: () => api.plans.list(routerId),
    enabled: Boolean(routerId),
  });
  const batchesQuery = useQuery({
    queryKey: ['batches', routerId],
    queryFn: () => api.routers.listBatches(routerId),
    enabled: Boolean(routerId),
  });
  const vouchersQuery = useQuery({
    queryKey: ['vouchers', routerId, 'all'],
    queryFn: () => api.routers.listVouchers(routerId, { includeUnprovisioned: true }),
    enabled: Boolean(routerId),
  });

  const vouchers = vouchersQuery.data ?? [];
  const shownVouchers = filterByCode(vouchers, codeQuery);

  function buildPdfOpts(batch: VoucherBatch, codes: { code: string }[]) {
    const plan = plansQuery.data?.find((p) => p.id === batch.planId);
    const r = routerQuery.data;
    return {
      routerName: r?.alias || r?.identity || 'WiFi',
      planName: batch.plan.name,
      durationMinutes: plan?.durationMinutes ?? 0,
      priceXof: batch.plan.priceXof,
      tickets: codes,
      template: r?.ticketTemplate,
      batchSeq: batch.seq,
      batchDate: batch.createdAt,
    };
  }

  async function batchAction(batch: VoucherBatch, kind: 'download' | 'print' | 'share') {
    setError(null);
    setBusy({ batchId: batch.id, kind });
    try {
      // Jamais de distribution d'un ticket non provisionné : le backend ne renvoie
      // que les provisionnés par défaut, et on re-filtre ici (strictement `true`).
      const codes = (await api.routers.listVouchers(routerId, { batchId: batch.id })).filter(
        (v) => v.provisioned === true,
      );
      if (!codes.length) {
        setError(t('fichiers.lotNoDistributable'));
        return;
      }
      const opts = buildPdfOpts(batch, codes.map((v) => ({ code: v.code })));
      if (kind === 'share') {
        const text = codes.map((v) => v.code).join('\n');
        await Share.share({
          message: `${t('fichiers.lotShareHeader', { seq: batch.seq, count: batch.generated })}\n\n${text}`,
        });
      } else if (kind === 'download') {
        await printTickets(opts);
      } else {
        await printTicketsDirect(opts);
      }
    } catch (e) {
      reportSilent('fichiers.batch-action', e, { routerId, batchId: batch.id, kind });
      setError(extractErrorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function shareCodes(codes: VoucherItem[]) {
    try {
      const text = codes.map((v) => v.code).join('\n');
      await Share.share({ message: `${t('fichiers.wifiCodes')}\n${text}` });
    } catch (e) {
      reportSilent('fichiers.share', e, { routerId });
      setError(extractErrorMessage(e));
    }
  }

  async function revoke(id: string) {
    setRevokeBusy(true);
    try {
      await api.routers.revokeVoucher(routerId, id);
      await qc.invalidateQueries({ queryKey: ['vouchers', routerId] });
      setConfirmRevoke(null);
    } catch (e) {
      reportSilent('fichiers.revoke', e, { routerId, voucherId: id });
      setConfirmRevoke(null);
      setError(extractErrorMessage(e));
    } finally {
      setRevokeBusy(false);
    }
  }

  async function deleteVoucherConfirmed() {
    if (!confirmVoucher) return;
    setDeleteBusy(true);
    setError(null);
    try {
      await api.routers.deleteVoucher(routerId, confirmVoucher.id);
      await qc.invalidateQueries({ queryKey: ['vouchers', routerId] });
      setConfirmVoucher(null);
    } catch (e) {
      reportSilent('fichiers.delete-voucher', e, { routerId, voucherId: confirmVoucher.id });
      setError(extractErrorMessage(e));
    } finally {
      setDeleteBusy(false);
    }
  }

  // Calcule combien de tickets seront réellement supprimés (inutilisés/
  // terminés) et combien seront protégés (clients connectés) AVANT que
  // l'opérateur confirme — jamais un simple compteur "généré".
  async function openDeleteBatch(b: VoucherBatch) {
    setConfirmBatch(b);
    setBatchPreview(null);
    setBatchPreviewError(null);
    setBatchPreviewLoading(true);
    previewReqRef.current = b.id;
    try {
      const preview = await api.routers.previewBatchDeletion(routerId, b.id);
      if (previewReqRef.current !== b.id) return; // réponse périmée : lot courant a changé
      setBatchPreview(preview);
    } catch (e) {
      if (previewReqRef.current !== b.id) return;
      reportSilent('fichiers.preview-batch', e, { routerId, batchId: b.id });
      setBatchPreviewError(extractErrorMessage(e));
    } finally {
      if (previewReqRef.current === b.id) setBatchPreviewLoading(false);
    }
  }

  async function deleteBatchConfirmed() {
    if (!confirmBatch) return;
    setDeleteBusy(true);
    setError(null);
    try {
      const result = await api.routers.deleteBatch(routerId, confirmBatch.id);
      await qc.invalidateQueries({ queryKey: ['batches', routerId] });
      await qc.invalidateQueries({ queryKey: ['vouchers', routerId] });
      setConfirmBatch(null);
      setBatchPreview(null);
      setDeleteResult(result);
    } catch (e) {
      reportSilent('fichiers.delete-batch', e, { routerId, batchId: confirmBatch.id });
      setError(extractErrorMessage(e));
    } finally {
      setDeleteBusy(false);
    }
  }

  async function openCleanup() {
    setConfirmCleanup(true);
    setCleanupPreview(null);
    setCleanupPreviewError(null);
    setCleanupPreviewLoading(true);
    try {
      const preview = await api.routers.previewCleanup(routerId);
      setCleanupPreview(preview);
    } catch (e) {
      reportSilent('fichiers.preview-cleanup', e, { routerId });
      setCleanupPreviewError(extractErrorMessage(e));
    } finally {
      setCleanupPreviewLoading(false);
    }
  }

  async function cleanupConfirmed() {
    setCleanupBusy(true);
    setError(null);
    try {
      const result = await api.routers.cleanupVouchers(routerId);
      await qc.invalidateQueries({ queryKey: ['batches', routerId] });
      await qc.invalidateQueries({ queryKey: ['vouchers', routerId] });
      setConfirmCleanup(false);
      setCleanupPreview(null);
      setDeleteResult(result);
    } catch (e) {
      reportSilent('fichiers.cleanup', e, { routerId });
      setError(extractErrorMessage(e));
    } finally {
      setCleanupBusy(false);
    }
  }

  // Lit les tickets déjà présents sur le routeur AVANT confirmation : l'opérateur
  // voit ce qui sera repris et ce qui est écarté. Lecture seule côté routeur.
  async function openImport() {
    setConfirmImport(true);
    setImportPreview(null);
    setImportPreviewError(null);
    setImportPreviewLoading(true);
    setLanScan(null);
    try {
      if (routerQuery.data?.mode === 'REMOTE') {
        setImportPreview(await api.routers.previewRouterImport(routerId));
      } else {
        const scan = await scanLanImport(routerId);
        setLanScan(scan);
        setImportPreview(scan.preview);
      }
    } catch (e) {
      if (e instanceof LanImportBlockedError) {
        setImportPreviewError(t(e.messageKey));
      } else {
        reportSilent('fichiers.preview-import', e, { routerId });
        setImportPreviewError(extractErrorMessage(e));
      }
    } finally {
      setImportPreviewLoading(false);
    }
  }

  function closeImport() {
    setConfirmImport(false);
    setImportPreview(null);
    setImportPreviewError(null);
    setLanScan(null);
  }

  async function importConfirmed() {
    setImportBusy(true);
    setError(null);
    try {
      const result = lanScan
        ? await runLanImport(routerId, lanScan)
        : await api.routers.importRouterTickets(routerId);
      await qc.invalidateQueries({ queryKey: ['batches', routerId] });
      await qc.invalidateQueries({ queryKey: ['vouchers', routerId] });
      setImportedCount(result.imported);
    } catch (e) {
      reportSilent('fichiers.import', e, { routerId });
      setError(extractErrorMessage(e));
    } finally {
      closeImport();
      setImportBusy(false);
    }
  }

  const routerName = routerQuery.data?.alias || routerQuery.data?.identity || '';
  // Lots épuisés (plus rien à vendre) rangés à part : la liste ne montre que ce qui se vend encore.
  const allBatches = batchesQuery.data ?? [];
  const archivedBatches = allBatches.filter(isArchived);
  const activeBatches = allBatches.filter((b) => !isArchived(b));
  const listed = showArchive ? archivedBatches : activeBatches;
  const months = monthOptions(listed);
  const groups = groupByMonth(listed, sort, month);
  const monthDate = (key: string) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1);
  const monthShort = (key: string) => {
    const label = monthDate(key).toLocaleDateString(i18n.language, { month: 'short', year: 'numeric' });
    return label.charAt(0).toUpperCase() + label.slice(1);
  };
  const monthLong = (key: string) => {
    const label = monthDate(key).toLocaleDateString(i18n.language, { month: 'long', year: 'numeric' });
    return label.charAt(0).toUpperCase() + label.slice(1);
  };
  const dayTime = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const stateStyle = (r: BatchRow): { text: string; color: string } =>
    r.archived
      ? { text: t('rapport.lotSoldOut'), color: theme.textMuted }
      : (r.state === 'completed' || r.state === 'partial') && r.sellable != null
        ? { text: t('rapport.lotSellable', { count: r.sellable }), color: theme.success }
        : r.state === 'completed'
      ? { text: t('rapport.lotReady'), color: theme.success }
      : r.state === 'partial'
        ? { text: t('rapport.lotPartial', { available: r.available, requested: r.requested }), color: theme.warning }
        : r.state === 'generating'
          ? { text: t('rapport.lotGenerating'), color: theme.primary }
          : r.state === 'failed'
            ? { text: t('rapport.lotFailed'), color: theme.danger }
            : { text: t('rapport.lotEmpty'), color: theme.textMuted };

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('fichiers.screenTitle')} back />
      <FlatList
        data={view === 'tickets' ? shownVouchers.slice(0, shownCount) : []}
        keyExtractor={(v) => v.id}
        contentContainerStyle={{ padding: 16, paddingBottom: navHeight }}
        ItemSeparatorComponent={VoucherSeparator}
        // Liste virtualisée : seuls les tickets proches de l'écran sont montés
        // (chaque TicketCard = ~25 vues + un QR SVG ; 331 tickets montés d'un coup
        // = ~12 000 vues / ~800 Mo → OOM).
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        windowSize={5}
        ListHeaderComponent={
          <View style={{ gap: 16, paddingBottom: 16 }}>
        {/* Vue : les lots d'abord (ce qu'on distribue), les tickets un par un à part. */}
        <View accessibilityRole="tablist" style={{ flexDirection: 'row', height: 44, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, padding: 3 }}>
          {(['lots', 'tickets'] as const).map((m) => {
            const on = view === m;
            return (
              <View key={m} style={{ flex: 1 }}>
                <Press accessibilityRole="tab" selected={on} onPress={() => setView(m)} style={{ flex: 1, borderRadius: 7, backgroundColor: on ? theme.surfaceAlt : 'transparent' }}>
                  <View style={{ flex: 1, minHeight: 36, alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: on ? theme.text : theme.textMuted, fontSize: 14, fontWeight: on ? '700' : '500' }}>
                      {m === 'lots'
                        ? t('fichiers.viewLots', { count: activeBatches.length })
                        : t('fichiers.viewTickets2', { count: vouchers.length })}
                    </Text>
                  </View>
                </Press>
              </View>
            );
          })}
        </View>

        {routerQuery.data ? (
          <Press
            accessibilityLabel={t('fichiers.importTitle')}
            onPress={openImport}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              alignSelf: 'flex-start',
              gap: 6,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 10,
              backgroundColor: withAlpha(theme.primary, 0.08),
            }}
          >
            <Ionicons name="download-outline" size={15} color={theme.primary} />
            <Text style={{ color: theme.primary, fontSize: 12, fontWeight: '700' }}>
              {t('fichiers.importTitle')}
            </Text>
          </Press>
        ) : null}

        {error ? <Banner tone="danger">{error}</Banner> : null}

        {importedCount !== null ? (
          <Banner tone="success">
            <View style={{ gap: 8 }}>
              <Text style={{ color: theme.text, fontWeight: '700' }}>
                {t('fichiers.importDone', { count: importedCount })}
              </Text>
              <Button
                title={t('fichiers.cleanupDoneButton')}
                variant="ghost"
                onPress={() => setImportedCount(null)}
              />
            </View>
          </Banner>
        ) : null}

        {deleteResult ? (
          <Banner tone={deleteResult.routerCleanupFailed > 0 ? 'warning' : 'success'}>
            <View style={{ gap: 8 }}>
              <Text style={{ color: theme.text, fontWeight: '700' }}>
                {deleteResult.routerCleanupFailed > 0 ? t('fichiers.cleanupDoneWithNotes') : t('fichiers.cleanupDone')}
              </Text>
              <Text style={{ color: theme.text }}>{t('fichiers.cleanupSummaryDeleted', { count: deleteResult.deleted })}</Text>
              {deleteResult.keptForHistory > 0 ? (
                <Text style={{ color: theme.text }}>{t('fichiers.cleanupSummaryHistory', { count: deleteResult.keptForHistory })}</Text>
              ) : null}
              {deleteResult.connectedNow > 0 ? (
                <Text style={{ color: theme.text }}>{t('fichiers.cleanupSummaryConnected', { count: deleteResult.connectedNow })}</Text>
              ) : null}
              {deleteResult.routerCleanupFailed > 0 ? (
                <Text style={{ color: theme.text }}>{t('fichiers.cleanupSummaryFailed', { count: deleteResult.routerCleanupFailed })}</Text>
              ) : null}
              <Button title={t('fichiers.cleanupDoneButton')} variant="ghost" onPress={() => setDeleteResult(null)} />
            </View>
          </Banner>
        ) : null}

        {view === 'lots' ? (
          batchesQuery.isLoading ? (
            <View style={{ gap: 8 }}>
              <Skeleton height={56} />
              <Skeleton height={56} />
              <Skeleton height={56} />
            </View>
          ) : batchesQuery.isError && !batchesQuery.data ? (
            <ErrorState message={extractErrorMessage(batchesQuery.error)} onRetry={() => batchesQuery.refetch()} retrying={batchesQuery.isRefetching} />
          ) : !batchesQuery.data?.length ? (
            <Empty icon="folder-open-outline" text={t('fichiers.noBatch')} />
          ) : (
            <View style={{ gap: 16 }}>
              {showArchive ? (
                <View style={{ gap: 6 }}>
                  <Press accessibilityRole="button" onPress={() => { setShowArchive(false); setMonth(null); setOpenBatch(null); }}>
                    <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Ionicons name="arrow-back" size={18} color={theme.primary} />
                      <Text style={{ color: theme.primary, fontSize: 15, fontWeight: '600' }}>{t('fichiers.backToActive', { count: activeBatches.length })}</Text>
                    </View>
                  </Press>
                  <Text style={{ color: theme.text, fontSize: 18, fontWeight: '700' }}>{t('fichiers.archiveTitle', { count: archivedBatches.length })}</Text>
                  <Text style={{ color: theme.textMuted, fontSize: 13, lineHeight: 18 }}>{t('fichiers.archiveExplain')}</Text>
                </View>
              ) : null}

              {/* Mois : une puce par mois réellement présent, avec son nombre de lots. */}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {[{ key: null as string | null, lots: listed.length }, ...months].map((m) => {
                  const on = month === m.key;
                  return (
                    <Press key={m.key ?? 'all'} accessibilityRole="radio" selected={on} onPress={() => setMonth(m.key)}>
                      <View
                        style={{
                          minHeight: 40,
                          paddingHorizontal: 14,
                          borderRadius: 20,
                          borderWidth: 1,
                          borderColor: on ? theme.primary : theme.border,
                          backgroundColor: on ? withAlpha(theme.primary, 0.16) : theme.surface,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <Text style={{ color: theme.text, fontSize: 14, fontWeight: on ? '700' : '500' }}>
                          {m.key ? monthShort(m.key) : t('fichiers.allMonths')}
                        </Text>
                        <Text style={{ color: theme.textMuted, fontSize: 13 }}>{m.lots}</Text>
                      </View>
                    </Press>
                  );
                })}
              </ScrollView>

              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={{ color: theme.textMuted, fontSize: 13, flex: 1 }} numberOfLines={1}>
                  {routerName}
                </Text>
                <Press accessibilityLabel={t('rapport.batchSortA11y', { sort: t(`rapport.batchSort_${sort}`) })} onPress={() => setSort(nextBatchSort(sort))}>
                  <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 8 }}>
                    <Ionicons name="swap-vertical" size={16} color={theme.primary} />
                    <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '600' }}>{t(`rapport.batchSort_${sort}`)}</Text>
                  </View>
                </Press>
              </View>

              {groups.map((g) => (
                <View key={g.key} style={{ gap: 6 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }}>
                    <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700' }}>{monthLong(g.key)}</Text>
                    <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                      {t('fichiers.lotsCount', { count: g.items.length })} · {t('fichiers.ticketsCount', { count: g.tickets })}
                    </Text>
                  </View>
                  <View style={{ borderRadius: 12, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, overflow: 'hidden' }}>
                    {g.items.map((b, i) => {
                      const row = toBatchRow(b);
                      const st = stateStyle(row);
                      const open = openBatch === b.id;
                      const isActive = busy?.batchId === b.id;
                      const canShare = row.available > 0 && row.state !== 'generating';
                      return (
                        <View key={b.id} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: theme.border }}>
                          <Press
                            accessibilityHint={t('fichiers.lotOpenHint')}
                            accessibilityLabel={`${t('rapport.batchTitle', { plan: row.planName, count: row.titleCount })}, ${st.text}`}
                            onPress={() => setOpenBatch(open ? null : b.id)}
                            scaleTo={0.99}
                          >
                            <View style={{ minHeight: 60, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                              <View style={{ flex: 1, gap: 2 }}>
                                <Text numberOfLines={1} style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>
                                  {t('rapport.batchTitle', { plan: row.planName, count: row.titleCount })}
                                </Text>
                                <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: 13 }}>
                                  {t('rapport.batchSeq', { seq: row.seq })} · {dayTime(row.createdAt)}
                                </Text>
                              </View>
                              <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: withAlpha(st.color, 0.14) }}>
                                <Text style={{ color: st.color, fontSize: 12, fontWeight: '600' }}>{st.text}</Text>
                              </View>
                              <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={theme.textMuted} />
                            </View>
                          </Press>
                          {open ? (
                            <View style={{ paddingHorizontal: 14, paddingBottom: 14, gap: 10 }}>
                              {canShare ? (
                                <View style={{ flexDirection: 'row', gap: 8 }}>
                                  <ActionButton icon="share-outline" label={t('common.share')} color={theme.primary} onPress={() => batchAction(b, 'share')} disabled={isActive} loading={isActive && busy?.kind === 'share'} />
                                  <ActionButton icon="print-outline" label={t('common.print')} color={theme.primary} onPress={() => batchAction(b, 'print')} disabled={isActive} loading={isActive && busy?.kind === 'print'} />
                                  <ActionButton icon="download-outline" label={t('tickets.formatPdf')} color={theme.primary} onPress={() => batchAction(b, 'download')} disabled={isActive} loading={isActive && busy?.kind === 'download'} />
                                </View>
                              ) : (
                                <Text style={{ color: theme.textMuted, fontSize: 13 }}>{t('fichiers.lotNoDistributable')}</Text>
                              )}
                              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                                {row.available > 0 ? (
                                  <Press accessibilityRole="button" onPress={() => router.push({ pathname: '/lot-tickets', params: { routerId, batchId: b.id, batchSeq: String(b.seq) } })} disabled={busy !== null}>
                                    <View style={{ minHeight: 44, justifyContent: 'center' }}>
                                      <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '600' }}>{t('fichiers.viewCodesOfLot', { count: row.available })}</Text>
                                    </View>
                                  </Press>
                                ) : <View />}
                                <Press accessibilityLabel={t('fichiers.deleteBatch')} onPress={() => openDeleteBatch(b)} disabled={busy !== null}>
                                  <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                    <Ionicons name="trash-outline" size={16} color={theme.danger} />
                                    <Text style={{ color: theme.danger, fontSize: 14, fontWeight: '600' }}>{t('common.delete')}</Text>
                                  </View>
                                </Press>
                              </View>
                            </View>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                </View>
              ))}

              {!showArchive && !groups.length ? <Empty icon="checkmark-done-outline" text={t('fichiers.noActiveLot')} /> : null}

              {!showArchive && archivedBatches.length ? (
                <Press accessibilityRole="button" onPress={() => { setShowArchive(true); setMonth(null); setOpenBatch(null); }}>
                  <View style={{ minHeight: 56, borderRadius: 12, borderWidth: 1, borderColor: theme.border, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <Ionicons name="archive-outline" size={20} color={theme.textMuted} />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>{t('fichiers.archiveEntry')}</Text>
                      <Text style={{ color: theme.textMuted, fontSize: 13 }}>{t('fichiers.archiveEntrySub', { count: archivedBatches.length })}</Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
                  </View>
                </Press>
              ) : null}

              {/* Action rare et destructive : en bas, sans couleur d'alerte tant qu'on ne la touche pas. */}
              <Press accessibilityLabel={t('fichiers.cleanupTitle')} onPress={openCleanup}>
                <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                  <Ionicons name="sparkles-outline" size={15} color={theme.textMuted} />
                  <Text style={{ color: theme.textMuted, fontSize: 14 }}>{t('fichiers.cleanupTitle')}</Text>
                </View>
              </Press>
            </View>
          )
        ) : vouchersQuery.isLoading ? (
          <Text style={{ color: theme.textMuted, fontSize: 13 }}>{t('common.loading')}</Text>
        ) : !vouchersQuery.data?.length ? (
          <Empty icon="key-outline" text={t('fichiers.noCode')} />
        ) : (
          <View style={{ gap: 8 }}>
            <View style={{ height: 48, borderRadius: 10, borderWidth: 1, borderColor: codeQuery ? theme.primary : theme.border, backgroundColor: theme.surface, flexDirection: 'row', alignItems: 'center', paddingLeft: 12, gap: 8 }}>
              <Ionicons name="search" size={18} color={theme.textMuted} />
              <TextInput
                accessibilityLabel={t('fichiers.searchCodeA11y')}
                value={codeQuery}
                onChangeText={(v) => {
                  setCodeQuery(v);
                  setShownCount(VOUCHERS_PAGE);
                }}
                placeholder={t('fichiers.searchCodePlaceholder')}
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={{ flex: 1, color: theme.text, fontSize: 16, paddingVertical: 8 }}
              />
              {codeQuery ? (
                <Press accessibilityLabel={t('fichiers.searchClear')} onPress={() => setCodeQuery('')}>
                  <View style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="close-circle" size={18} color={theme.textMuted} />
                  </View>
                </Press>
              ) : null}
            </View>
            <Text style={{ color: theme.textMuted, fontSize: 13 }}>
              {codeQuery ? t('fichiers.searchResults', { count: shownVouchers.length }) : t('fichiers.searchHint')}
            </Text>
          </View>
        )}
          </View>
        }
        ListFooterComponent={
          view === 'tickets' && shownVouchers.length > shownCount ? (
            <View style={{ paddingTop: 16 }}>
              <Button
                title={t('fichiers.showMore', { count: shownVouchers.length - shownCount })}
                variant="ghost"
                onPress={() => setShownCount((c) => c + VOUCHERS_PAGE)}
              />
            </View>
          ) : null
        }
        renderItem={({ item: v }) => {
          const plan = plansQuery.data?.find((p) => p.id === v.planId);
          const provisioned = v.provisioned === true;
          const open = openTicket === v.id;
          const canRevoke = v.status !== 'REVOKED' && v.status !== 'ACTIVE';
          const canDelete = v.status !== 'ACTIVE';
          return (
            <View style={{ borderRadius: 12, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
              {/* Une ligne par ticket : le code d'abord, le QR reste dans les PDF et le partage. */}
              <Press
                accessibilityHint={t('fichiers.ticketOpenHint')}
                accessibilityLabel={`${provisioned ? v.code : t('fichiers.voucherUnavailable')}, ${voucherStatusLabel(t, v.status)}`}
                onPress={() => setOpenTicket(open ? null : v.id)}
                scaleTo={0.99}
              >
                <View style={{ minHeight: 56, paddingHorizontal: 14, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ color: provisioned ? theme.text : theme.warning, fontSize: 16, fontWeight: '600', fontFamily: provisioned ? theme.mono : undefined, letterSpacing: provisioned ? 0.5 : 0 }}>
                      {provisioned ? v.code : t('fichiers.voucherUnavailable')}
                    </Text>
                    <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: 13 }}>
                      {plan ? `${plan.name} · ${plan.priceXof.toLocaleString('fr-FR')} FCFA` : t('fichiers.voucherNotProvisioned')}
                    </Text>
                  </View>
                  <Badge label={voucherStatusLabel(t, v.status)} tone={STATUS_TONE[v.status]} />
                  <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={theme.textMuted} />
                </View>
              </Press>
              {open ? (
                <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingBottom: 12 }}>
                  {provisioned ? (
                    <ActionButton icon="share-outline" label={t('common.share')} color={theme.primary} onPress={() => shareCodes([v])} />
                  ) : null}
                  {canRevoke ? (
                    <ActionButton icon="ban-outline" label={t('common.revoke')} color={theme.danger} onPress={() => setConfirmRevoke(v)} />
                  ) : null}
                  {canDelete ? (
                    <ActionButton icon="trash-outline" label={t('common.delete')} color={theme.danger} onPress={() => setConfirmVoucher(v)} />
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        }}
      />
      <BottomNav active="fichiers" />

      <ConfirmDialog
        visible={confirmRevoke !== null}
        icon="ban-outline"
        title={t('fichiers.revokeTitle')}
        message={t('fichiers.revokeMessage', { code: confirmRevoke?.code ?? '' })}
        confirmLabel={t('common.revoke')}
        tone="danger"
        busy={revokeBusy}
        focusCancel
        onConfirm={() => confirmRevoke && void revoke(confirmRevoke.id)}
        onCancel={() => setConfirmRevoke(null)}
      />

      <ConfirmDialog
        visible={confirmVoucher !== null}
        icon="trash-outline"
        title={t('fichiers.deleteTicketTitle')}
        message={t('fichiers.deleteTicketMessage', { code: confirmVoucher?.code ?? '' })}
        confirmLabel={t('common.delete')}
        tone="danger"
        busy={deleteBusy}
        onConfirm={deleteVoucherConfirmed}
        onCancel={() => setConfirmVoucher(null)}
      />

      <ConfirmDialog
        visible={confirmBatch !== null}
        icon="trash-outline"
        title={t('fichiers.deleteBatchTitle')}
        message={
          batchPreviewLoading
            ? t('fichiers.deleteBatchAnalyzing')
            : batchPreviewError
              ? `${t('fichiers.deleteBatchPreviewError')}
${batchPreviewError}`
              : batchPreview
                ? buildDeletionMessage(t, 'fichiers.deleteBatchMessageEligible', batchPreview)
                : t('fichiers.deleteBatchAnalyzing')
        }
        confirmLabel={
          batchPreview
            ? t('fichiers.deleteBatchConfirmLabel', { count: batchPreview.eligible })
            : batchPreviewLoading
              ? t('common.delete')
              : t('common.retry')
        }
        tone={batchPreview ? 'danger' : 'primary'}
        busy={deleteBusy || batchPreviewLoading}
        focusCancel
        onConfirm={() => {
          // Sans analyse réussie, « confirmer » relance l'analyse : jamais de suppression à l'aveugle.
          if (batchPreview) void deleteBatchConfirmed();
          else if (confirmBatch) void openDeleteBatch(confirmBatch);
        }}
        onCancel={() => {
          setConfirmBatch(null);
          setBatchPreview(null);
          setBatchPreviewError(null);
        }}
      />

      <ConfirmDialog
        visible={confirmCleanup}
        icon="sparkles-outline"
        title={t('fichiers.cleanupConfirmTitle')}
        message={
          cleanupPreviewLoading
            ? t('fichiers.cleanupAnalyzing')
            : cleanupPreviewError
              ? `${t('fichiers.cleanupPreviewError')}\n${cleanupPreviewError}`
              : cleanupPreview
                ? buildDeletionMessage(t, 'fichiers.cleanupMessageEligible', cleanupPreview)
                : t('fichiers.cleanupAnalyzing')
        }
        confirmLabel={
          cleanupPreview
            ? t('fichiers.cleanupConfirmLabel', { count: cleanupPreview.eligible })
            : t('common.delete')
        }
        tone="danger"
        busy={cleanupBusy || cleanupPreviewLoading}
        focusCancel
        onConfirm={() => {
          if (cleanupPreview) void cleanupConfirmed();
        }}
        onCancel={() => {
          setConfirmCleanup(false);
          setCleanupPreview(null);
          setCleanupPreviewError(null);
        }}
      />

      <ConfirmDialog
        visible={confirmImport}
        icon="download-outline"
        title={t('fichiers.importConfirmTitle')}
        message={
          importPreviewError
            ? `${t('fichiers.importPreviewError')}\n${importPreviewError}`
            : importPreview
              ? buildImportMessage(t, importPreview)
              : t('fichiers.importAnalyzing')
        }
        confirmLabel={
          importPreview
            ? importPreview.importable > 0
              ? t('fichiers.importConfirmLabel', { count: importPreview.importable })
              : t('common.close')
            : t('common.retry')
        }
        tone="primary"
        busy={importBusy || importPreviewLoading}
        onConfirm={() => {
          // Sans lecture réussie, « confirmer » relance la lecture ; rien à importer → ferme.
          if (!importPreview) void openImport();
          else if (importPreview.importable > 0) void importConfirmed();
          else closeImport();
        }}
        onCancel={closeImport}
      />
    </View>
  );
}
