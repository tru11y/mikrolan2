import type { PropsWithChildren } from 'react';
import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { icon, Press, Row, space, type, weight } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

/** Une ligne « libellé → valeur » des détails d'un ticket. */
export function DetailLine({ label, value, color }: { label: string; value: string; color?: string }) {
  const theme = useTheme();
  return (
    <Row style={{ gap: space.md, minHeight: 24 }}>
      <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{label}</Text>
      <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-end' }}>
        <Text
          style={{
            color: color ?? theme.text,
            fontSize: type.caption,
            fontWeight: color ? weight.semibold : weight.regular,
            textAlign: 'right',
          }}
        >
          {value}
        </Text>
      </View>
    </Row>
  );
}

/**
 * Bloc de détails replié par défaut : le verdict doit rester lisible d'un coup d'œil,
 * les valeurs secondaires n'apparaissent que si le vendeur les demande.
 */
export function DetailSection({
  title,
  open,
  onToggle,
  hint,
  children,
}: PropsWithChildren<{ title: string; open: boolean; onToggle: () => void; hint: string }>) {
  const theme = useTheme();
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.border, paddingTop: space.sm }}>
      <Press accessibilityLabel={title} accessibilityHint={hint} selected={open} onPress={onToggle}>
        <Row style={{ minHeight: 44, gap: space.md }}>
          <Text style={{ color: theme.text, fontSize: type.caption, fontWeight: weight.bold, flex: 1 }}>{title}</Text>
          <View style={{ width: icon.md, alignItems: 'center' }}>
            <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={icon.sm} color={theme.textMuted} />
          </View>
        </Row>
      </Press>
      {open ? <View style={{ gap: space.sm, paddingBottom: space.sm }}>{children}</View> : null}
    </View>
  );
}
