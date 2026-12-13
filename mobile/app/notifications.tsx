export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { ScrollView, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, type AppNotification } from '@/src/lib/api';
import { describeError } from '@/src/lib/errors';
import { useLiveEvents, useSseLive } from '@/src/providers/live-events-provider';
import {
  Empty,
  ErrorState,
  FadeIn,
  IconChip,
  Press,
  radius,
  Row,
  Skeleton,
  space,
  type,
  useToast,
  withAlpha,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';

function timeAgo(iso: string, t: (key: string, opts?: Record<string, unknown>) => string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.floor(ms / 60_000);
  if (min < 1) return t('notifications.justNow');
  if (min < 60) return t('notifications.minutesAgo', { count: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t('notifications.hoursAgo', { count: h });
  return t('notifications.daysAgo', { count: Math.floor(h / 24) });
}

function iconFor(type: string): keyof typeof Ionicons.glyphMap {
  switch (type) {
    case 'VOUCHER_ACTIVATED':
      return 'flash';
    case 'SESSION_ENDED':
      return 'log-out-outline';
    case 'ROUTER_OFFLINE':
      return 'cloud-offline-outline';
    case 'ROUTER_ONLINE':
      return 'cloud-done-outline';
    default:
      return 'notifications';
  }
}

/** Couleur d'accent par type : la carte se lit d'un coup d'œil. */
function accentFor(type: string, theme: ReturnType<typeof useTheme>): string {
  switch (type) {
    case 'VOUCHER_ACTIVATED':
      return theme.success;
    case 'ROUTER_OFFLINE':
      return theme.danger;
    case 'ROUTER_ONLINE':
      return theme.success;
    case 'SESSION_ENDED':
      return theme.warning;
    default:
      return theme.primary;
  }
}

const STAMP_FMT: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
};

/** `13/12/26 14:05:32` depuis la date serveur de la notif. */
function formatStamp(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR', STAMP_FMT).replace(',', '');
}

/** Lignes du corps hors date (la date est présentée à part, en pied de carte). */
function bodyLines(body: string): string[] {
  return body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\d{2}\/\d{2}\/\d{2}/.test(l));
}

/** Petit voyant : dit si le fil tourne, sans jargon technique. */
function LiveDot({ live }: { live: boolean }) {
  const theme = useTheme();
  const { t } = useTranslation();
  return (
    <Row style={{ gap: 6, justifyContent: 'flex-start' }}>
      <View
        style={{
          width: 7,
          height: 7,
          borderRadius: 4,
          backgroundColor: live ? theme.success : theme.textMuted,
        }}
      />
      <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
        {live ? t('notifications.liveTracking') : t('notifications.paused')}
      </Text>
    </Row>
  );
}

export default function NotificationsScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const navHeight = useBottomNavHeight();
  const qc = useQueryClient();
  const toast = useToast();
  const { live } = useLiveEvents();
  const sseLive = useSseLive();

  const query = useQuery({
    queryKey: ['notifications', 'list'],
    queryFn: () => api.notifications.list(false, 50),
    refetchInterval: sseLive ? false : 10_000,
    placeholderData: keepPreviousData,
  });

  async function markRead(n: AppNotification) {
    if (n.read) return;
    try {
      await api.notifications.markRead(n.id);
      await qc.invalidateQueries({ queryKey: ['notifications'] });
    } catch (e) {
      toast.error(describeError(e).message);
    }
  }

  async function markAllRead() {
    try {
      await api.notifications.markAllRead();
      await qc.invalidateQueries({ queryKey: ['notifications'] });
    } catch (e) {
      toast.error(describeError(e).message);
    }
  }

  const items = query.data ?? [];
  const hasUnread = items.some((n) => !n.read);

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('notifications.title')} back />
      <ScrollView
        contentContainerStyle={{
          gap: space.md,
          padding: space.lg,
          paddingBottom: navHeight,
        }}
      >
        <Row>
          <LiveDot live={live} />
          {hasUnread ? (
            <Press accessibilityLabel={t('notifications.markAllRead')} onPress={markAllRead}>
              <Text style={{ color: theme.primary, fontWeight: '700', fontSize: type.body }}>
                {t('notifications.markAllRead')}
              </Text>
            </Press>
          ) : null}
        </Row>

        {query.isLoading ? (
          <View style={{ gap: space.md }}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} height={78} radius={radius.lg} />
            ))}
          </View>
        ) : query.isError ? (
          <ErrorState
            message={describeError(query.error).message}
            onRetry={() => query.refetch()}
            retrying={query.isFetching}
          />
        ) : !items.length ? (
          <Empty
            icon="notifications-off-outline"
            text={t('notifications.noNotification')}
          />
        ) : (
          items.map((n, index) => {
            const accent = accentFor(n.type, theme);
            const lines = bodyLines(n.body);
            return (
            <FadeIn key={n.id} delay={index * 40}>
              <Press accessibilityLabel={n.title} onPress={() => markRead(n)} scaleTo={0.99}>
                <Row
                  style={{
                    gap: space.md,
                    padding: 14,
                    paddingLeft: 14 + 4,
                    borderRadius: radius.lg,
                    backgroundColor: n.read ? theme.surface : theme.surfaceAlt,
                    borderWidth: 1,
                    borderColor: n.read ? theme.border : withAlpha(accent, 0.35),
                    alignItems: 'flex-start',
                    overflow: 'hidden',
                  }}
                >
                  {/* Barre d'accent latérale, colorée par type */}
                  <View
                    style={{
                      position: 'absolute',
                      left: 0,
                      top: 0,
                      bottom: 0,
                      width: 4,
                      backgroundColor: n.read ? withAlpha(accent, 0.45) : accent,
                    }}
                  />
                  <IconChip
                    name={iconFor(n.type)}
                    color={n.read ? theme.textMuted : accent}
                    size="md"
                  />
                  <View style={{ flex: 1, gap: 4 }}>
                    <Row style={{ gap: space.sm }}>
                      <Text
                        style={{
                          color: theme.text,
                          fontWeight: '700',
                          fontSize: type.bodyLg - 1,
                          flex: 1,
                        }}
                      >
                        {n.title}
                      </Text>
                      {!n.read ? (
                        <View
                          style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: accent }}
                        />
                      ) : null}
                    </Row>
                    {lines.map((line, i) => (
                      <Text
                        key={i}
                        style={{ color: theme.textMuted, fontSize: type.body, lineHeight: type.body + 5 }}
                      >
                        {line}
                      </Text>
                    ))}
                    <Row style={{ gap: 5, justifyContent: 'flex-start', marginTop: 4 }}>
                      <Ionicons name="time-outline" size={type.micro + 1} color={theme.textFaint} />
                      <Text style={{ color: theme.textFaint, fontSize: type.micro }}>
                        {formatStamp(n.createdAt)}
                        {'  ·  '}
                        {timeAgo(n.createdAt, t)}
                      </Text>
                    </Row>
                  </View>
                </Row>
              </Press>
            </FadeIn>
            );
          })
        )}
      </ScrollView>
      <BottomNav />
    </View>
  );
}
