export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { reportSilent } from '@/src/lib/report';
import { useCallback, useState } from 'react';
import { BackHandler, Platform, RefreshControl, ScrollView, View, Text, Pressable } from 'react-native';
import { canPurchaseInApp } from '@/src/lib/platformPolicy';
import { DISTRIBUTION } from '@/src/lib/appDistribution';
import { Link, useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, extractErrorMessage, type Me, type RouterHealth, type RouterItem } from '@/src/lib/api';
import { useAuth } from '@/src/providers/auth-provider';
import { useSseLive } from '@/src/providers/live-events-provider';
import { getLocalCredentials } from '@/src/lib/router-credentials';
import { resolveVerifiedLanRoute } from '@/src/lib/lanRouting';
import { formatNumber } from '@/src/lib/format';
import { withApi } from '@/src/services/mikrotik-lan/MikroTikApiClient';
import { RouterStatusDot } from '@/src/components/RouterStatusDot';
import { useRevenuePrivacy } from '@/src/hooks/useRevenuePrivacy';
import {
  AuroraCard,
  Banner,
  Card,
  Empty,
  ErrorState,
  icon,
  IconChip,
  Press,
  radius,
  routerHealth,
  Row,
  Skeleton,
  space,
  type,
  weight,
  withAlpha,
  type IoniconName,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';

const LOCAL_PROBE_INTERVAL_MS = 15_000;
const LOCAL_PROBE_TIMEOUT_MS = 3_000;

function initialsOf(name?: string): string {
  if (!name) return 'ML';
  const parts = name.trim().split(/\s+/);
  return (parts[0]?.[0] ?? 'M').concat(parts[1]?.[0] ?? '').toUpperCase();
}

type StatState = 'ready' | 'loading' | 'error';

// `flex: 1` et non `width: '48%'` : deux tuiles à 48 % plus une gouttière de
// 12 px débordaient sur un écran de 320 dp et retombaient sur une colonne.
function StatCard({
  label,
  value,
  sub,
  subTone = 'muted',
  icon: iconName,
  iconColor,
  onPress,
  state = 'ready',
}: {
  label: string;
  value: string;
  sub: string;
  subTone?: 'muted' | 'success';
  icon: IoniconName;
  iconColor: string;
  onPress: () => void;
  state?: StatState;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  const subColor = subTone === 'success' ? theme.success : theme.textMuted;
  const a11yValue = state === 'error' ? t('common.unavailable') : `${value}, ${sub}`;
  // `flex: 1` vit sur ce `View`, pas sur `Press` : le style de `Press`
  // s'applique à son `Animated.View` interne, un niveau trop profond pour
  // participer au partage de largeur entre siblings du `Row` parent — sans
  // ce conteneur, les 3 tuiles ne se partageaient pas la largeur également
  // (la plus longue en texte écrasait les autres jusqu'au retour à la ligne
  // lettre par lettre).
  return (
    <View style={{ flex: 1 }}>
      <Press
        accessibilityLabel={`${label}, ${a11yValue}`}
        onPress={onPress}
        style={{
          backgroundColor: theme.surface,
          borderRadius: radius.lg,
          padding: space.lg - 2,
          gap: space.xs + 2,
        }}
      >
        <Row style={{ alignItems: 'flex-start' }}>
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              color: theme.textMuted,
              fontSize: type.caption,
              fontWeight: weight.medium,
            }}
          >
            {label}
          </Text>
          <IconChip name={iconName} color={iconColor} size="sm" />
        </Row>
        {state === 'loading' ? (
          <Skeleton height={26} width="55%" />
        ) : (
          <Text
            style={{
              color: state === 'error' ? theme.textMuted : theme.text,
              fontSize: type.h1,
              fontWeight: weight.heavy,
            }}
          >
            {state === 'error' ? '—' : value}
          </Text>
        )}
        {state === 'loading' ? (
          <Skeleton height={11} width="75%" />
        ) : (
          <Text
            numberOfLines={1}
            style={{
              color: state === 'error' ? theme.danger : subColor,
              fontSize: type.micro,
            }}
          >
            {state === 'error' ? t('common.unavailable') : sub}
          </Text>
        )}
      </Press>
    </View>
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
  const revenue = useRevenuePrivacy();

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

  function healthOf(r: RouterItem): RouterHealth {
    return r.mode === 'LOCAL' && localProbe?.routerId === r.id
      ? localProbe.health
      : r.health;
  }

  const online = list.filter((r) => healthOf(r) === 'ONLINE').length;
  const tenantName = me.data?.tenant?.name ?? 'MikroLan';
  const firstName = tenantName.split(/\s+/)[0];
  const isPro = entitlement.tier === 'PRO';
  const trial = entitlement.tier === 'TRIAL' ? entitlement.daysLeft : null;
  const canPurchase = canPurchaseInApp(Platform.OS, DISTRIBUTION);

  // Une erreur réseau ne doit jamais se lire comme « aucune activité » : on
  // distingue explicitement chargement / erreur sans donnée / erreur avec
  // cache (encore affichable, juste potentiellement pas à jour) / vrai zéro.
  const routersLoading = routers.isLoading;
  const routersErrored = routers.isError && !routers.data;
  const routersStale = routers.isError && Boolean(routers.data);
  const routersState: StatState = routersLoading ? 'loading' : routersErrored ? 'error' : 'ready';

  const metricsLoading = metrics.isLoading;
  const metricsErrored = metrics.isError && !metrics.data;
  const metricsStale = metrics.isError && Boolean(metrics.data);
  const metricsState: StatState = metricsLoading ? 'loading' : metricsErrored ? 'error' : 'ready';

  const anyStale = routersStale || metricsStale;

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
    me.refetch();
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('home.title')} />
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.bg }}
        contentContainerStyle={{
          padding: space.lg,
          gap: space.lg,
          paddingBottom: navHeight,
        }}
        refreshControl={
          <RefreshControl
            refreshing={routers.isRefetching || metrics.isRefetching}
            onRefresh={refreshAll}
            tintColor={theme.primary}
          />
        }
      >
      {/* Une seule bannière pour tout le tableau de bord : inutile de répéter
          le même avertissement sur chaque section touchée par l'erreur. */}
      {anyStale ? (
        <Banner tone="danger">
          {t('home.staleWarning')}
        </Banner>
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
            <Text style={{ color: '#fff', fontWeight: '600', fontSize: 13 }}>Vérifier maintenant</Text>
          </Pressable>
        </Banner>
      ) : null}

      {showCountryReminder ? (
        <Banner tone="warning">
          <Text style={{ color: theme.warning, marginBottom: 8 }}>
            {t('home.countryReminder')}
          </Text>
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            <Pressable onPress={() => router.push('/(tabs)/account')} style={{ paddingVertical: 4, paddingHorizontal: 12, backgroundColor: theme.warning, borderRadius: radius.sm }}>
              <Text style={{ color: '#fff', fontWeight: '600', fontSize: 13 }}>{t('home.countryReminderAction')}</Text>
            </Pressable>
            <Pressable onPress={dismissCountryReminder} style={{ paddingVertical: 4, paddingHorizontal: 12 }}>
              <Text style={{ color: theme.textMuted, fontSize: 13 }}>{t('home.countryReminderDismiss')}</Text>
            </Pressable>
          </View>
        </Banner>
      ) : null}

      {/* Résumé opérationnel : identité du compte, pas de statut inventé. */}
      <Card>
        <Row>
          <Row style={{ gap: space.md, flex: 1, justifyContent: 'flex-start' }}>
            <View
              style={{
                width: 48,
                height: 48,
                borderRadius: radius.lg,
                backgroundColor: theme.primary,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text
                style={{
                  color: theme.primaryText,
                  fontWeight: weight.heavy,
                  fontSize: type.title,
                }}
              >
                {initialsOf(tenantName)}
              </Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text
                numberOfLines={1}
                style={{ color: theme.text, fontSize: type.title, fontWeight: weight.bold }}
              >
                {t('home.welcomeUser', { name: firstName })}
              </Text>
              <Text
                numberOfLines={1}
                style={{ color: theme.textMuted, fontSize: type.caption, marginTop: 2 }}
              >
                {tenantName}
              </Text>
            </View>
          </Row>
          <Press
            accessibilityLabel={t('home.viewProfile')}
            onPress={() => router.push('/(tabs)/account')}
            style={{
              paddingHorizontal: space.lg - 2,
              paddingVertical: space.sm,
              borderRadius: radius.md,
              backgroundColor: theme.surfaceAlt,
            }}
          >
            <Text style={{ color: theme.textMuted, fontSize: type.caption, fontWeight: weight.semibold }}>
              {t('home.profile')}
            </Text>
          </Press>
        </Row>
      </Card>

      {/* Indicateur financier principal — seul bloc en dégradé de l'écran. */}
      <AuroraCard>
        <Row>
          <Text style={{ color: theme.primaryText, fontWeight: weight.semibold, opacity: 0.9 }}>
            {t('home.revenueToday')}
          </Text>
          <Press
            accessibilityRole="button"
            accessibilityLabel={revenue.hidden ? t('home.revenueShow') : t('home.revenueHide')}
            onPress={toggleRevenue}
            hitSlop={10}
            style={{
              width: 34,
              height: 34,
              borderRadius: radius.md,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: withAlpha(theme.onStrong, 0.18),
            }}
          >
            <Ionicons
              name={revenue.hidden ? 'eye-off-outline' : 'eye-outline'}
              size={icon.md}
              color={theme.primaryText}
            />
          </Press>
        </Row>
        {metricsState === 'loading' ? (
          <View style={{ marginTop: space.sm + 2 }}>
            <Skeleton
              height={40}
              width={170}
              style={{ backgroundColor: withAlpha(theme.onStrong, 0.25) }}
            />
          </View>
        ) : metricsState === 'error' ? (
          <Press
            accessibilityLabel={t('common.unavailable')}
            onPress={() => metrics.refetch()}
            style={{ marginTop: space.sm + 2 }}
          >
            <Row style={{ justifyContent: 'flex-start', gap: space.sm }}>
              <Ionicons name="cloud-offline-outline" size={icon.lg} color={theme.primaryText} />
              <View>
                <Text style={{ color: theme.primaryText, fontSize: type.bodyLg, fontWeight: weight.bold }}>
                  {t('common.unavailable')}
                </Text>
                <Text style={{ color: theme.primaryText, opacity: 0.8, fontSize: type.micro }}>
                  {t('common.touchToRetry')}
                </Text>
              </View>
            </Row>
          </Press>
        ) : (
          <Row style={{ alignItems: 'flex-end', justifyContent: 'flex-start', marginTop: space.sm + 2 }}>
            <Text style={{ color: theme.primaryText, fontSize: type.hero, fontWeight: weight.heavy }}>
              {revenue.hidden ? '••• •••' : formatNumber(metrics.data?.revenueXof ?? 0, i18n.language)}
            </Text>
            <Text
              style={{
                color: theme.primaryText,
                opacity: 0.8,
                marginBottom: space.sm,
                marginLeft: space.sm,
                fontWeight: weight.semibold,
              }}
            >
              {t('home.fcfa')}
            </Text>
          </Row>
        )}
        {metricsState === 'ready' ? (
          <Text style={{ color: theme.primaryText, opacity: 0.8, fontSize: type.caption, marginTop: space.xs }}>
            {t('home.ticketsSold', { count: metrics.data?.ticketsUsed ?? 0 })} ·{' '}
            {t('home.activeSessions', { count: metrics.data?.activeSessions ?? 0 })}
          </Text>
        ) : null}
      </AuroraCard>

      {/* État des routeurs — aperçu, pas une copie de l'écran Routeurs. */}
      <Card style={{ gap: space.md }}>
        <Row>
          <Row style={{ gap: space.sm, justifyContent: 'flex-start' }}>
            <Ionicons name="hardware-chip" size={icon.md} color={theme.primary} />
            <Text style={{ color: theme.text, fontWeight: weight.bold, fontSize: type.bodyLg }}>
              {t('home.myRouters')}
            </Text>
          </Row>
          <Press
            accessibilityLabel={t('home.addRouterAction')}
            accessibilityHint={t('home.addRouterAction')}
            onPress={() => router.push('/add-router')}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.xs,
              paddingHorizontal: space.md,
              paddingVertical: space.sm,
              borderRadius: radius.sm,
              backgroundColor: theme.primary,
            }}
          >
            <Ionicons name="add" size={icon.sm} color={theme.primaryText} />
            <Text style={{ color: theme.primaryText, fontWeight: weight.bold, fontSize: type.caption }}>
              {t('home.addRouter')}
            </Text>
          </Press>
        </Row>

        {routersState === 'ready' && list.length > 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
            {t('home.routersOnlineOffline', { online, offline: list.length - online })}
          </Text>
        ) : null}

        {routersState === 'loading' ? (
          <View style={{ gap: space.sm }}>
            <Skeleton height={64} radius={radius.md} />
            <Skeleton height={64} radius={radius.md} />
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
            icon="hardware-chip-outline"
            action={{ label: t('home.addRouterAction'), onPress: () => router.push('/add-router') }}
          />
        ) : (
          <View style={{ gap: space.sm }}>
            {list.slice(0, 3).map((r) => {
              const health = healthOf(r);
              const healthInfo = routerHealth(t, health);
              return (
                <Link key={r.id} href={`/router/${r.id}`} asChild>
                  <Press
                    accessibilityLabel={`${r.alias || r.identity}, ${healthInfo.label}`}
                    accessibilityHint={t('routers.openDashboard')}
                  >
                    <Row
                      style={{
                        backgroundColor: theme.surfaceAlt,
                        borderRadius: radius.md,
                        padding: space.md,
                        gap: space.md,
                      }}
                    >
                      <IconChip name="hardware-chip-outline" size="md" />
                      <View style={{ flex: 1 }}>
                        <Row style={{ justifyContent: 'flex-start', gap: space.sm }}>
                          <Text
                            numberOfLines={1}
                            style={{ flex: 1, color: theme.text, fontWeight: weight.bold, fontSize: type.body }}
                          >
                            {r.alias || r.identity}
                          </Text>
                          <RouterStatusDot health={health} />
                        </Row>
                        <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.micro, marginTop: 2 }}>
                          {healthInfo.label}
                          {r.model ? ` · ${r.model}` : ''}
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={icon.md} color={theme.textMuted} />
                    </Row>
                  </Press>
                </Link>
              );
            })}
            {list.length > 3 ? (
              <Press
                accessibilityLabel={t('home.viewAllRouters', { count: list.length })}
                onPress={() => router.push('/(tabs)/routeurs')}
                style={{ alignItems: 'center', paddingVertical: space.sm }}
              >
                <Text style={{ color: theme.primary, fontWeight: weight.bold, fontSize: type.caption }}>
                  {t('home.viewAllRouters', { count: list.length })}
                </Text>
              </Press>
            ) : null}
          </View>
        )}
      </Card>

      {/* Raccourcis — trois KPI distincts du résumé routeurs ci-dessus, pas de
          doublon (le compte de routeurs vit déjà dans la section au-dessus). */}
      <Row style={{ gap: space.md, alignItems: 'stretch' }}>
        <StatCard
          label={t('home.soldCard')}
          value={`${metrics.data?.ticketsUsed ?? 0}`}
          sub={t('home.todaySub')}
          icon="people-circle-outline"
          iconColor={theme.primary}
          state={metricsState}
          onPress={() => router.push('/(tabs)/rapport')}
        />
        <StatCard
          label={t('home.generatedCard')}
          value={`${metrics.data?.ticketsGenerated ?? 0}`}
          sub={t('home.todaySub')}
          icon="ticket-outline"
          iconColor={theme.primary}
          state={metricsState}
          onPress={() => router.push('/(tabs)/tickets')}
        />
        <StatCard
          label={t('home.sessions')}
          value={`${metrics.data?.activeSessions ?? 0}`}
          sub={t('home.active')}
          subTone="success"
          icon="people-outline"
          iconColor={theme.success}
          state={metricsState}
          onPress={() => router.push('/(tabs)/rapport')}
        />
      </Row>

      {/* Abonnement / essai — en dernier : utile, jamais prioritaire sur les
          opérations du jour. */}
      {trial != null ? (
        <Card>
          <Row>
            <Row style={{ gap: space.md, flex: 1, justifyContent: 'flex-start' }}>
              <IconChip name="time-outline" color={theme.warning} size="md" />
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    color: theme.warning,
                    fontSize: type.micro,
                    fontWeight: weight.bold,
                    letterSpacing: 0.5,
                  }}
                >
                  {t('home.trialActive')}
                </Text>
                <Text style={{ color: theme.text, fontSize: type.body, marginTop: 2 }}>
                  <Text style={{ color: theme.warning, fontWeight: weight.bold }}>
                    {t('home.trialDaysLeft', { count: trial })}
                  </Text>
                  {t('home.trialExpiredMessage')}
                </Text>
              </View>
            </Row>
            {canPurchase ? (
              <Press
                accessibilityLabel={t('home.activate')}
                onPress={() => router.push('/pro')}
                style={{
                  paddingHorizontal: space.md,
                  paddingVertical: space.sm,
                  borderRadius: radius.md,
                  backgroundColor: theme.warning,
                }}
              >
                <Text style={{ color: theme.goldText, fontWeight: weight.bold, fontSize: type.caption }}>
                  {t('home.activate')}
                </Text>
              </Press>
            ) : null}
          </Row>
        </Card>
      ) : null}

      {!isPro && canPurchase ? (
        <Press
          accessibilityLabel={t('home.proUnlimited')}
          accessibilityHint={t('home.proDescription')}
          onPress={() => router.push('/pro')}
        >
          <Card>
            <Row>
              <Row style={{ gap: space.md, flex: 1, justifyContent: 'flex-start' }}>
                <IconChip name="diamond-outline" color={theme.gold} size="md" />
                <View style={{ flex: 1, paddingRight: space.sm }}>
                  <Text
                    style={{
                      color: theme.gold,
                      fontSize: type.micro,
                      fontWeight: weight.bold,
                      letterSpacing: 0.5,
                    }}
                  >
                    {t('home.proUnlimited')}
                  </Text>
                  <Text style={{ color: theme.textMuted, fontSize: type.caption, marginTop: 2 }}>
                    {t('home.proDescription')}
                  </Text>
                </View>
              </Row>
              <Ionicons name="chevron-forward" size={icon.md} color={theme.textMuted} />
            </Row>
          </Card>
        </Press>
      ) : null}
      </ScrollView>
      <BottomNav active="index" />
    </View>
  );
}
