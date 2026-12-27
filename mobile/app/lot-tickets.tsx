export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useEffect, useMemo, useState } from 'react';
import { FlatList, Share, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, extractErrorMessage, type VoucherSearchItem } from '@/src/lib/api';
import { printTickets, printTicketsDirect } from '@/src/lib/ticketsPdf';
import { LOT_TICKETS_QUERY, mergePages, normalizeSearch, ticketShareText } from '@/src/lib/ticketSearch';
import { reportSilent } from '@/src/lib/report';
import { Banner, Button, Empty, ErrorState, Field, SkeletonCard, space, type } from '@/src/components/ui';
import { TicketRow, type TicketAction } from '@/src/components/tickets/TicketRow';
import { useTheme } from '@/src/providers/theme-provider';
import { AppHeader } from '@/src/components/AppHeader';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { BatchDistribution } from '@/src/components/cash/BatchDistribution';

const PAGE = 30;

/** Tickets d'un lot : liste paginée, recherche par code, actions par ticket (propriétaire / admin). */
export default function LotTicketsScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const navHeight = useBottomNavHeight();
  const { routerId, batchId, batchSeq } = useLocalSearchParams<{
    routerId: string;
    batchId?: string;
    batchSeq?: string;
  }>();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<{ id: string; kind: TicketAction } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const h = setTimeout(() => setDebounced(normalizeSearch(search)), 350);
    return () => clearTimeout(h);
  }, [search]);

  const query = useInfiniteQuery({
    queryKey: ['voucher-search', routerId, batchId ?? null, debounced ?? null],
    enabled: Boolean(routerId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.routers.searchVouchers(routerId, { q: debounced, batchId, limit: PAGE, cursor: pageParam }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    ...LOT_TICKETS_QUERY,
  });
  const items = useMemo(() => mergePages(query.data?.pages ?? []), [query.data]);

  async function act(v: VoucherSearchItem, kind: TicketAction) {
    setError(null);
    setBusy({ id: v.id, kind });
    try {
      // Le serveur journalise chaque réimpression et refuse (409) un ticket annulé, ou utilisé hors propriétaire.
      const r = await api.routers.reprintVoucher(routerId, v.id);
      if (kind === 'share') {
        // La feuille de partage Android ne rend pas la main avant d'être fermée : on ne bloque pas les boutons dessus.
        Share.share({
          message: ticketShareText({
            code: r.code,
            planName: r.plan.name,
            durationMinutes: r.plan.durationMinutes,
            priceXof: r.plan.priceXof,
          }),
        }).catch((e) => {
          reportSilent('lot-tickets.share', e, { routerId });
          setError(extractErrorMessage(e));
        });
        return;
      }
      const opts = {
        routerName: '',
        planName: r.plan.name,
        durationMinutes: r.plan.durationMinutes,
        priceXof: r.plan.priceXof,
        tickets: [{ code: r.code }],
        batchSeq: batchSeq ? Number(batchSeq) : undefined,
      };
      if (kind === 'print') await printTicketsDirect(opts);
      else await printTickets(opts);
    } catch (e) {
      reportSilent('lot-tickets.action', e, { routerId, kind });
      setError(extractErrorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={batchSeq ? t('fichiers.ticketsOfLot', { seq: batchSeq }) : t('fichiers.viewTickets')} />
      <FlatList
        data={items}
        keyExtractor={(v) => v.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: space.lg, paddingBottom: navHeight }}
        ListHeaderComponent={
          <View style={{ gap: space.md, marginBottom: space.sm }}>
            <Field
              label={t('fichiers.searchTickets')}
              value={search}
              onChangeText={setSearch}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="3d12…"
            />
            {error ? <Banner tone="danger">{error}</Banner> : null}
            {batchId ? <BatchDistribution batchId={batchId} routerId={routerId} /> : null}
            {items.length > 0 ? (
              <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                {t('lotTickets.count', { count: items.length })}
              </Text>
            ) : null}
          </View>
        }
        renderItem={({ item, index }) => (
          <TicketRow
            item={item}
            open={openId === item.id}
            onToggle={() => setOpenId((id) => (id === item.id ? null : item.id))}
            busyAction={busy?.id === item.id ? busy.kind : null}
            locked={busy !== null && busy.id !== item.id}
            onAct={(kind) => act(item, kind)}
            last={index === items.length - 1}
          />
        )}
        ListEmptyComponent={
          query.isLoading ? (
            <View style={{ gap: space.md }}>
              <SkeletonCard lines={1} />
              <SkeletonCard lines={1} />
            </View>
          ) : query.isError ? (
            <ErrorState
              message={extractErrorMessage(query.error)}
              onRetry={() => query.refetch()}
              retrying={query.isRefetching}
            />
          ) : (
            <Empty text={t('fichiers.noTicketFound')} icon="ticket-outline" />
          )
        }
        ListFooterComponent={
          query.hasNextPage ? (
            <View style={{ marginTop: space.md }}>
              <Button
                title={t('fichiers.loadMore')}
                variant="ghost"
                onPress={() => query.fetchNextPage()}
                loading={query.isFetchingNextPage}
              />
            </View>
          ) : null
        }
      />
      <BottomNav />
    </View>
  );
}
