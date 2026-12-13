import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import type { RecentClient } from '@/src/lib/api';
import { formatNumber } from '@/src/lib/format';
import { ago, shortCode } from '@/src/lib/homeWelcome';
import { Card, icon, Press, radius, Row, space, type, weight, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

type Props = {
  sales: RecentClient[];
  onSeeAll: () => void;
  label: React.ReactNode;
};

/** Les dernières ventes en direct : la preuve, dès l'ouverture, que le réseau rapporte. */
export function LastSales({ sales, onSeeAll, label }: Props) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const now = Date.now();

  function ageText(iso: string): string {
    const a = ago(iso, now);
    if (a.kind === 'now') return t('home.justNow');
    if (a.kind === 'min') return t('home.minutesAgo', { count: a.count });
    if (a.kind === 'h') return t('home.hoursAgo', { count: a.count });
    return new Date(iso).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' });
  }

  return (
    <Card style={{ gap: space.xs, borderWidth: 1, borderColor: theme.border }}>
      <Row style={{ alignItems: 'center' }}>
        {label}
        <Press accessibilityRole="button" onPress={onSeeAll} hitSlop={8}>
          <View style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ color: theme.primary, fontSize: type.body, fontWeight: weight.semibold }}>{t('home.seeAll')}</Text>
          </View>
        </Press>
      </Row>
      {sales.map((s, i) => (
        <View
          key={s.voucherId}
          accessible
          accessibilityLabel={`${s.planName}, ${formatNumber(s.priceXof, i18n.language)} ${t('home.fcfa')}, ${ageText(s.redeemedAt ?? '')}`}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.md,
            minHeight: 56,
            paddingVertical: space.xs,
            borderBottomWidth: i < sales.length - 1 ? 1 : 0,
            borderBottomColor: theme.border,
          }}
        >
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: radius.md,
              backgroundColor: withAlpha(theme.success, 0.14),
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name="ticket-outline" size={icon.sm} color={theme.success} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ color: theme.text, fontSize: type.body, fontWeight: weight.semibold, fontVariant: ['tabular-nums'] }}>
              {s.planName} · {formatNumber(s.priceXof, i18n.language)} {t('home.fcfa')}
            </Text>
            <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.caption }}>
              {shortCode(s.code)} · {s.routerName}
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end', gap: 4 }}>
            <Text style={{ color: theme.textMuted, fontSize: type.micro }}>{ageText(s.redeemedAt ?? '')}</Text>
            {s.online ? (
              <View style={{ paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: withAlpha(theme.success, 0.14) }}>
                <Text style={{ color: theme.success, fontSize: type.micro, fontWeight: weight.semibold }}>{t('home.online')}</Text>
              </View>
            ) : null}
          </View>
        </View>
      ))}
    </Card>
  );
}
