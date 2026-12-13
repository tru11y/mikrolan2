import { memo, useCallback } from 'react';
import { View, Text, Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useSegments, type Href } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { icon, space, type, type IoniconName } from './ui';
import { useTheme } from '@/src/providers/theme-provider';
import { resolveNavTab, type NavTabKey } from '@/src/lib/navTabs';

type Tab = { key: NavTabKey; labelKey: string; icon: IoniconName; href: Href };

const TAB_ROW = space.sm - 2 + icon.md + 2 + type.micro + 6 + space.sm; // ≈ 50
const SELL_SIZE = 56;
const SELL_LIFT = 22;

/**
 * Height the bottom nav actually occupies, safe-area included.
 * Screens use it for their scroll padding so the last item never sits under the bar.
 */
export function useBottomNavHeight(): number {
  const insets = useSafeAreaInsets();
  return TAB_ROW + insets.bottom + space.lg;
}

// One bar, always the same five destinations. Selling is the most frequent
// gesture, so it sits in the middle as the raised button, reachable one-handed.
const TABS: Tab[] = [
  { key: 'home', labelKey: 'bottomNav.home', icon: 'home-outline', href: '/(tabs)' },
  { key: 'network', labelKey: 'bottomNav.network', icon: 'git-network-outline', href: '/(tabs)/routeurs' },
  { key: 'sell', labelKey: 'bottomNav.sell', icon: 'add', href: '/(tabs)/tickets' },
  { key: 'sales', labelKey: 'bottomNav.sales', icon: 'bar-chart-outline', href: '/(tabs)/rapport' },
  { key: 'account', labelKey: 'bottomNav.account', icon: 'person-outline', href: '/(tabs)/account' },
];

export const BottomNav = memo(function BottomNav({ active }: { active?: string }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const inTabs = useSegments()[0] === '(tabs)';
  const current = resolveNavTab(active, inTabs);

  // Entre onglets du Tabs navigator, `navigate` bascule sans rien empiler. Depuis un
  // écran du Root Stack, `dismissTo` revient à l'onglet déjà présent dans la pile
  // au lieu d'empiler un écran par tap (OOM).
  const navigateTo = useCallback(
    (tab: Tab) => (inTabs ? router.navigate(tab.href) : router.dismissTo(tab.href)),
    [router, inTabs],
  );

  return (
    <View
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: theme.surface,
        borderTopWidth: 1,
        borderTopColor: theme.border,
        paddingBottom: space.sm + insets.bottom,
        paddingTop: space.sm - 2,
        flexDirection: 'row',
      }}
    >
      {TABS.map((tab) => {
        const on = tab.key === current;
        const label = t(tab.labelKey);
        const isSell = tab.key === 'sell';
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={label}
            onPress={() => navigateTo(tab)}
            style={{ flex: 1, alignItems: 'center', gap: 2, minHeight: 44, justifyContent: 'flex-end' }}
          >
            {isSell ? (
              <View
                style={{
                  width: SELL_SIZE,
                  height: SELL_SIZE,
                  marginTop: -SELL_LIFT,
                  borderRadius: 16,
                  backgroundColor: theme.primary,
                  alignItems: 'center',
                  justifyContent: 'center',
                  elevation: 6,
                  shadowColor: '#000',
                  shadowOpacity: 0.3,
                  shadowRadius: 10,
                  shadowOffset: { width: 0, height: 6 },
                }}
              >
                <Ionicons name={tab.icon} size={30} color={theme.primaryText} />
              </View>
            ) : (
              <Ionicons name={tab.icon} size={icon.md} color={on ? theme.primary : theme.textMuted} />
            )}
            <Text
              numberOfLines={1}
              style={{
                fontSize: type.micro,
                fontWeight: on || isSell ? '700' : '500',
                color: isSell ? theme.text : on ? theme.primary : theme.textMuted,
              }}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
});
