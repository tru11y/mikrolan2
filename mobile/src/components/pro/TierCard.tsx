import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { formatXof, monthlyPrice, periodPrice, type Tier } from '@/src/config/tiers';
import { formatNumber } from '@/src/lib/format';
import { icon, Press, radius, Row, space, type as typeScale, weight } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

type Marker = { label: string; bg: string; fg: string } | null;

/**
 * Une formule : son nom, son prix pour la périodicité choisie, puis ce qu'elle
 * contient. Un seul marqueur à la fois (actuelle, conseillée, ou le badge de la
 * grille) — trois rubans concurrents ne disaient plus lequel comptait.
 */
export function TierCard({
  tier,
  annual,
  selected,
  recommended,
  current,
  onPress,
}: {
  tier: Tier;
  annual: boolean;
  selected: boolean;
  recommended: boolean;
  current: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();

  const accent = current ? theme.success : recommended ? theme.gold : selected ? theme.primary : theme.border;

  const marker: Marker = current
    ? { label: t('pro.currentPlan'), bg: theme.success, fg: theme.goldText }
    : recommended
      ? { label: t('pro.recommendedForYou'), bg: theme.gold, fg: theme.goldText }
      : tier.badge
        ? { label: tier.badge, bg: theme.surfaceAlt, fg: theme.textMuted }
        : null;

  return (
    <Press
      accessibilityRole="radio"
      selected={selected}
      accessibilityLabel={`${tier.name}, ${formatXof(monthlyPrice(tier, annual))} ${t('pro.perMonth')}`}
      onPress={onPress}
      scaleTo={0.985}
      style={{
        borderRadius: radius.lg,
        borderWidth: selected || recommended || current ? 2 : 0,
        borderColor: accent,
        backgroundColor: theme.surface,
        paddingTop: marker ? space.xxl : space.lg,
        paddingHorizontal: space.lg,
        paddingBottom: space.lg,
        overflow: 'hidden',
      }}
    >
      {marker ? (
        <View
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            backgroundColor: marker.bg,
            borderBottomLeftRadius: radius.md,
            paddingHorizontal: space.md,
            paddingVertical: space.xs,
          }}
        >
          <Text
            style={{
              color: marker.fg,
              fontSize: typeScale.micro,
              fontWeight: weight.heavy,
              letterSpacing: 0.5,
            }}
          >
            {marker.label}
          </Text>
        </View>
      ) : null}

      <Row style={{ alignItems: 'flex-start', gap: space.md }}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Row style={{ justifyContent: 'flex-start', gap: space.sm }}>
            <Text style={{ color: theme.text, fontSize: typeScale.h2, fontWeight: weight.heavy }}>{tier.name}</Text>
            {selected ? (
              <View style={{ width: icon.sm, alignItems: 'center' }}>
                <Ionicons name="checkmark-circle" size={icon.sm} color={theme.primary} />
              </View>
            ) : null}
          </Row>
          <Text style={{ color: theme.textMuted, fontSize: typeScale.caption }}>{tier.tagline}</Text>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Text
            style={{
              color: theme.gold,
              fontSize: typeScale.h2,
              fontWeight: weight.heavy,
              fontVariant: ['tabular-nums'],
            }}
          >
            {formatNumber(monthlyPrice(tier, annual), i18n.language)} F
          </Text>
          <Text style={{ color: theme.textMuted, fontSize: typeScale.micro }}>{t('pro.perMonth')}</Text>
          {annual ? (
            <Text style={{ color: theme.textMuted, fontSize: typeScale.micro, marginTop: 2 }}>
              {t('pro.perYear', { price: formatXof(periodPrice(tier, true)) })}
            </Text>
          ) : null}
        </View>
      </Row>

      <View
        style={{
          gap: space.sm,
          marginTop: space.lg,
          paddingTop: space.md,
          borderTopWidth: 1,
          borderTopColor: theme.border,
        }}
      >
        {tier.features.map((f) => (
          <Row key={f.label} style={{ justifyContent: 'flex-start', gap: space.sm }}>
            <View style={{ width: icon.sm, alignItems: 'center' }}>
              <Ionicons
                name={f.included ? 'checkmark' : 'close'}
                size={icon.sm}
                color={f.included ? theme.success : theme.textMuted}
              />
            </View>
            <Text
              style={{
                color: f.included ? theme.text : theme.textMuted,
                fontSize: typeScale.caption,
                flex: 1,
                opacity: f.included ? 1 : 0.55,
              }}
            >
              {f.label}
            </Text>
          </Row>
        ))}
      </View>
    </Press>
  );
}
