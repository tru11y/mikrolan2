export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useRef, useState } from 'react';
import { FlatList, Share, Text, View } from 'react-native';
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
import {
  Banner,
  Button,
  ConfirmDialog,
  Empty,
  ErrorState,
  icon,
  Press,
  radius,
  Skeleton,
  space,
  type,
  weight,
} from '@/src/components/ui';
import {
  filterByCode,
  isArchived,
  groupByMonth,
  monthOptions,
  nextBatchSort,
  toBatchRow,
  type BatchSort,
} from '@/src/lib/batchList';
import { buildDeletionMessage, monthLabel } from '@/src/lib/filesScreen';
import { formatNumber } from '@/src/lib/format';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';
import { buildImportMessage } from '@/src/lib/routerImport';
import { LanImportBlockedError, runLanImport, scanLanImport, type LanImportScan } from '@/src/lib/routerImportLan';
import { BatchRow, type DistributeKind } from '@/src/components/files/BatchRow';
import { TicketRow } from '@/src/components/files/TicketRow';
import { BatchFilterBar, CodeSearch, ViewSwitch, type FilesView } from '@/src/components/files/FilesToolbar';
import { MaintenanceActions, MonthHeader, ResultBanner } from '@/src/components/files/FilesFooter';

type BatchAction = { batchId: string; kind: DistributeKind } | null;

// Tickets montés à la fois (liste virtualisée).
const VOUCHERS_PAGE = 20;

function VoucherSeparator() {
  return <View style={{ height: space.sm }} />;
}

export default function FichiersScreen() {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const { routerId } = useLocalSearchParams<{ routerId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const navHeight = useBottomNavHeight();
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<FilesView>('lots');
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

  async function batchAction(batch: VoucherBatch, kind: DistributeKind) {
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
      const opts = buildPdfOpts(
        batch,
        codes.map((v) => ({ code: v.code })),
      );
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
      const result = lanScan ? await runLanImport(routerId, lanScan) : await api.routers.importRouterTickets(routerId);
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

  // Lots épuisés (plus rien à vendre) rangés à part : la liste ne montre que ce qui se vend encore.
  const allBatches = batchesQuery.data ?? [];
  const archivedBatches = allBatches.filter(isArchived);
  const activeBatches = allBatches.filter((b) => !isArchived(b));
  const listed = showArchive ? archivedBatches : activeBatches;
  const months = monthOptions(listed);
  const groups = groupByMonth(listed, sort, month);
  const canImport = routerQuery.data ? openImport : null;

  const deleteResultLines = deleteResult
    ? [
        t('fichiers.cleanupSummaryDeleted', { count: deleteResult.deleted }),
        ...(deleteResult.keptForHistory > 0
          ? [t('fichiers.cleanupSummaryHistory', { count: deleteResult.keptForHistory })]
          : []),
        ...(deleteResult.connectedNow > 0
          ? [t('fichiers.cleanupSummaryConnected', { count: deleteResult.connectedNow })]
          : []),
        ...(deleteResult.routerCleanupFailed > 0
          ? [t('fichiers.cleanupSummaryFailed', { count: deleteResult.routerCleanupFailed })]
          : []),
      ]
    : [];

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('fichiers.screenTitle')} back />
      <FlatList
        data={view === 'tickets' ? shownVouchers.slice(0, shownCount) : []}
        keyExtractor={(v) => v.id}
        contentContainerStyle={{ padding: space.lg, paddingBottom: navHeight }}
        ItemSeparatorComponent={VoucherSeparator}
        // Liste virtualisée : seuls les tickets proches de l'écran sont montés
        // (chaque TicketRow reste léger, mais 300 lignes montées d'un coup
        // saturent la mémoire).
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        windowSize={5}
        ListHeaderComponent={
          <View style={{ gap: space.lg, paddingBottom: space.lg }}>
            {/* Vue : les lots d'abord (ce qu'on distribue), les tickets un par un à part. */}
            <ViewSwitch value={view} lots={activeBatches.length} tickets={vouchers.length} onChange={setView} />

            {error ? <Banner tone="danger">{error}</Banner> : null}

            {importedCount !== null ? (
              <ResultBanner
                tone="success"
                title={t('fichiers.importDone', { count: importedCount })}
                lines={[]}
                onDismiss={() => setImportedCount(null)}
              />
            ) : null}

            {deleteResult ? (
              <ResultBanner
                tone={deleteResult.routerCleanupFailed > 0 ? 'warning' : 'success'}
                title={
                  deleteResult.routerCleanupFailed > 0 ? t('fichiers.cleanupDoneWithNotes') : t('fichiers.cleanupDone')
                }
                lines={deleteResultLines}
                onDismiss={() => setDeleteResult(null)}
              />
            ) : null}

            {view === 'lots' ? (
              batchesQuery.isLoading ? (
                <View style={{ gap: space.sm }}>
                  <Skeleton height={60} />
                  <Skeleton height={60} />
                  <Skeleton height={60} />
                </View>
              ) : batchesQuery.isError && !batchesQuery.data ? (
                <ErrorState
                  message={extractErrorMessage(batchesQuery.error)}
                  onRetry={() => batchesQuery.refetch()}
                  retrying={batchesQuery.isRefetching}
                />
              ) : !batchesQuery.data?.length ? (
                <Empty
                  icon="folder-open-outline"
                  text={t('fichiers.noBatch')}
                  action={canImport ? { label: t('fichiers.importTitle'), onPress: canImport } : undefined}
                />
              ) : (
                <View style={{ gap: space.lg }}>
                  {showArchive ? (
                    <View style={{ gap: space.xs + 2 }}>
                      <Press
                        accessibilityRole="link"
                        onPress={() => {
                          setShowArchive(false);
                          setMonth(null);
                          setOpenBatch(null);
                        }}
                      >
                        <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: space.xs + 2 }}>
                          <Ionicons name="arrow-back" size={icon.md - 2} color={theme.primary} />
                          <Text style={{ color: theme.primary, fontSize: type.bodyLg, fontWeight: weight.semibold }}>
                            {t('fichiers.backToActive', { count: activeBatches.length })}
                          </Text>
                        </View>
                      </Press>
                      <Text style={{ color: theme.text, fontSize: type.h2, fontWeight: weight.bold }}>
                        {t('fichiers.archiveTitle', { count: archivedBatches.length })}
                      </Text>
                      <Text style={{ color: theme.textMuted, fontSize: type.caption, lineHeight: 18 }}>
                        {t('fichiers.archiveExplain')}
                      </Text>
                    </View>
                  ) : null}

                  <BatchFilterBar
                    months={months}
                    total={listed.length}
                    month={month}
                    onMonth={setMonth}
                    sort={sort}
                    onSort={() => setSort(nextBatchSort(sort))}
                  />

                  {groups.map((g) => (
                    <View key={g.key} style={{ gap: space.xs + 2 }}>
                      <MonthHeader
                        label={monthLabel(g.key, i18n.language, 'long')}
                        detail={`${t('fichiers.lotsCount', { count: g.items.length })} · ${t('fichiers.ticketsCount', { count: g.tickets })}`}
                      />
                      <View
                        style={{
                          borderRadius: radius.md,
                          borderWidth: 1,
                          borderColor: theme.border,
                          backgroundColor: theme.surface,
                          overflow: 'hidden',
                        }}
                      >
                        {g.items.map((b, i) => (
                          <View key={b.id} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: theme.border }}>
                            <BatchRow
                              row={toBatchRow(b)}
                              open={openBatch === b.id}
                              onToggle={() => setOpenBatch(openBatch === b.id ? null : b.id)}
                              busyKind={busy?.batchId === b.id ? busy.kind : null}
                              locked={busy !== null}
                              onDistribute={(kind) => void batchAction(b, kind)}
                              onViewCodes={() =>
                                router.push({
                                  pathname: '/lot-tickets',
                                  params: { routerId, batchId: b.id, batchSeq: String(b.seq) },
                                })
                              }
                              onDelete={() => void openDeleteBatch(b)}
                            />
                          </View>
                        ))}
                      </View>
                    </View>
                  ))}

                  {!showArchive && !groups.length ? (
                    <Empty icon="checkmark-done-outline" text={t('fichiers.noActiveLot')} />
                  ) : null}

                  {!showArchive && archivedBatches.length ? (
                    <Press
                      accessibilityRole="link"
                      onPress={() => {
                        setShowArchive(true);
                        setMonth(null);
                        setOpenBatch(null);
                      }}
                    >
                      <View
                        style={{
                          minHeight: 56,
                          borderRadius: radius.md,
                          borderWidth: 1,
                          borderColor: theme.border,
                          paddingHorizontal: space.lg - 2,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: space.md,
                        }}
                      >
                        <Ionicons name="archive-outline" size={icon.md} color={theme.textMuted} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={{ color: theme.text, fontSize: type.bodyLg, fontWeight: weight.semibold }}>
                            {t('fichiers.archiveEntry')}
                          </Text>
                          <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                            {t('fichiers.archiveEntrySub', { count: archivedBatches.length })}
                          </Text>
                        </View>
                        <Ionicons name="chevron-forward" size={icon.md - 2} color={theme.textMuted} />
                      </View>
                    </Press>
                  ) : null}

                  {/* Gestes rares et destructifs : tout en bas, jamais en tête de liste. */}
                  <MaintenanceActions onImport={canImport} onCleanup={() => void openCleanup()} />
                </View>
              )
            ) : vouchersQuery.isLoading ? (
              <View style={{ gap: space.sm }}>
                <Skeleton height={56} />
                <Skeleton height={56} />
                <Skeleton height={56} />
              </View>
            ) : vouchersQuery.isError && !vouchersQuery.data ? (
              <ErrorState
                message={extractErrorMessage(vouchersQuery.error)}
                onRetry={() => vouchersQuery.refetch()}
                retrying={vouchersQuery.isRefetching}
              />
            ) : !vouchersQuery.data?.length ? (
              <Empty icon="key-outline" text={t('fichiers.noCode')} />
            ) : (
              <CodeSearch
                value={codeQuery}
                onChange={(v) => {
                  setCodeQuery(v);
                  setShownCount(VOUCHERS_PAGE);
                }}
                resultCount={codeQuery ? shownVouchers.length : null}
              />
            )}
          </View>
        }
        ListFooterComponent={
          view === 'tickets' && shownVouchers.length > shownCount ? (
            <View style={{ paddingTop: space.lg }}>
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
          return (
            <TicketRow
              voucher={v}
              planLabel={plan ? `${plan.name} · ${formatNumber(plan.priceXof, i18n.language)} FCFA` : null}
              open={openTicket === v.id}
              onToggle={() => setOpenTicket(openTicket === v.id ? null : v.id)}
              onShare={() => void shareCodes([v])}
              onRevoke={() => setConfirmRevoke(v)}
              onDelete={() => setConfirmVoucher(v)}
            />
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
          cleanupPreview ? t('fichiers.cleanupConfirmLabel', { count: cleanupPreview.eligible }) : t('common.delete')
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
