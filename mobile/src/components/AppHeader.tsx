import { memo } from 'react';
import { Platform, View, Text, Pressable } from 'react-native';
import { canPurchaseInApp } from '@/src/lib/platformPolicy';
import { DISTRIBUTION } from '@/src/lib/appDistribution';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useSegments } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/src/lib/api';
import { useActiveRouter } from '@/src/providers/active-router-provider';
import { NotificationBell } from './NotificationBell';
import { icon, radius, routerHealth, space, toneColor, type } from './ui';
import { useTheme } from '@/src/providers/theme-provider';

export const HEADER_HEIGHT = 56;

/**
 * The app's only header. There used to be three — the native Stack header, a
 * global TopBar and a router TopBar — so titles appeared twice, the bar changed
 * height between modes, and the typography switched mid-navigation.
 *
 * `title` names the screen. When a router is selected its name and real state
 * show underneath, so the router context is never lost.
 */
export const AppHeader = memo(function AppHeader({
  title,
  subtitle,
  back,
}: {
  title: string;
  subtitle?: string;
  back?: boolean;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { activeRouterId } = useActiveRouter();
  const inTabs = useSegments()[0] === '(tabs)';
  // The last opened router stays selected for Tickets, but the tabs are app-wide:
  // naming that router on Accueil or Compte would suggest they are scoped to it.
  const showRouter = Boolean(activeRouterId) && !inTabs;

  const routerQuery = useQuery({
    queryKey: ['router', activeRouterId],
    queryFn: () => api.routers.get(activeRouterId as string),
    enabled: showRouter,
  });
  const me = useQuery({ queryKey: ['me'], queryFn: api.auth.me });
  const isPro =
    me.data?.subscription?.plan === 'PRO' &&
    me.data?.subscription?.status === 'ACTIVE';

  const activeRouter = routerQuery.data;
  const routerName = showRouter ? activeRouter?.alias || activeRouter?.identity || '' : '';
  const health = routerHealth(t, activeRouter?.health ?? 'UNKNOWN');
  const healthColor = toneColor(health.tone);

  return (
    <View
      style={{
        paddingTop: insets.top,
        backgroundColor: theme.surface,
        borderBottomWidth: 0,
        borderBottomColor: theme.border,
      }}
    >
      <View
        style={{
          height: HEADER_HEIGHT,
          paddingHorizontal: space.lg,
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
        }}
      >
        {back ? (
          <Pressable
            accessibilityLabel={t('common.back')}
            onPress={() => router.back()}
            hitSlop={8}
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              borderWidth: 1,
              borderColor: theme.border,
              backgroundColor: theme.surface,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name="chevron-back" size={icon.md} color={theme.text} />
          </Pressable>
        ) : (
          <View
            style={{
              width: 34,
              height: 34,
              borderRadius: radius.md,
              backgroundColor: theme.primary,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name="wifi" size={icon.md} color={theme.primaryText} />
          </View>
        )}

        <View style={{ flex: 1 }}>
          <Text
            numberOfLines={1}
            style={{ color: theme.text, fontWeight: '800', fontSize: type.bodyLg }}
          >
            {title}
          </Text>
          {routerName ? (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: space.xs + 1,
                marginTop: 1,
              }}
            >
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: healthColor,
                }}
              />
              <Text
                numberOfLines={1}
                style={{
                  color: healthColor,
                  fontSize: type.micro,
                  fontWeight: '700',
                  letterSpacing: 0.3,
                }}
              >
                {routerName}
              </Text>
            </View>
          ) : subtitle ? (
            <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.caption, marginTop: 1 }}>
              {subtitle}
            </Text>
          ) : null}
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <NotificationBell />
          {!isPro && canPurchaseInApp(Platform.OS, DISTRIBUTION) ? (
            <Pressable
              accessibilityLabel={t('appHeader.upgradeToPro')}
              onPress={() => router.push('/pro')}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: space.xs,
                paddingHorizontal: space.sm + 2,
                paddingVertical: space.xs + 2,
                borderRadius: radius.sm,
                backgroundColor: theme.gold,
              }}
            >
              <Ionicons name="diamond" size={type.caption} color={theme.goldText} />
              <Text
                style={{
                  color: theme.goldText,
                  fontWeight: '800',
                  fontSize: type.micro,
                }}
              >
                PRO
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityLabel={t('appHeader.account')}
            onPress={() => router.push('/(tabs)/account')}
            hitSlop={5}
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              borderWidth: 1,
              borderColor: theme.border,
              backgroundColor: theme.surface,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text
              style={{ color: theme.text, fontWeight: '700', fontSize: type.body }}
            >
              {(me.data?.tenant?.name ?? 'M').trim().charAt(0).toUpperCase()}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
});
