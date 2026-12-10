import { ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/src/providers/auth-provider';
import { useTheme } from '@/src/providers/theme-provider';
import { AppHeader } from './AppHeader';
import { BottomNav, useBottomNavHeight } from './BottomNav';
import { Card, IconChip, Row, space, type } from './ui';

const STATUS_KEY = {
  FREE: 'pro.statusFree',
  TRIAL: 'pro.statusTrial',
  PRO: 'pro.statusPro',
  LOCKED: 'pro.statusLocked',
} as const;

/**
 * État de l'abonnement, en lecture seule. Remplace la grille tarifaire là où l'achat dans
 * l'app est interdit (iOS) : ni prix, ni bouton, ni indication d'où payer.
 */
export function SubscriptionStatus() {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const navHeight = useBottomNavHeight();
  const { entitlement } = useAuth();
  const active = entitlement.tier === 'PRO' || entitlement.tier === 'TRIAL';
  const endsAt = active && entitlement.endsAt ? new Date(entitlement.endsAt) : null;

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('pro.statusTitle')} back />
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: navHeight }}>
        <Card>
          <Row style={{ gap: space.md, justifyContent: 'flex-start' }}>
            <IconChip name="ribbon-outline" color={active ? theme.gold : theme.textMuted} size="md" />
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontSize: type.bodyLg, fontWeight: '700' }}>
                {t(STATUS_KEY[entitlement.tier], { days: entitlement.daysLeft })}
              </Text>
              {endsAt ? (
                <Text style={{ color: theme.textMuted, fontSize: type.caption, marginTop: 2 }}>
                  {t('pro.statusEndsAt', { date: endsAt.toLocaleDateString(i18n.language) })}
                </Text>
              ) : null}
            </View>
          </Row>
        </Card>
      </ScrollView>
      <BottomNav />
    </View>
  );
}
