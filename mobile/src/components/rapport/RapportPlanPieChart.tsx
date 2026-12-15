import { memo, useMemo } from 'react';
import { Text, View } from 'react-native';
import { PieChart } from 'react-native-gifted-charts';
import { buildPlanSlices, type PlanSale } from '@/src/lib/planSlices';
import { useTheme, useThemeMode } from '@/src/providers/theme-provider';

// Palette catégorielle validée (skill dataviz, scripts/validate_palette.js) :
// sombre sur #111821 et claire sur #FFFFFF, écarts daltoniens ≥ 10. En clair,
// quatre teintes passent sous 3:1 face au fond : la légende écrite compense.
const DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23'];
const LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17'];
const OTHERS = { dark: '#5E6B7C', light: '#8C97A6' };

/** Tickets vendus par forfait : anneau + légende (nom, nombre, part). */
export const RapportPlanPieChart = memo(function RapportPlanPieChart({
  plans,
  othersLabel,
  totalLabel,
  a11ySummary,
}: {
  plans: PlanSale[];
  othersLabel: string;
  totalLabel: (count: number) => string;
  a11ySummary: (top: string, percent: number) => string;
}) {
  const theme = useTheme();
  const dark = useThemeMode().mode === 'dark';
  const series = dark ? DARK : LIGHT;
  const slices = useMemo(() => buildPlanSlices(plans, othersLabel), [plans, othersLabel]);
  if (!slices.length) return null;

  const total = slices.reduce((s, x) => s + x.count, 0);
  const colorOf = (slot: number | null) => (slot == null ? (dark ? OTHERS.dark : OTHERS.light) : series[slot]);

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={a11ySummary(slices[0].name, slices[0].percent)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}
    >
      <PieChart
        data={slices.map((s) => ({ value: s.count, color: colorOf(s.colorSlot) }))}
        donut
        radius={64}
        innerRadius={42}
        innerCircleColor={theme.surface}
        strokeColor={theme.surface}
        strokeWidth={2}
        centerLabelComponent={() => (
          <View style={{ alignItems: 'center' }}>
            <Text style={{ color: theme.text, fontSize: 18, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{total}</Text>
            <Text style={{ color: theme.textMuted, fontSize: 11 }}>{totalLabel(total)}</Text>
          </View>
        )}
      />
      <View style={{ flex: 1, gap: 8 }}>
        {slices.map((s) => (
          <View key={s.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: colorOf(s.colorSlot) }} />
            <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontSize: 14 }}>{s.name}</Text>
            <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{s.count}</Text>
            <Text style={{ width: 40, textAlign: 'right', color: theme.textMuted, fontSize: 13, fontVariant: ['tabular-nums'] }}>{s.percent} %</Text>
          </View>
        ))}
      </View>
    </View>
  );
});
