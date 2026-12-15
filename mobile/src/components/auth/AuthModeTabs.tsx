import { Text, View } from 'react-native';
import { Press, radius, space, type as typeScale, weight, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import type { AuthMode } from '@/src/lib/authForm';

/**
 * Le mode était un lien tout en bas de l'écran : on ne savait pas si l'on se
 * connectait ou si l'on créait un compte avant d'avoir lu le titre. Ici le
 * choix est la première chose visible, et il est annoncé comme un groupe radio.
 */
export function AuthModeTabs({
  mode,
  onChange,
  loginLabel,
  signupLabel,
}: {
  mode: AuthMode;
  onChange: (next: AuthMode) => void;
  loginLabel: string;
  signupLabel: string;
}) {
  const theme = useTheme();
  const options: { value: AuthMode; label: string }[] = [
    { value: 'login', label: loginLabel },
    { value: 'signup', label: signupLabel },
  ];

  return (
    <View
      style={{
        flexDirection: 'row',
        gap: space.xs,
        padding: space.xs,
        borderRadius: radius.md,
        backgroundColor: theme.surfaceAlt,
      }}
    >
      {options.map((o) => {
        const active = o.value === mode;
        return (
          <Press
            key={o.value}
            accessibilityRole="tab"
            accessibilityLabel={o.label}
            selected={active}
            onPress={() => onChange(o.value)}
            scaleTo={0.985}
            style={{
              flex: 1,
              minHeight: 44,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radius.sm,
              backgroundColor: active ? withAlpha(theme.primary, 0.16) : 'transparent',
            }}
          >
            <View style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text
                style={{
                  color: active ? theme.primary : theme.textMuted,
                  fontSize: typeScale.body,
                  fontWeight: active ? weight.bold : weight.semibold,
                }}
              >
                {o.label}
              </Text>
            </View>
          </Press>
        );
      })}
    </View>
  );
}
