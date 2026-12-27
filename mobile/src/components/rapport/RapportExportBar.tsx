import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { icon, Press, radius, space, type as typeScale, weight } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import type { IoniconName } from '@/src/components/ui';

function ExportButton({
  name,
  label,
  disabled,
  onPress,
}: {
  name: IoniconName;
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const color = disabled ? theme.textMuted : theme.text;
  return (
    <Press accessibilityLabel={label} disabled={disabled} onPress={onPress} style={{ flex: 1 }}>
      <View
        style={{
          minHeight: 48,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: space.sm,
          backgroundColor: theme.surface,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: theme.border,
        }}
      >
        <Ionicons name={name} size={icon.sm} color={color} />
        <Text numberOfLines={1} style={{ color, fontSize: typeScale.body, fontWeight: weight.bold }}>
          {label}
        </Text>
      </View>
    </Press>
  );
}

/**
 * Exports du rapport. Tant que les chiffres ne sont pas chargés, les boutons
 * sont désactivés pour de bon : avant, l'appui ne faisait rien sans le dire.
 */
export function RapportExportBar({
  csvLabel,
  pdfLabel,
  disabled,
  onCsv,
  onPdf,
}: {
  csvLabel: string;
  pdfLabel: string;
  disabled: boolean;
  onCsv: () => void;
  onPdf: () => void;
}) {
  return (
    <View style={{ flexDirection: 'row', gap: space.sm }}>
      <ExportButton name="document-text-outline" label={csvLabel} disabled={disabled} onPress={onCsv} />
      <ExportButton name="download-outline" label={pdfLabel} disabled={disabled} onPress={onPdf} />
    </View>
  );
}
