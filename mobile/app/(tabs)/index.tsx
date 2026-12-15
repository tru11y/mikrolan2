export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { reportSilent } from '@/src/lib/report';
import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { BackHandler, Platform, RefreshControl, ScrollView, StyleSheet, View, Text, Pressable } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { canPurchaseInApp } from '@/src/lib/platformPolicy';
import { DISTRIBUTION } from '@/src/lib/appDistribution';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { api, extractErrorMessage, type RouterHealth, type RouterItem } from '@/src/lib/api';
import { useAuth } from '@/src/providers/auth-provider';
import { useSseLive } from '@/src/providers/live-events-provider';
import { resolveVerifiedLanRoute } from '@/src/lib/lanRouting';
import { formatNumber } from '@/src/lib/format';
import { RouterStatusDot } from '@/src/components/RouterStatusDot';
import { useRevenuePrivacy } from '@/src/hooks/useRevenuePrivacy';
import { useConnectedClients } from '@/src/hooks/useConnectedClients';
import {
  Banner,
  Card,
  Empty,
  ErrorState,
  icon,
  Press,
  radius,
  routerHealth,
  Row,
  Skeleton,
  space,
  type,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';
import { orderForAttention } from '@/src/lib/homeNetwork';
import {
  dismissOfflineAlert,
  isOfflineAlertDismissed,
  OFFLINE_DISMISS_KEY,
  parseDismissMap,
  type DismissMap,
} from '@/src/lib/offlineAlertDismiss';
import { firstName, greetingKey, hourlySales, startSteps } from '@/src/lib/homeWelcome';
import { LastSales } from '@/src/components/home/LastSales';
import { GettingStarted } from '@/src/components/home/GettingStarted';

const LOCAL_PROBE_INTERVAL_MS = 15_000;
const ROUTERS_SHOWN = 3;

type LoadState = 'ready' | 'loading' | 'error';

function SectionLabel({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{ color: theme.textMuted, fontSize: type.micro, fontWeight: weight.semibold, letterSpacing: 0.8, textTransform: 'uppercase' }}
    >
      {children}
    </Text>
  );
}

export default function MaisonScreen() {
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
      return () => sub.remove();
    }, []),
  );
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const navHeight = useBottomNavHeight();
  const { entitlement } = useAuth();
  const sseLive = useSseLive();
  const me = useQuery({ queryKey: ['me'], queryFn: api.auth.me, placeholderData: keepPreviousData });
  const routers = useQuery({
    queryKey: ['routers'],
    queryFn: api.routers.list,
    refetchInterval: sseLive ? false : 15_000,
    placeholderData: keepPreviousData,
  });
  const metrics = useQuery({
    queryKey: ['metrics', 'today'],
    queryFn: () => api.metrics.summary('today'),
    placeholderData: keepPreviousData,
  });
  const overview = useQuery({
    queryKey: ['analytics', 'overview', 'today', undefined, undefined, undefined],
    queryFn: () => api.analytics.overview({ period: 'today' }),
    placeholderData: keepPreviousData,
  });
  const recent = useQuery({
    queryKey: ['metrics', 'clients', 'home'],
    queryFn: () => api.metrics.recentClients(3),
    refetchInterval: sseLive ? false : 30_000,
    placeholderData: keepPreviousData,
  });
  const revenue = useRevenuePrivacy();
  const connected = useConnectedClients(routers.data ?? []);
  const connectedNow = connected.total ?? metrics.data?.activeSessions ?? 0;

  async function toggleRevenue() {
    if (revenue.hidden) await revenue.reveal(t('home.revenueUnlock'));
    else revenue.hide();
  }

  const list: RouterItem[] = routers.data ?? [];

  // Un routeur LOCAL n'est joignable que depuis le LAN du téléphone — le
  // serveur ne peut pas le savoir (health reste UNKNOWN en base). On ne
  // peut physiquement être connecté qu'à un seul LAN à la fois, donc on
  // sonde uniquement celui dont l'hôte correspond au Wi-Fi courant.
  const [localProbe, setLocalProbe] = useState<{
    routerId: string;
    health: RouterHealth;
  } | null>(null);

  const probeLocalRouter = useCallback(async () => {
    // Chaque carte exige SA preuve d'identité : seul le routeur dont `/system/identity` correspond peut
    // consommer ce LAN (deux routeurs peuvent partager 10.10.10.1). Les autres restent sur le snapshot
    // serveur / dernier état connu — jamais l'état d'un autre MikroTik.
    for (const r of list) {
      if (r.mode !== 'LOCAL') continue;
      try {
        const route = await resolveVerifiedLanRoute(r.id);
        if (route.state === 'VERIFIED') {
          setLocalProbe({ routerId: r.id, health: 'ONLINE' });
          return;
        }
      } catch (e) {
        reportSilent('home.local-probe', e, { routerId: r.id });
      }
    }
    setLocalProbe(null);
  }, [list]);

  useFocusEffect(
    useCallback(() => {
      void probeLocalRouter();
      const timer = setInterval(() => void probeLocalRouter(), LOCAL_PROBE_INTERVAL_MS);
      return () => clearInterval(timer);
    }, [probeLocalRouter]),
  );

  const healthOf = useCallback(
    (r: RouterItem): RouterHealth =>
      r.mode === 'LOCAL' && localProbe?.routerId === r.id ? localProbe.health : r.health,
    [localProbe],
  );

  const ordered = orderForAttention(list, healthOf);
  const online = list.filter((r) => healthOf(r) === 'ONLINE').length;
  const [dismissed, setDismissed] = useState<DismissMap>({});
  useEffect(() => {
    AsyncStorage.getItem(OFFLINE_DISMISS_KEY)
      .then((raw) => setDismissed(parseDismissMap(raw)))
      .catch((e) => reportSilent('home.offline-dismiss-read', e));
  }, []);
  const firstOffline = ordered.find(
    (r) => healthOf(r) === 'OFFLINE' && !isOfflineAlertDismissed(dismissed, r.id, r.lastHeartbeat),
  );

  function closeOfflineAlert(r: RouterItem) {
    const next = dismissOfflineAlert(dismissed, r.id, r.lastHeartbeat);
    setDismissed(next);
    AsyncStorage.setItem(OFFLINE_DISMISS_KEY, JSON.stringify(next)).catch((e) =>
      reportSilent('home.offline-dismiss-write', e),
    );
  }
  const trial = entitlement.tier === 'TRIAL' ? entitlement.daysLeft : null;

  const lastSales = (recent.data ?? []).filter((c) => c.redeemedAt != null);
  // Tant qu'aucune vente n'a eu lieu, on guide vers la première ; on ne
  // devine jamais sur une erreur réseau (rien n'est affiché dans ce cas).
  const mayNeedStart = routers.isSuccess && recent.isSuccess && lastSales.length === 0;
  const planQueries = useQueries({
    queries: mayNeedStart
      ? list.map((r) => ({ queryKey: ['plans', r.id], queryFn: () => api.plans.list(r.id) }))
      : [],
  });
  const plansKnown = planQueries.every((q) => q.isSuccess);
  const plansCount = planQueries.reduce((n, q) => n + (q.data?.length ?? 0), 0);
  const steps =
    mayNeedStart && plansKnown ? startSteps({ routers: list.length, plans: plansCount, hasSale: false }) : null;

  function onStartStep(key: 'router' | 'plan' | 'sale') {
    if (key === 'router') router.push('/add-router');
    else if (key === 'plan') router.push({ pathname: '/plans', params: { routerId: ordered[0]?.id } });
    else router.navigate('/(tabs)/tickets');
  }

  const now = new Date();
  const name = firstName(me.data?.user.name, me.data?.tenant.name);
  const headerTitle = name ? t(greetingKey(now.getHours()), { name }) : t('home.todayTitle');
  const headerSubtitle = [
    me.data?.tenant.name,
    now.toLocaleDateString(i18n.language, { weekday: 'long', day: 'numeric', month: 'short' }),
  ]
    .filter(Boolean)
    .join(' · ');
  const hours = hourlySales(overview.data?.peakHours ?? []);
  const maxHour = Math.max(1, ...hours);
  const growth = overview.data?.comparison === 'to_date' ? overview.data.revenueGrowthPercent : null;
  // Conformité App Store + Play : masquer tout CTA d'achat in-app selon la plateforme
  // ET le canal de distribution (ex. build Play sans achat intégré).
  const canPurchase = canPurchaseInApp(Platform.OS, DISTRIBUTION);

  // Une erreur réseau ne doit jamais se lire comme « aucune activité » : on
  // distingue explicitement chargement / erreur sans donnée / erreur avec
  // cache (encore affichable, juste potentiellement pas à jour) / vrai zéro.
  const routersState: LoadState = routers.isLoading ? 'loading' : routers.isError && !routers.data ? 'error' : 'ready';
  const metricsState: LoadState = metrics.isLoading ? 'loading' : metrics.isError && !metrics.data ? 'error' : 'ready';
  const anyStale = (routers.isError && Boolean(routers.data)) || (metrics.isError && Boolean(metrics.data));

  const COUNTRY_REMINDER_DAYS = 15;
  const showCountryReminder = (() => {
    const tenant = me.data?.tenant;
    if (!tenant || tenant.country) return false;
    if (!tenant.lastCountryReminderAt) return true;
    const elapsed = Date.now() - new Date(tenant.lastCountryReminderAt).getTime();
    return elapsed > COUNTRY_REMINDER_DAYS * 86_400_000;
  })();

  async function dismissCountryReminder() {
    try {
      await api.auth.dismissCountryReminder();
      me.refetch();
    } catch (err) { reportSilent('index.dismiss-country-reminder', err); }
  }

  function refreshAll() {
    routers.refetch();
    metrics.refetch();
    overview.refetch();
    connected.refetch();
    recent.refetch();
    me.refetch();
  }

  function offlineAlertText(r: RouterItem): string {
    const name = r.alias || r.identity;
    if (!r.lastHeartbeat) return t('home.routerOffline', { name });
    const time = new Date(r.lastHeartbeat).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' });
    return t('home.routerOfflineSince', { name, time });
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={headerTitle} subtitle={headerSubtitle} />
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.bg }}
        contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: navHeight + space.lg }}
        refreshControl={
          <RefreshControl
            refreshing={routers.isRefetching || metrics.isRefetching}
            onRefresh={refreshAll}
            tintColor={theme.primary}
          />
        }
      >
        {anyStale ? <Banner tone="danger">{t('home.staleWarning')}</Banner> : null}

        {/* Ce qui demande une action passe avant les chiffres. */}
        {firstOffline ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: theme.danger,
              backgroundColor: withAlpha(theme.danger, 0.1),
            }}
          >
            <Press
              accessibilityRole="button"
              accessibilityLabel={`${offlineAlertText(firstOffline)}. ${t('home.see')}`}
              onPress={() => router.push(`/router/${firstOffline.id}`)}
              style={{ flex: 1 }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: space.md,
                  minHeight: 48,
                  paddingLeft: space.md + 2,
                  paddingVertical: space.sm + 2,
                }}
              >
                <Ionicons name="warning-outline" size={icon.md} color={theme.danger} />
                <Text style={{ flex: 1, color: theme.text, fontSize: type.body, fontWeight: weight.medium }}>
                  {offlineAlertText(firstOffline)}
                </Text>
                <Text style={{ color: theme.primary, fontSize: type.body, fontWeight: weight.semibold }}>
                  {t('home.see')}
                </Text>
              </View>
            </Press>
            <Press
              accessibilityRole="button"
              accessibilityLabel={t('home.dismissAlert')}
              onPress={() => closeOfflineAlert(firstOffline)}
            >
              <View style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="close" size={icon.md} color={theme.textMuted} />
              </View>
            </Press>
          </View>
        ) : null}

        {me.data?.user.emailVerified === false ? (
          <Banner tone="warning">
            <Text style={{ color: theme.warning, marginBottom: 8 }}>
              E-mail non vérifié — vérifiez votre adresse pour fiabiliser vos communications.
            </Text>
            <Pressable
              onPress={() =>
                router.push({ pathname: '/verify-email', params: { email: me.data?.user.email ?? '' } })
              }
              style={{ paddingVertical: 4, paddingHorizontal: 12, backgroundColor: theme.warning, borderRadius: radius.sm, alignSelf: 'flex-start' }}
            >
              <Text style={{ color: theme.goldText, fontWeight: '600', fontSize: 13 }}>Vérifier maintenant</Text>
            </Pressable>
          </Banner>
        ) : null}

        {showCountryReminder ? (
          <Banner tone="warning">
            <Text style={{ color: theme.warning, marginBottom: 8 }}>{t('home.countryReminder')}</Text>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <Pressable onPress={() => router.push('/(tabs)/account')} style={{ paddingVertical: 4, paddingHorizontal: 12, backgroundColor: theme.warning, borderRadius: radius.sm }}>
                <Text style={{ color: theme.goldText, fontWeight: '600', fontSize: 13 }}>{t('home.countryReminderAction')}</Text>
              </Pressable>
              <Pressable onPress={dismissCountryReminder} style={{ paddingVertical: 4, paddingHorizontal: 12 }}>
                <Text style={{ color: theme.textMuted, fontSize: 13 }}>{t('home.countryReminderDismiss')}</Text>
              </Pressable>
            </View>
          </Banner>
        ) : null}

        {steps ? (
          <GettingStarted steps={steps} onStep={onStartStep} label={<SectionLabel>{t('home.startTitle')}</SectionLabel>} />
        ) : null}

        {/* Ventes du jour : le chiffre clé, sa tendance et le rythme de la journée. */}
        <Card style={{ gap: space.sm, borderWidth: 1, borderColor: withAlpha(theme.primary, 0.3), overflow: 'hidden' }}>
          <LinearGradient
            pointerEvents="none"
            colors={[withAlpha(theme.primary, 0.16), withAlpha(theme.primary, 0)]}
            start={{ x: 1, y: 0 }}
            end={{ x: 0.3, y: 0.7 }}
            style={StyleSheet.absoluteFill}
          />
          <Row style={{ alignItems: 'center', marginTop: -space.sm }}>
            <SectionLabel>{t('home.salesToday')}</SectionLabel>
            <Press
              accessibilityRole="button"
              accessibilityLabel={revenue.hidden ? t('home.revenueShow') : t('home.revenueHide')}
              onPress={toggleRevenue}
              hitSlop={10}
              style={{ marginRight: -10 }}
            >
              <View style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name={revenue.hidden ? 'eye-off-outline' : 'eye-outline'} size={icon.md} color={theme.textMuted} />
              </View>
            </Press>
          </Row>
          {metricsState === 'loading' ? (
            <Skeleton height={44} width={180} />
          ) : metricsState === 'error' ? (
            <Press accessibilityLabel={t('common.touchToRetry')} onPress={() => metrics.refetch()}>
              <Row style={{ justifyContent: 'flex-start', gap: space.sm }}>
                <Ionicons name="cloud-offline-outline" size={icon.lg} color={theme.textMuted} />
                <View>
                  <Text style={{ color: theme.text, fontSize: type.bodyLg, fontWeight: weight.bold }}>{t('common.unavailable')}</Text>
                  <Text style={{ color: theme.textMuted, fontSize: type.micro }}>{t('common.touchToRetry')}</Text>
                </View>
              </Row>
            </Press>
          ) : (
            <Row style={{ alignItems: 'flex-end', justifyContent: 'flex-start', gap: space.sm }}>
              <Text style={{ color: theme.text, fontSize: 44, lineHeight: 48, fontWeight: weight.heavy, letterSpacing: -1, fontVariant: ['tabular-nums'] }}>
                {revenue.hidden ? '••• •••' : formatNumber(metrics.data?.revenueXof ?? 0, i18n.language)}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: type.title, fontWeight: weight.semibold, marginBottom: 6 }}>
                {t('home.fcfa')}
              </Text>
            </Row>
          )}
          {metricsState === 'ready' && growth != null ? (
            <Row style={{ justifyContent: 'flex-start', gap: space.sm, flexWrap: 'wrap' }}>
              <View
                style={{
                  paddingHorizontal: space.sm,
                  paddingVertical: 2,
                  borderRadius: radius.sm,
                  backgroundColor: withAlpha(growth >= 0 ? theme.success : theme.danger, 0.14),
                }}
              >
                <Text style={{ color: growth >= 0 ? theme.success : theme.danger, fontSize: type.caption, fontWeight: weight.bold, fontVariant: ['tabular-nums'] }}>
                  {growth >= 0 ? '▲' : '▼'} {formatNumber(Math.abs(Math.round(growth)), i18n.language)} %
                </Text>
              </View>
              <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{t('home.trendVsYesterday')}</Text>
            </Row>
          ) : null}
          {metricsState === 'ready' && steps && (metrics.data?.revenueXof ?? 0) === 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{t('home.emptySalesHint')}</Text>
          ) : null}
          {overview.data && hours.some((h) => h > 0) ? (
            <View accessible accessibilityLabel={t('home.salesByHour')} style={{ gap: 4, marginTop: space.xs }}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 40 }}>
                {hours.map((h, i) => (
                  <View
                    key={i}
                    style={{
                      flex: 1,
                      height: Math.max(3, (h / maxHour) * 40),
                      borderRadius: 2,
                      backgroundColor: i === now.getHours() ? theme.primary : h > 0 ? withAlpha(theme.primary, 0.45) : theme.surfaceAlt,
                    }}
                  />
                ))}
              </View>
              <Row>
                {['0 h', '6 h', '12 h', '18 h', '24 h'].map((l) => (
                  <Text key={l} style={{ color: theme.textMuted, fontSize: type.micro }}>{l}</Text>
                ))}
              </Row>
            </View>
          ) : null}
          {metricsState === 'ready' ? (
            <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: theme.border, paddingTop: space.md, marginTop: space.xs }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.text, fontSize: type.h2, fontWeight: weight.bold, fontVariant: ['tabular-nums'] }}>
                  {formatNumber(metrics.data?.ticketsUsed ?? 0, i18n.language)}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                  {t('home.ticketsSoldShort', { count: metrics.data?.ticketsUsed ?? 0 })}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Row style={{ justifyContent: 'flex-start', gap: space.sm }}>
                  <Text style={{ color: theme.text, fontSize: type.h2, fontWeight: weight.bold, fontVariant: ['tabular-nums'] }}>
                    {formatNumber(connectedNow, i18n.language)}
                  </Text>
                  {connectedNow > 0 ? (
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.success }} />
                  ) : null}
                </Row>
                <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                  {t('home.connectedNow', { count: connectedNow })}
                </Text>
              </View>
            </View>
          ) : null}
        </Card>

        {lastSales.length > 0 ? (
          <LastSales
            sales={lastSales}
            onSeeAll={() => router.navigate('/(tabs)/rapport')}
            label={<SectionLabel>{t('home.lastSales')}</SectionLabel>}
          />
        ) : null}

        {/* Mon réseau : routeurs en panne d'abord, c'est eux qu'on vient chercher. */}
        <Card style={{ gap: space.sm, borderWidth: 1, borderColor: theme.border }}>
          <Row>
            <SectionLabel>{t('home.myNetwork')}</SectionLabel>
            {routersState === 'ready' && list.length > 0 ? (
              <Text style={{ color: theme.textMuted, fontSize: type.caption, fontVariant: ['tabular-nums'] }}>
                {t('home.networkSummary', { online, total: list.length })}
              </Text>
            ) : null}
          </Row>
          {routersState === 'loading' ? (
            <View style={{ gap: space.sm }}>
              <Skeleton height={48} radius={radius.md} />
              <Skeleton height={48} radius={radius.md} />
            </View>
          ) : routersState === 'error' ? (
            <ErrorState
              compact
              message={extractErrorMessage(routers.error)}
              onRetry={() => routers.refetch()}
              retrying={routers.isRefetching}
            />
          ) : list.length === 0 ? (
            <Empty
              text={t('home.noRouterYet')}
              icon="git-network-outline"
              action={{ label: t('home.addRouterAction'), onPress: () => router.push('/add-router') }}
            />
          ) : (
            <View>
              {ordered.slice(0, ROUTERS_SHOWN).map((r, i, shown) => {
                const health = healthOf(r);
                const info = routerHealth(t, health);
                return (
                  <Press
                    key={r.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${r.alias || r.identity}, ${info.label}`}
                    accessibilityHint={t('routers.openDashboard')}
                    onPress={() => router.push(`/router/${r.id}`)}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: space.md,
                      minHeight: 52,
                      borderBottomWidth: i < shown.length - 1 ? 1 : 0,
                      borderBottomColor: theme.border,
                    }}
                  >
                    <RouterStatusDot health={health} />
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={1} style={{ color: theme.text, fontSize: type.bodyLg, fontWeight: weight.semibold }}>
                        {r.alias || r.identity}
                      </Text>
                      <Text numberOfLines={1} style={{ color: health === 'OFFLINE' ? theme.danger : theme.textMuted, fontSize: type.caption }}>
                        {info.label}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={icon.sm} color={theme.textMuted} />
                  </Press>
                );
              })}
              {list.length > ROUTERS_SHOWN ? (
                <Press
                  accessibilityRole="button"
                  onPress={() => router.navigate('/(tabs)/routeurs')}
                  style={{ minHeight: 44, justifyContent: 'center' }}
                >
                  <Text style={{ color: theme.primary, fontWeight: weight.semibold, fontSize: type.body }}>
                    {t('home.viewAllRouters', { count: list.length })}
                  </Text>
                </Press>
              ) : null}
            </View>
          )}
        </Card>

        {/* Essai : utile, jamais prioritaire sur les opérations du jour.
            Masqué sur iOS (canPurchase) : ce raccourci mène au paywall /pro
            (achat hors-app), proscrit par les règles App Store. */}
        {trial != null && canPurchase ? (
          <Press
            accessibilityRole="button"
            accessibilityLabel={`${t('home.trialActive')}, ${t('home.trialDaysLeft', { count: trial })}`}
            onPress={() => router.push('/pro')}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.md,
              minHeight: 56,
              paddingHorizontal: space.md + 2,
              borderRadius: radius.md,
              backgroundColor: theme.surfaceAlt,
            }}
          >
            <Ionicons name="time-outline" size={icon.md} color={theme.warning} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontSize: type.body, fontWeight: weight.semibold }}>{t('home.trialActive')}</Text>
              <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{t('home.trialDaysLeft', { count: trial })}</Text>
            </View>
            <Ionicons name="chevron-forward" size={icon.sm} color={theme.textMuted} />
          </Press>
        ) : null}

        {steps ? (
          <Press
            accessibilityRole="button"
            onPress={() => router.push('/support')}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.md,
              minHeight: 56,
              paddingHorizontal: space.md + 2,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: theme.border,
            }}
          >
            <Ionicons name="chatbubble-ellipses-outline" size={icon.md} color={theme.primary} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontSize: type.body, fontWeight: weight.semibold }}>{t('home.helpTitle')}</Text>
              <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{t('home.helpSub')}</Text>
            </View>
            <Ionicons name="chevron-forward" size={icon.sm} color={theme.textMuted} />
          </Press>
        ) : null}
      </ScrollView>
      <BottomNav active="index" />
    </View>
  );
}
