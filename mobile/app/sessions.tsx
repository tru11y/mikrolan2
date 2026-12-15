export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, extractErrorMessage, type LiveSession } from '@/src/lib/api';
import { getLocalCredentials, saveLocalCredentials, parseAddress } from '@/src/lib/router-credentials';
import { useSseLive } from '@/src/providers/live-events-provider';
import { reportSilent } from '@/src/lib/report';
import { useRouterLive } from '@/src/hooks/use-router-live';
import { reportLanSessions } from '@/src/lib/sessionSync';
import { lanBlockMessageKey, resolveVerifiedLanRoute, type LanState } from '@/src/lib/lanRouting';
import { fmtDurationHMS, parseRouterOsUptime } from '@/src/lib/format';
import { listActiveLan, terminateActiveLan } from '@/src/services/mikrotik-lan/hotspotLan';
import {
  Banner,
  Card,
  ConfirmDialog,
  Empty,
  icon,
  Press,
  radius,
  Row,
  Skeleton,
  space,
  type,
  weight,
} from '@/src/components/ui';
import { ClientRow, fmtBytes } from '@/src/components/sessions/ClientRow';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';

const POLL_MS = 15_000;
/** En deçà, l'œil retrouve un client plus vite que la recherche. */
const SEARCH_FROM = 8;

type SortKey = 'name' | 'data' | 'uptime';

// Credentials LAN UNIQUEMENT si l'identité du MikroTik joint est celle de ce routerId (voir lanRouting).
async function lanCredentials(routerId: string) {
  return (await resolveVerifiedLanRoute(routerId)).creds;
}

function parseBytes(v: string): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

const parseUptime = parseRouterOsUptime;

export default function SessionsScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const navHeight = useBottomNavHeight();
  const { routerId } = useLocalSearchParams<{ routerId: string }>();
  const qc = useQueryClient();
  const sseLive = useSseLive();
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('data');
  const [confirmTarget, setConfirmTarget] = useState<LiveSession | null>(null);
  const [terminating, setTerminating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  // REMOTE (pas sur le Wi-Fi du routeur) : source unique mutualisée, partagée
  // avec l'écran Routeur (même queryKey `['router-live', id]`) — plus de
  // polling indépendant à 15 s ici, `useRouterLive` gère SSE + repli 30 s.
  const [remoteMode, setRemoteMode] = useState(false);
  const [lanState, setLanState] = useState<LanState>('NO_LAN');
  const live = useRouterLive(routerId, Boolean(routerId) && remoteMode);

  const query = useQuery({
    queryKey: ['sessions', routerId],
    enabled: Boolean(routerId),
    // La détection LAN elle-même reste vérifiée à cette cadence (lecture Wi-Fi
    // locale, aucun réseau) pour ne pas casser la bascule REMOTE→LAN en cours
    // d'écran ; seule la lecture RouterOS répétée en REMOTE est supprimée.
    refetchInterval: remoteMode ? POLL_MS : sseLive ? 30_000 : POLL_MS,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<LiveSession[]> => {
      const route = await resolveVerifiedLanRoute(routerId);
      setLanState(route.state);
      const creds = route.creds;
      if (creds) {
        setRemoteMode(false);
        const active = await listActiveLan(creds);
        void reportLanSessions(routerId, active, route.observedIdentity);
        return active;
      }
      setRemoteMode(true);
      return [];
    },
  });

  const sessions = remoteMode ? (live.data?.sessions ?? []) : (query.data ?? []);
  const sessionsLoading = remoteMode ? live.isLoading : query.isLoading;
  const sessionsError = remoteMode ? live.isError : query.isError;
  const sessionsErrorObj: unknown = remoteMode ? live.error : query.error;
  // Snapshot absent côté VPS (liste jamais lue) ≠ « aucune session » : on ne conclut jamais 0 sans lecture confirmée.
  const sessionsUnknown = remoteMode && !live.isLoading && live.data != null && live.data.sessions == null;
  const sessionsAgeSec =
    remoteMode && live.data?.sessionsAgeMs != null
      ? Math.max(0, Math.round((live.data.sessionsAgeMs + (Date.now() - live.dataUpdatedAt)) / 1000))
      : null;

  const localCredsPresentQuery = useQuery({
    queryKey: ['router-local-creds', routerId],
    queryFn: () => getLocalCredentials(routerId),
    enabled: Boolean(routerId),
  });

  useEffect(() => {
    if (!routerId || localCredsPresentQuery.data) return;
    if (!localCredsPresentQuery.isSuccess) return;
    (async () => {
      try {
        const remote = await api.routers.getCredentials(routerId);
        if (remote?.username && remote?.host) {
          const { host, port } = parseAddress(remote.host);
          await saveLocalCredentials(routerId, { username: remote.username, password: remote.password, host, port });
          qc.invalidateQueries({ queryKey: ['router-local-creds', routerId] });
        }
      } catch (err) {
        reportSilent('sessions.sync-credentials', err, { routerId });
      }
    })();
  }, [routerId, localCredsPresentQuery.isSuccess, localCredsPresentQuery.data, qc]);

  // Le champ de recherche disparaît sous le seuil : sans ça, un filtre saisi
  // plus tôt continuerait de vider la liste sans moyen de l'effacer.
  useEffect(() => {
    if (sessions.length <= SEARCH_FROM && search) setSearch('');
  }, [sessions.length, search]);

  async function terminate(mikrotikId: string) {
    setError(null);
    setTerminating(true);
    try {
      const creds = await lanCredentials(routerId);
      if (creds) {
        await terminateActiveLan(creds, mikrotikId);
      } else {
        await api.routers.terminateSession(routerId, mikrotikId);
      }
      await qc.invalidateQueries({ queryKey: ['sessions', routerId] });
      await qc.invalidateQueries({ queryKey: ['router-live', routerId] });
      setConfirmTarget(null);
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setTerminating(false);
    }
  }

  const stats = useMemo(() => {
    let totalTraffic = 0;
    for (const s of sessions) totalTraffic += parseBytes(s.bytesIn) + parseBytes(s.bytesOut);
    return { count: sessions.length, totalTraffic };
  }, [sessions]);

  const maxTraffic = useMemo(() => {
    let max = 0;
    for (const s of sessions) {
      const total = parseBytes(s.bytesIn) + parseBytes(s.bytesOut);
      if (total > max) max = total;
    }
    return max;
  }, [sessions]);

  const q = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    let list = q
      ? sessions.filter(
          (s) =>
            (s.user ?? '').toLowerCase().includes(q) ||
            (s.macAddress ?? '').toLowerCase().includes(q) ||
            (s.ipAddress ?? '').toLowerCase().includes(q),
        )
      : [...sessions];

    list.sort((a, b) => {
      if (sortBy === 'data') {
        return parseBytes(b.bytesIn) + parseBytes(b.bytesOut) - (parseBytes(a.bytesIn) + parseBytes(a.bytesOut));
      }
      if (sortBy === 'uptime') return parseUptime(b.uptime) - parseUptime(a.uptime);
      return (a.user ?? '').localeCompare(b.user ?? '');
    });
    return list;
  }, [sessions, q, sortBy]);

  const unreliableEmpty = !filtered.length && localCredsPresentQuery.isSuccess && !localCredsPresentQuery.data;

  const SORT_OPTIONS: { key: SortKey; label: string }[] = [
    { key: 'data', label: t('sessions.sortData') },
    { key: 'uptime', label: t('sessions.sortUptime') },
    { key: 'name', label: t('sessions.sortName') },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('sessions.title')} back />
      <ScrollView contentContainerStyle={{ gap: space.md, padding: space.lg, paddingBottom: navHeight }}>
        {error ? <Banner tone="danger">{error}</Banner> : null}
        {remoteMode && sessionsError && lanBlockMessageKey(lanState) ? (
          <Banner tone="warning">{t(lanBlockMessageKey(lanState) as string)}</Banner>
        ) : sessionsError ? (
          <Banner tone="warning">{extractErrorMessage(sessionsErrorObj)}</Banner>
        ) : null}
        {unreliableEmpty ? <Banner tone="warning">{t('sessions.unreliableWarning')}</Banner> : null}
        {remoteMode && live.data?.stale && !sessionsUnknown ? (
          <Banner tone="warning">{t('routerDetail.dataNotRefreshed')}</Banner>
        ) : null}

        {sessionsLoading || sessionsUnknown || !sessions.length ? null : (
          <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
            {`${t('sessions.online', { count: stats.count })} · ${fmtBytes(stats.totalTraffic)}`}
          </Text>
        )}

        {/* Recherche et tri : seulement quand la liste devient trop longue pour l'œil. */}
        {sessions.length > SEARCH_FROM ? (
          <View style={{ gap: space.sm }}>
            <Row
              style={{
                gap: space.sm,
                backgroundColor: theme.surface,
                borderRadius: radius.md,
                paddingHorizontal: space.md,
              }}
            >
              <Ionicons name="search" size={icon.sm} color={theme.textMuted} />
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder={t('sessions.searchPlaceholder')}
                placeholderTextColor={theme.textMuted}
                style={{ flex: 1, color: theme.text, paddingVertical: space.md, fontSize: type.body }}
              />
              {search ? (
                <Press onPress={() => setSearch('')} accessibilityLabel={t('common.close')}>
                  <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="close-circle" size={icon.sm} color={theme.textMuted} />
                  </View>
                </Press>
              ) : null}
            </Row>
            <Row style={{ gap: space.sm, justifyContent: 'flex-start' }}>
              {SORT_OPTIONS.map((opt) => {
                const active = sortBy === opt.key;
                return (
                  <Press key={opt.key} selected={active} accessibilityRole="button" onPress={() => setSortBy(opt.key)}>
                    <View
                      style={{
                        minHeight: 36,
                        justifyContent: 'center',
                        paddingHorizontal: space.md,
                        borderRadius: radius.sm,
                        backgroundColor: active ? theme.primary : theme.surface,
                      }}
                    >
                      <Text
                        style={{
                          color: active ? theme.primaryText : theme.textMuted,
                          fontSize: type.caption,
                          fontWeight: weight.semibold,
                        }}
                      >
                        {opt.label}
                      </Text>
                    </View>
                  </Press>
                );
              })}
            </Row>
          </View>
        ) : null}

        {/* Erreur sans aucune donnée : jamais « Aucune session active » en plus du bandeau d'erreur. */}
        {sessionsLoading || sessionsUnknown ? (
          <View style={{ gap: space.sm }}>
            <Skeleton height={64} radius={radius.md} />
            <Skeleton height={64} radius={radius.md} />
            <Skeleton height={64} radius={radius.md} />
          </View>
        ) : sessionsError && !sessions.length ? null : !filtered.length ? (
          <Empty icon="people-outline" text={search ? t('sessions.noMatch') : t('sessions.noSession')} />
        ) : (
          <Card style={{ paddingVertical: 0 }}>
            {filtered.map((s: LiveSession, idx) => (
              <ClientRow
                key={s.id}
                session={s}
                bytesIn={parseBytes(s.bytesIn)}
                bytesOut={parseBytes(s.bytesOut)}
                maxTraffic={maxTraffic}
                open={openId === s.id}
                onToggle={() => setOpenId(openId === s.id ? null : s.id)}
                onDisconnect={() => setConfirmTarget(s)}
                last={idx === filtered.length - 1}
              />
            ))}
          </Card>
        )}

        {remoteMode && sessionsAgeSec !== null ? (
          <Text style={{ color: theme.textMuted, fontSize: type.caption, textAlign: 'center' }}>
            {t('routerDetail.updatedAgo', { s: sessionsAgeSec })}
          </Text>
        ) : null}
      </ScrollView>
      <ConfirmDialog
        visible={confirmTarget != null}
        icon="power"
        tone="danger"
        title={t('sessions.terminateConfirmTitle')}
        message={
          confirmTarget
            ? [
                t('sessions.terminateConfirmTicket', { ticket: confirmTarget.user || '—' }),
                t('sessions.terminateConfirmSince', {
                  duration: fmtDurationHMS(parseRouterOsUptime(confirmTarget.uptime)),
                }),
                '',
                t('sessions.terminateConfirmBody'),
              ].join('\n')
            : ''
        }
        confirmLabel={t('sessions.disconnect')}
        cancelLabel={t('common.cancel')}
        focusCancel
        busy={terminating}
        onConfirm={() => confirmTarget && terminate(confirmTarget.id)}
        onCancel={() => setConfirmTarget(null)}
      />
      <BottomNav active="index" />
    </View>
  );
}
