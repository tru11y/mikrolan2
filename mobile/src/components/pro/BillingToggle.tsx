import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Press, radius, space, type as typeScale, weight, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

/**
 * Mensuel / annuel. La remise annoncée vient de la grille serveur, jamais d'un
 * littéral : changer les prix côté admin change ce badge sans republier l'app.
 */
export function BillingToggle({
  annual,
  discount,
  onChange,
}: {
  annual: boolean;
  discount: number;
  onChange: (v: boolean) => void;
}) {
  const theme = useTheme();
  const { t } = useTranslation();

  return (
    <View
      style={{
        alignSelf: 'center',
        flexDirection: 'row',
        gap: space.xs,
        backgroundColor: theme.surface,
        borderRadius: radius.lg,
        padding: space.xs + 2,
      }}
    >
      {[false, true].map((isAnnual) => {
        const active = annual === isAnnual;
        return (
          <Press
            key={String(isAnnual)}
            accessibilityRole="tab"
            selected={active}
            accessibilityLabel={isAnnual ? t('pro.annualPayment') : t('pro.monthlyPayment')}
            onPress={() => onChange(isAnnual)}
            scaleTo={0.95}
          >
            <View
              style={{
                minHeight: 44,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: space.xs + 2,
                borderRadius: radius.md,
                paddingHorizontal: space.xl,
                backgroundColor: active ? theme.primary : 'transparent',
              }}
            >
              <Text
                style={{
                  color: active ? theme.primaryText : theme.textMuted,
                  fontWeight: weight.bold,
                  fontSize: typeScale.body,
                }}
              >
                {isAnnual ? t('pro.annual') : t('pro.monthly')}
              </Text>
              {isAnnual ? (
                <View
                  style={{
                    borderRadius: radius.pill,
                    paddingHorizontal: space.sm - 2,
                    paddingVertical: 1,
                    backgroundColor: active ? withAlpha(theme.goldText, 0.2) : withAlpha(theme.gold, 0.16),
                  }}
                >
                  <Text
                    style={{
                      color: active ? theme.primaryText : theme.gold,
                      fontSize: typeScale.micro,
                      fontWeight: weight.heavy,
                    }}
                  >
                    -{discount}%
                  </Text>
                </View>
              ) : null}
            </View>
          </Press>
        );
      })}
    </View>
  );
}
