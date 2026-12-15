import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { icon, Press, radius, space, type as typeScale, weight } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import type { IoniconName } from '@/src/components/ui';

/**
 * Connexion par un fournisseur tiers (Google, Apple). Les deux boutons étaient
 * dupliqués dans l'écran avec les mêmes 12 lignes de style ; un seul composant
 * garantit la même cible tactile et le même alignement d'icône.
 */
export function AuthProviderButton({
  iconName,
  label,
  onPress,
  disabled,
}: {
  iconName: IoniconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Press
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      scaleTo={0.98}
      style={{
        minHeight: 48,
        borderRadius: radius.sm,
        borderWidth: 1,
        borderColor: theme.border,
        backgroundColor: theme.surface,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <View
        style={{
          minHeight: 48,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: space.sm,
        }}
      >
        <Ionicons name={iconName} size={icon.md} color={theme.text} />
        <Text style={{ color: theme.text, fontSize: typeScale.body, fontWeight: weight.semibold }}>{label}</Text>
      </View>
    </Press>
  );
}
