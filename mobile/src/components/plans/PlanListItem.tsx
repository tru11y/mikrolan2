import { memo } from 'react';
import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { type Plan } from '@/src/lib/api';
import { formatNumber } from '@/src/lib/format';
import { icon, Press, radius, space, type, weight, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { fmtDuration, speedLabel } from './shared';

/**
 * Une ligne par forfait : ce qu'on vend (nom, prix) d'abord, les réglages
 * techniques en dessous, les actions seulement au dépliement.
 */
export const PlanListItem = memo(function PlanListItem({
  plan,
  menuOpen,
  bestSeller,
  last,
  onToggleMenu,
  onEdit,
  onDelete,
}: {
  plan: Plan;
  menuOpen: boolean;
  bestSeller?: boolean;
  last?: boolean;
  onToggleMenu: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const p = plan;
  const details = [
    fmtDuration(p.durationMinutes),
    t('plans.devices', { count: p.sharedUsers }),
    speedLabel(p),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={{ borderBottomWidth: last ? 0 : 1, borderBottomColor: theme.border }}>
      <Press
        accessibilityRole="button"
        accessibilityLabel={`${p.name}, ${formatNumber(p.priceXof, i18n.language)} ${t('home.fcfa')}, ${details}`}
        accessibilityHint={t('plans.planOptions')}
        onPress={onToggleMenu}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingVertical: space.sm }}>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.text, fontSize: type.bodyLg, fontWeight: weight.bold }}>
                {p.name}
              </Text>
              {bestSeller ? (
                <View style={{ paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: withAlpha(theme.gold, 0.18) }}>
                  <Text style={{ color: theme.gold, fontSize: type.micro, fontWeight: weight.bold }}>{t('plans.bestSeller')}</Text>
                </View>
              ) : null}
            </View>
            <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.caption }}>
              {details}
            </Text>
          </View>
          <Text style={{ color: theme.text, fontSize: type.bodyLg, fontWeight: weight.bold, fontVariant: ['tabular-nums'] }}>
            {formatNumber(p.priceXof, i18n.language)} {t('home.fcfa')}
          </Text>
          <Ionicons name={menuOpen ? 'chevron-up' : 'chevron-down'} size={icon.sm} color={theme.textMuted} />
        </View>
      </Press>

      {menuOpen ? (
        <View style={{ flexDirection: 'row', gap: space.sm, paddingBottom: space.md }}>
          <Press accessibilityRole="button" accessibilityLabel={t('plans.editThisPlan')} onPress={onEdit} style={{ flex: 1 }}>
            <View
              style={{
                minHeight: 44,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: space.sm,
                borderRadius: radius.md,
                backgroundColor: withAlpha(theme.primary, 0.12),
              }}
            >
              <Ionicons name="create-outline" size={icon.sm} color={theme.primary} />
              <Text numberOfLines={1} style={{ color: theme.primary, fontWeight: weight.semibold, fontSize: type.body }}>{t('common.edit')}</Text>
            </View>
          </Press>
          <Press accessibilityRole="button" accessibilityLabel={t('plans.deleteThisPlan')} onPress={onDelete} style={{ flex: 1 }}>
            <View
              style={{
                minHeight: 44,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: space.sm,
                borderRadius: radius.md,
                backgroundColor: withAlpha(theme.danger, 0.12),
              }}
            >
              <Ionicons name="trash-outline" size={icon.sm} color={theme.danger} />
              <Text numberOfLines={1} style={{ color: theme.danger, fontWeight: weight.semibold, fontSize: type.body }}>{t('common.delete')}</Text>
            </View>
          </Press>
        </View>
      ) : null}
    </View>
  );
});
