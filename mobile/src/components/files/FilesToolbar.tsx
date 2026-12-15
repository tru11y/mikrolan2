import { ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import type { MonthOption } from '@/src/lib/batchList';
import { monthLabel } from '@/src/lib/filesScreen';
import { formatNumber } from '@/src/lib/format';
import { icon, Press, radius, space, type, weight, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

export type FilesView = 'lots' | 'tickets';

/** Les deux façons de regarder le stock : par lot (ce qu'on distribue) ou par ticket. */
export function ViewSwitch({
  value,
  lots,
  tickets,
  onChange,
}: {
  value: FilesView;
  lots: number;
  tickets: number;
  onChange: (v: FilesView) => void;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: 'row',
        height: 44,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: theme.border,
        backgroundColor: theme.surface,
        padding: 3,
      }}
    >
      {(['lots', 'tickets'] as const).map((m) => {
        const on = value === m;
        return (
          <View key={m} style={{ flex: 1 }}>
            <Press
              accessibilityRole="tab"
              selected={on}
              onPress={() => onChange(m)}
              style={{
                flex: 1,
                borderRadius: radius.sm - 1,
                backgroundColor: on ? theme.surfaceAlt : 'transparent',
              }}
            >
              <View style={{ flex: 1, minHeight: 36, alignItems: 'center', justifyContent: 'center' }}>
                <Text
                  style={{
                    color: on ? theme.text : theme.textMuted,
                    fontSize: type.body,
                    fontWeight: on ? weight.bold : weight.medium,
                  }}
                >
                  {m === 'lots'
                    ? t('fichiers.viewLots', { count: lots })
                    : t('fichiers.viewTickets2', { count: tickets })}
                </Text>
              </View>
            </Press>
          </View>
        );
      })}
    </View>
  );
}

/**
 * Filtre et tri sur une seule ligne : les mois défilent à gauche, le tri reste
 * à droite. Les mois ne s'affichent que s'il y en a plusieurs — un seul mois,
 * c'est une puce qui ne filtre rien.
 */
export function BatchFilterBar({
  months,
  total,
  month,
  onMonth,
  sort,
  onSort,
}: {
  months: readonly MonthOption[];
  total: number;
  month: string | null;
  onMonth: (key: string | null) => void;
  sort: string;
  onSort: () => void;
}) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const chips = months.length > 1 ? [{ key: null as string | null, lots: total }, ...months] : [];

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        {chips.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
            {chips.map((m) => {
              const on = month === m.key;
              return (
                <Press key={m.key ?? 'all'} accessibilityRole="radio" selected={on} onPress={() => onMonth(m.key)}>
                  <View
                    style={{
                      minHeight: 40,
                      paddingHorizontal: space.md + 2,
                      borderRadius: radius.pill,
                      borderWidth: 1,
                      borderColor: on ? theme.primary : theme.border,
                      backgroundColor: on ? withAlpha(theme.primary, 0.16) : theme.surface,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: space.xs + 2,
                    }}
                  >
                    <Text
                      style={{
                        color: theme.text,
                        fontSize: type.body,
                        fontWeight: on ? weight.bold : weight.medium,
                      }}
                    >
                      {m.key ? monthLabel(m.key, i18n.language, 'short') : t('fichiers.allMonths')}
                    </Text>
                    <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                      {formatNumber(m.lots, i18n.language)}
                    </Text>
                  </View>
                </Press>
              );
            })}
          </ScrollView>
        ) : null}
      </View>
      <Press accessibilityLabel={t('rapport.batchSortA11y', { sort: t(`rapport.batchSort_${sort}`) })} onPress={onSort}>
        <View
          style={{
            minHeight: 44,
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.xs + 2,
            paddingLeft: space.sm,
          }}
        >
          <Ionicons name="swap-vertical" size={icon.sm} color={theme.primary} />
          <Text style={{ color: theme.primary, fontSize: type.body, fontWeight: weight.semibold }}>
            {t(`rapport.batchSort_${sort}`)}
          </Text>
        </View>
      </Press>
    </View>
  );
}

/** Recherche d'un code : la seule chose utile quand on cherche un ticket précis. */
export function CodeSearch({
  value,
  onChange,
  resultCount,
}: {
  value: string;
  onChange: (v: string) => void;
  /** Nombre de tickets correspondants, ou null tant que rien n'est saisi. */
  resultCount: number | null;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  return (
    <View style={{ gap: space.sm }}>
      <View
        style={{
          height: 48,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: value ? theme.primary : theme.border,
          backgroundColor: theme.surface,
          flexDirection: 'row',
          alignItems: 'center',
          paddingLeft: space.md,
          gap: space.sm,
        }}
      >
        <Ionicons name="search" size={icon.md - 2} color={theme.textMuted} />
        <TextInput
          accessibilityLabel={t('fichiers.searchCodeA11y')}
          value={value}
          onChangeText={onChange}
          placeholder={t('fichiers.searchCodePlaceholder')}
          placeholderTextColor={theme.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
          style={{ flex: 1, color: theme.text, fontSize: type.title, paddingVertical: space.sm }}
        />
        {value ? (
          <Press accessibilityLabel={t('fichiers.searchClear')} onPress={() => onChange('')}>
            <View style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="close-circle" size={icon.md - 2} color={theme.textMuted} />
            </View>
          </Press>
        ) : null}
      </View>
      <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
        {resultCount === null ? t('fichiers.searchHint') : t('fichiers.searchResults', { count: resultCount })}
      </Text>
    </View>
  );
}
