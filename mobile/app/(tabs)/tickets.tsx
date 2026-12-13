export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { ScrollView, View, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, extractErrorMessage } from '@/src/lib/api';
import {
  Badge,
  Button,
  Card,
  ErrorState,
  Mono,
  Press,
  radius,
  routerHealth,
  Row,
  Skeleton,
  space,
  Subtitle,
  Title,
  withAlpha,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';
import { useBackToDashboard } from '@/src/hooks/use-back-to-dashboard';
import { useActiveRouter } from '@/src/providers/active-router-provider';

export default function TicketsScreen() {
  useBackToDashboard();
  const theme = useTheme();
  const { t } = useTranslation();
  const navHeight = useBottomNavHeight();
  const router = useRouter();
  const routers = useQuery({ queryKey: ['routers'], queryFn: api.routers.list });
  const list = routers.data ?? [];
  const { activeRouterId } = useActiveRouter();
  // Routeur évident : celui déjà actif, ou le seul routeur du compte.
  const direct = list.find((r) => r.id === activeRouterId) ?? (list.length === 1 ? list[0] : undefined);

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('tickets.title')} />
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.bg }}
        contentContainerStyle={{
          padding: space.lg,
          gap: space.lg,
          paddingBottom: navHeight,
        }}
      >
      {direct ? (
        <Button
          title={t('tickets.createFor', { name: direct.alias || direct.identity })}
          onPress={() =>
            router.push({ pathname: '/generate-vouchers', params: { routerId: direct.id } })
          }
        />
      ) : null}

      <Subtitle>{direct ? t('tickets.otherRouter') : t('tickets.chooseRouter')}</Subtitle>

      <Press
        accessibilityRole="button"
        accessibilityLabel={t('tickets.verifyTicket')}
        onPress={() => router.push('/verify-ticket')}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.md,
          backgroundColor: theme.surface,
          borderRadius: radius.md,
          padding: space.md,
        }}
      >
        <View
          style={{
            width: 40,
            height: 40,
            borderRadius: 12,
            backgroundColor: withAlpha(theme.primary, 0.13),
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Ionicons name="shield-checkmark-outline" size={20} color={theme.primary} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.text, fontWeight: '700' }}>{t('tickets.verifyTicket')}</Text>
          <Text style={{ color: theme.textMuted, fontSize: 12 }}>
            {t('tickets.verifySubtitle')}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
      </Press>

      {direct ? (
        <Press
          accessibilityRole="button"
          accessibilityLabel={t('tickets.files')}
          onPress={() => router.push({ pathname: '/fichiers', params: { routerId: direct.id } })}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.md,
            backgroundColor: theme.surface,
            borderRadius: radius.md,
            padding: space.md,
          }}
        >
          <View
            style={{
              width: 40,
              height: 40,
              borderRadius: 12,
              backgroundColor: withAlpha(theme.primary, 0.13),
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name="folder-outline" size={20} color={theme.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.text, fontWeight: '700' }}>{t('tickets.files')}</Text>
            <Text style={{ color: theme.textMuted, fontSize: 12 }}>
              {t('tickets.filesSubtitle', { name: direct.alias || direct.identity })}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
        </Press>
      ) : null}

      {routers.isLoading ? (
        <View style={{ gap: space.sm }}>
          <Skeleton height={64} radius={radius.md} />
          <Skeleton height={64} radius={radius.md} />
        </View>
      ) : routers.isError && !routers.data ? (
        <ErrorState
          message={extractErrorMessage(routers.error)}
          onRetry={() => routers.refetch()}
          retrying={routers.isRefetching}
        />
      ) : list.length === 0 ? (
        <Card>
          <Text style={{ color: theme.textMuted }}>
            {t('tickets.addRouterFirst')}
          </Text>
          <Button
            title={t('routers.addRouter')}
            onPress={() => router.push('/add-router')}
          />
        </Card>
      ) : (
        <View style={{ gap: 12 }}>
          {list.map((r) => (
            <Press
              key={r.id}
              onPress={() =>
                router.push({
                  pathname: '/generate-vouchers',
                  params: { routerId: r.id },
                })
              }
            >
              <Card>
                <Row>
                  <Row style={{ gap: 12, flex: 1, justifyContent: 'flex-start' }}>
                    <View
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: 12,
                        backgroundColor: withAlpha(theme.primary, 0.13),
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Ionicons
                        name="ticket-outline"
                        size={20}
                        color={theme.primary}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: theme.text, fontWeight: '700' }}>
                        {r.alias || r.identity}
                      </Text>
                      <Mono style={{ color: theme.textMuted, fontSize: 12 }}>
                        {r.identity}
                      </Mono>
                    </View>
                  </Row>
                  <Row style={{ gap: 8, justifyContent: 'flex-end' }}>
                    <Badge
                      label={routerHealth(t, r.health).label}
                      tone={routerHealth(t, r.health).tone}
                    />
                    <Press
                      onPress={() =>
                        router.push({ pathname: '/fichiers', params: { routerId: r.id } })
                      }
                      accessibilityRole="button"
                      accessibilityLabel={t('tickets.filesForRouter')}
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: radius.sm,
                        backgroundColor: theme.surfaceAlt,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Ionicons name="folder-outline" size={16} color={theme.text} />
                    </Press>
                    <Press
                      onPress={() =>
                        router.push({
                          pathname: '/verify-ticket',
                          params: { routerId: r.id },
                        })
                      }
                      accessibilityRole="button"
                      accessibilityLabel={t('tickets.verifyTicket')}
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: radius.sm,
                        backgroundColor: theme.surfaceAlt,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Ionicons
                        name="shield-checkmark-outline"
                        size={16}
                        color={theme.text}
                      />
                    </Press>
                  </Row>
                </Row>
              </Card>
            </Press>
          ))}
        </View>
      )}
      </ScrollView>
      <BottomNav active="tickets" />
    </View>
  );
}
