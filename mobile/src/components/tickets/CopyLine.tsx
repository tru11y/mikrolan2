import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';
import { reportSilent } from '@/src/lib/report';
import { icon, Mono, Press, Row, space, type, weight } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

/**
 * Une valeur technique qu'un vendeur peut avoir besoin de transmettre (code de ticket,
 * adresse MAC) : affichée en entier, copiable d'une touche, coche verte 1,5 s.
 */
export function CopyLine({
  label,
  value,
  accessibilityLabel,
  strong,
}: {
  label: string;
  value: string;
  accessibilityLabel: string;
  /** Met la valeur en avant (code du ticket), au lieu d'une ligne de détail discrète. */
  strong?: boolean;
}) {
  const theme = useTheme();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  async function copy() {
    try {
      await Clipboard.setStringAsync(value);
    } catch (err) {
      reportSilent('tickets.copy', err, { label });
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }

  return (
    <Press accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={copy}>
      <Row style={{ minHeight: 44, gap: space.md }}>
        <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{label}</Text>
        <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-end' }}>
          <Mono
            style={{
              color: theme.text,
              fontSize: strong ? type.title : type.caption,
              fontWeight: strong ? weight.bold : weight.regular,
              letterSpacing: strong ? 1 : 0,
            }}
          >
            {value}
          </Mono>
        </View>
        <View style={{ width: icon.md, alignItems: 'center' }}>
          <Ionicons
            name={copied ? 'checkmark' : 'copy-outline'}
            size={icon.sm}
            color={copied ? theme.success : theme.textMuted}
          />
        </View>
      </Row>
    </Press>
  );
}
