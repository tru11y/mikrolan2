export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { api, extractErrorMessage, type RouterItem } from '@/src/lib/api';
import { formatNumber } from '@/src/lib/format';
import { readyTickets } from '@/src/lib/networkList';
import { stockByPlan, type PlanStock } from '@/src/lib/sellStock';
import {
  Banner,
  Button,
  Card,
  Empty,
  ErrorState,
  icon,
  Press,
  radius,
  Row,
  Skeleton,
  SkeletonCard,
  space,
  type,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';
import { RouterStatusDot } from '@/src/components/RouterStatusDot';
import { useBackToDashboard } from '@/src/hooks/use-back-to-dashboard';
import { useActiveRouter } from '@/src/providers/active-router-provider';

/** Pastille « 3 days · 12 » : ce qu'il reste à vendre pour un forfait. */
function StockPill({ stock }: { stock: PlanStock }) {
  const theme = useTheme();
  const { i18n } = useTranslation();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.xs,
        paddingHorizontal: space.sm,
        paddingVertical: 6,
        borderRadius: radius.sm,
        backgroundColor: theme.surfaceAlt,
      }}
    >
      <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.caption }}>
        {stock.name}
      </Text>
      <Text
        style={{
          color: theme.text,
          fontSize: type.caption,
          fontWeight: weight.bold,
          fontVariant: ['tabular-nums'],
        }}
      >
        {formatNumber(stock.count, i18n.language)}
      </Text>
    </View>
  );
}

export default function TicketsScreen() {
  useBackToDashboard();
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const navHeight = useBottomNavHeight();
  const router = useRouter();
  const { activeRouterId } = useActiveRouter();

  const routers = useQuery({
    queryKey: ['routers'],
    queryFn: api.routers.list,
    placeholderData: keepPreviousData,
  });
  const list = routers.data ?? [];
  const batches = useQueries({
    queries: list.map((r) => ({
      queryKey: ['batches', r.id],
      queryFn: () => api.routers.listBatches(r.id),
    })),
  });

  const stockOf = (r: RouterItem) => batches[list.indexOf(r)]?.data;
  const stockPending = (r: RouterItem) => batches[list.indexOf(r)]?.isPending ?? true;
  const totals = list.map((r) => readyTickets(stockOf(r)));
  const total = totals.some((n) => n == null) ? null : totals.reduce((a: number, b) => a + (b ?? 0), 0);

  // On vend sur le routeur en cours, sinon sur un routeur joignable : un
  // routeur hors ligne ne vend rien et ne doit pas occuper la première carte.
  const rank = (r: RouterItem) =>
    r.id === activeRouterId ? 0 : r.health === 'ONLINE' ? 1 : r.health === 'OFFLINE' ? 3 : 2;
  const sorted = [...list].sort(
    (a, b) => rank(a) - rank(b) || (readyTickets(stockOf(b)) ?? 0) - (readyTickets(stockOf(a)) ?? 0),
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader
        title={t('bottomNav.sell')}
        subtitle={
          total == null ? undefined : t('sell.readyTotal', { count: total, n: formatNumber(total, i18n.language) })
        }
      />
      {routers.isLoading ? (
        <View style={{ padding: space.lg, gap: space.md }}>
          <SkeletonCard />
          <SkeletonCard />
        </View>
      ) : routers.isError && list.length === 0 ? (
        <ErrorState
          message={extractErrorMessage(routers.error)}
          onRetry={() => routers.refetch()}
          retrying={routers.isRefetching}
        />
      ) : (
        <ScrollView
          contentContainerStyle={{
            padding: space.lg,
            gap: space.md,
            paddingBottom: navHeight + space.lg,
          }}
          refreshControl={
            <RefreshControl
              refreshing={routers.isRefetching || batches.some((q) => q.isRefetching)}
              onRefresh={() => {
                routers.refetch();
                batches.forEach((q) => q.refetch());
              }}
              tintColor={theme.primary}
            />
          }
        >
          {routers.isError ? <Banner tone="danger">{extractErrorMessage(routers.error)}</Banner> : null}

          {list.length === 0 ? (
            <Empty
              text={t('tickets.addRouterFirst')}
              icon="ticket-outline"
              action={{ label: t('routers.addRouter'), onPress: () => router.push('/add-router') }}
            />
          ) : (
            sorted.map((r) => {
              const ready = readyTickets(stockOf(r));
              const stock = stockByPlan(stockOf(r));
              const empty = ready === 0;
              const name = r.alias || r.identity;
              return (
                <Card
                  key={r.id}
                  style={{
                    gap: space.md,
                    borderWidth: 1,
                    borderColor: empty ? theme.warning : theme.border,
                  }}
                >
                  <Row style={{ gap: space.md }}>
                    <RouterStatusDot health={r.health} />
                    <Text
                      numberOfLines={1}
                      style={{
                        flex: 1,
                        color: theme.text,
                        fontSize: type.bodyLg,
                        fontWeight: weight.bold,
                      }}
                    >
                      {name}
                    </Text>
                  </Row>

                  {stockPending(r) ? (
                    <View style={{ gap: space.sm }}>
                      <Skeleton height={28} width="60%" radius={radius.sm} />
                      <Skeleton height={28} radius={radius.sm} />
                    </View>
                  ) : empty ? (
                    <Row style={{ gap: space.sm, justifyContent: 'flex-start' }}>
                      <Ionicons name="alert-circle-outline" size={icon.sm} color={theme.warning} />
                      <Text style={{ color: theme.warning, fontSize: type.body, fontWeight: weight.semibold }}>
                        {t('sell.outOfStock')}
                      </Text>
                    </Row>
                  ) : (
                    <View style={{ gap: space.sm }}>
                      <Text
                        style={{
                          color: theme.text,
                          fontSize: type.h2,
                          fontWeight: weight.bold,
                          fontVariant: ['tabular-nums'],
                        }}
                      >
                        {ready == null
                          ? t('sell.stockUnknown')
                          : t('sell.ready', { count: ready, n: formatNumber(ready, i18n.language) })}
                      </Text>
                      {stock.length > 0 ? (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
                          {stock.map((s) => (
                            <StockPill key={s.planId} stock={s} />
                          ))}
                        </View>
                      ) : null}
                    </View>
                  )}

                  <Button
                    title={t('sell.create')}
                    onPress={() => router.push({ pathname: '/generate-vouchers', params: { routerId: r.id } })}
                  />

                  <Press
                    accessibilityRole="button"
                    accessibilityLabel={t('sell.viewBatchesFor', { name })}
                    onPress={() => router.push({ pathname: '/fichiers', params: { routerId: r.id } })}
                  >
                    <Row style={{ minHeight: 44, gap: space.sm }}>
                      <Text style={{ flex: 1, color: theme.primary, fontSize: type.body, fontWeight: weight.semibold }}>
                        {t('sell.viewBatches')}
                      </Text>
                      <Ionicons name="chevron-forward" size={icon.sm} color={theme.primary} />
                    </Row>
                  </Press>
                </Card>
              );
            })
          )}

          {list.length > 0 ? (
            <Press
              accessibilityRole="button"
              accessibilityLabel={t('tickets.verifyTicket')}
              onPress={() => router.push('/verify-ticket')}
            >
              <Card>
                <Row style={{ gap: space.md }}>
                  <View
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: radius.sm,
                      backgroundColor: withAlpha(theme.primary, 0.13),
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Ionicons name="shield-checkmark-outline" size={icon.md} color={theme.primary} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ color: theme.text, fontSize: type.body, fontWeight: weight.bold }}>
                      {t('tickets.verifyTicket')}
                    </Text>
                    <Text numberOfLines={2} style={{ color: theme.textMuted, fontSize: type.caption }}>
                      {t('tickets.verifySubtitle')}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={icon.sm} color={theme.textMuted} />
                </Row>
              </Card>
            </Press>
          ) : null}
        </ScrollView>
      )}
      <BottomNav active="tickets" />
    </View>
  );
}
