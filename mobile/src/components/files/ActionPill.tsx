import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { icon, Press, radius, space, type, weight, withAlpha, type IoniconName } from '@/src/components/ui';

/**
 * Une action d'une ligne dépliée : icône et libellé côte à côte, jamais en
 * dessous — le texte reste lisible à 12 px et la cible fait 44 px de haut.
 */
export function ActionPill({
  name,
  label,
  color,
  onPress,
  disabled,
  loading,
}: {
  name: IoniconName;
  label: string;
  color: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
}) {
  return (
    <Press
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      style={{
        flex: 1,
        borderRadius: radius.sm,
        backgroundColor: withAlpha(color, 0.1),
        opacity: loading ? 0.5 : 1,
      }}
    >
      <View
        style={{
          minHeight: 44,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: space.xs + 2,
          paddingHorizontal: space.sm,
        }}
      >
        <Ionicons name={loading ? 'hourglass-outline' : name} size={icon.sm} color={color} />
        <Text numberOfLines={1} style={{ color, fontSize: type.caption, fontWeight: weight.semibold }}>
          {label}
        </Text>
      </View>
    </Press>
  );
}
