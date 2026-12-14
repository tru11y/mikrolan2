export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, type AppNotification } from '@/src/lib/api';
import { describeError } from '@/src/lib/errors';
import { useLiveEvents, useSseLive } from '@/src/providers/live-events-provider';
import {
  Card,
  Empty,
  ErrorState,
  Press,
  radius,
  Row,
  Skeleton,
  space,
  type,
  useToast,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { groupByDay, oneLineBody } from '@/src/lib/notificationGroups';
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
  const { t, i18n } = useTranslation();
  const navHeight = useBottomNavHeight();
  const qc = useQueryClient();
  const toast = useToast();
  const { live } = useLiveEvents();
  const sseLive = useSseLive();
  const router = useRouter();
  const [unreadOnly, setUnreadOnly] = useState(false);

  const query = useQuery({
    queryKey: ['notifications', 'list'],
    queryFn: () => api.notifications.list(false, 50),
    refetchInterval: sseLive ? false : 10_000,
    placeholderData: keepPreviousData,
  });

  async function open(n: AppNotification) {
    if (n.routerId && (n.type === 'ROUTER_OFFLINE' || n.type === 'ROUTER_ONLINE')) router.push(`/router/${n.routerId}`);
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
  const unreadCount = items.filter((n) => !n.read).length;
  const hasUnread = unreadCount > 0;
  const shown = unreadOnly ? items.filter((n) => !n.read) : items;
  const groups = groupByDay(shown, new Date());

  function dayLabel(g: (typeof groups)[number]): string {
    if (g.day === 'today') return t('notifications.today');
    if (g.day === 'yesterday') return t('notifications.yesterday');
    return g.date.toLocaleDateString(i18n.language, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
  }

  function timeOf(n: AppNotification): string {
    const min = Math.floor((Date.now() - new Date(n.createdAt).getTime()) / 60_000);
    if (min < 60) return timeAgo(n.createdAt, t);
    return new Date(n.createdAt).toLocaleTimeString(i18n.language, {
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function Segment({ active, label, onPress }: { active: boolean; label: string; onPress: () => void }) {
    return (
      <Press accessibilityRole="button" selected={active} onPress={onPress} style={{ flex: 1 }}>
        <View
          style={{
            minHeight: 40,
            borderRadius: radius.md - 2,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: active ? theme.surfaceAlt : 'transparent',
          }}
        >
          <Text
            style={{
              color: active ? theme.text : theme.textMuted,
              fontSize: type.body,
              fontWeight: weight.semibold,
            }}
          >
            {label}
          </Text>
        </View>
      </Press>
    );
  }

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
        <View
          style={{
            flexDirection: 'row',
            padding: 4,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: theme.border,
          }}
        >
          <Segment active={!unreadOnly} label={t('notifications.all')} onPress={() => setUnreadOnly(false)} />
          <Segment
            active={unreadOnly}
            label={t('notifications.unread', { count: unreadCount })}
            onPress={() => setUnreadOnly(true)}
          />
        </View>
        <Row>
          <LiveDot live={live} />
          {hasUnread ? (
            <Press
              accessibilityRole="button"
              accessibilityLabel={t('notifications.markAllRead')}
              onPress={markAllRead}
              hitSlop={8}
            >
              <View style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text
                  style={{
                    color: theme.primary,
                    fontWeight: weight.semibold,
                    fontSize: type.body,
                  }}
                >
                  {t('notifications.markAllRead')}
                </Text>
              </View>
            </Press>
          ) : null}
        </Row>

        {query.isLoading ? (
          <View style={{ gap: space.md }}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} height={64} radius={radius.lg} />
            ))}
          </View>
        ) : query.isError ? (
          <ErrorState
            message={describeError(query.error).message}
            onRetry={() => query.refetch()}
            retrying={query.isFetching}
          />
        ) : !shown.length ? (
          <Empty
            icon="notifications-off-outline"
            text={unreadOnly ? t('notifications.noUnread') : t('notifications.noNotification')}
          />
        ) : (
          groups.map((g) => (
            <View key={g.date.toISOString()} style={{ gap: space.sm }}>
              <Text
                accessibilityRole="header"
                style={{
                  color: theme.textMuted,
                  fontSize: type.micro,
                  fontWeight: weight.semibold,
                  letterSpacing: 0.8,
                  textTransform: 'uppercase',
                }}
              >
                {dayLabel(g)}
              </Text>
              <Card
                style={{
                  paddingVertical: space.xs,
                  borderWidth: 1,
                  borderColor: theme.border,
                }}
              >
                {g.items.map((n, i) => {
                  const accent = accentFor(n.type, theme);
                  const body = oneLineBody(n.body);
                  return (
                    <Press
                      key={n.id}
                      accessibilityRole="button"
                      accessibilityLabel={`${n.read ? '' : t('notifications.unreadA11y') + ', '}${n.title}. ${body}. ${timeOf(n)}`}
                      onPress={() => open(n)}
                    >
                      <View
                        style={{
                          flexDirection: 'row',
                          gap: space.md,
                          paddingVertical: space.md,
                          alignItems: 'flex-start',
                          borderBottomWidth: i < g.items.length - 1 ? 1 : 0,
                          borderBottomColor: theme.border,
                        }}
                      >
                        <View
                          style={{
                            width: 36,
                            height: 36,
                            borderRadius: radius.md,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: withAlpha(accent, n.read ? 0.08 : 0.16),
                          }}
                        >
                          <Ionicons name={iconFor(n.type)} size={18} color={n.read ? theme.textMuted : accent} />
                        </View>
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text
                            numberOfLines={2}
                            style={{
                              color: theme.text,
                              fontSize: type.body,
                              fontWeight: n.read ? weight.medium : weight.bold,
                            }}
                          >
                            {n.title}
                          </Text>
                          {body ? (
                            <Text
                              numberOfLines={2}
                              style={{
                                color: theme.textMuted,
                                fontSize: type.caption,
                                lineHeight: 18,
                              }}
                            >
                              {body}
                            </Text>
                          ) : null}
                        </View>
                        <View style={{ alignItems: 'flex-end', gap: 6 }}>
                          <Text
                            style={{
                              color: theme.textMuted,
                              fontSize: type.micro,
                            }}
                          >
                            {timeOf(n)}
                          </Text>
                          {!n.read ? (
                            <View
                              style={{
                                width: 8,
                                height: 8,
                                borderRadius: 4,
                                backgroundColor: theme.primary,
                              }}
                            />
                          ) : null}
                        </View>
                      </View>
                    </Press>
                  );
                })}
              </Card>
            </View>
          ))
        )}
      </ScrollView>
      <BottomNav />
    </View>
  );
}
