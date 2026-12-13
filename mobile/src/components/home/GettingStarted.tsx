import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import type { StartStep } from '@/src/lib/homeWelcome';
import { Card, Press, radius, Row, space, type, weight, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

type Props = {
  steps: StartStep[];
  onStep: (key: StartStep['key']) => void;
  label: React.ReactNode;
};

const TEXT = {
  router: ['home.stepRouter', 'home.stepRouterSub', 'home.stepRouterCta'],
  plan: ['home.stepPlan', 'home.stepPlanSub', 'home.stepPlanCta'],
  sale: ['home.stepSale', 'home.stepSaleSub', 'home.stepSaleCta'],
} as const;

/** « Bien démarrer » : le chemin vers le premier ticket vendu, une seule action à la fois. */
export function GettingStarted({ steps, onStep, label }: Props) {
  const theme = useTheme();
  const { t } = useTranslation();
  const done = steps.filter((s) => s.done).length;
  const current = steps.find((s) => !s.done)?.key;

  return (
    <Card style={{ gap: space.xs, borderWidth: 1, borderColor: withAlpha(theme.primary, 0.45), backgroundColor: withAlpha(theme.primary, 0.06) }}>
      <Row style={{ alignItems: 'center' }}>
        {label}
        <Text style={{ color: theme.textMuted, fontSize: type.caption, fontVariant: ['tabular-nums'] }}>
          {t('home.startProgress', { done, total: steps.length })}
        </Text>
      </Row>
      <View
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: steps.length, now: done }}
        style={{ height: 6, borderRadius: 3, backgroundColor: theme.surfaceAlt, marginVertical: space.xs }}
      >
        <View style={{ width: `${(done / steps.length) * 100}%`, height: 6, borderRadius: 3, backgroundColor: theme.primary }} />
      </View>
      {steps.map((s, i) => {
        const [title, sub, cta] = TEXT[s.key];
        const isCurrent = s.key === current;
        return (
          <View
            key={s.key}
            style={{
              flexDirection: 'row',
              gap: space.md,
              paddingVertical: space.sm + 2,
              borderBottomWidth: i < steps.length - 1 ? 1 : 0,
              borderBottomColor: theme.border,
            }}
          >
            <View
              style={{
                width: 30,
                height: 30,
                borderRadius: 15,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: s.done ? withAlpha(theme.success, 0.16) : isCurrent ? theme.primary : 'transparent',
                borderWidth: s.done || isCurrent ? 0 : 1.5,
                borderColor: theme.border,
              }}
            >
              {s.done ? (
                <Ionicons name="checkmark" size={16} color={theme.success} accessibilityLabel={t('home.stepDone')} />
              ) : (
                <Text style={{ color: isCurrent ? theme.primaryText : theme.textMuted, fontSize: type.body, fontWeight: weight.bold }}>{i + 1}</Text>
              )}
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text
                style={{
                  color: s.done || !isCurrent ? theme.textMuted : theme.text,
                  fontSize: type.body,
                  fontWeight: weight.semibold,
                  textDecorationLine: s.done ? 'line-through' : 'none',
                }}
              >
                {t(title)}
              </Text>
              {!s.done ? <Text style={{ color: theme.textMuted, fontSize: type.caption, lineHeight: 18 }}>{t(sub)}</Text> : null}
              {isCurrent ? (
                <Press
                  accessibilityRole="button"
                  onPress={() => onStep(s.key)}
                  style={{ alignSelf: 'flex-start', marginTop: space.sm, minHeight: 44, paddingHorizontal: space.lg, borderRadius: radius.md, backgroundColor: theme.primary, justifyContent: 'center' }}
                >
                  <Text style={{ color: theme.primaryText, fontSize: type.body, fontWeight: weight.semibold }}>{t(cta)}</Text>
                </Press>
              ) : null}
            </View>
          </View>
        );
      })}
    </Card>
  );
}
