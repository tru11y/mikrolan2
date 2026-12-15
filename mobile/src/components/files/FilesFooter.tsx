import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Banner, Button, icon, Press, radius, space, type, weight, type IoniconName } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

/** Une action d'entretien : discrète, sans couleur d'alerte tant qu'on n'y touche pas. */
function MaintenanceAction({ name, label, onPress }: { name: IoniconName; label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Press accessibilityLabel={label} onPress={onPress} style={{ flex: 1 }}>
      <View
        style={{
          minHeight: 44,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: space.xs + 2,
        }}
      >
        <Ionicons name={name} size={icon.sm} color={theme.textMuted} />
        <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.body }}>
          {label}
        </Text>
      </View>
    </Press>
  );
}

/**
 * Entretien du stock : importer ce qui existe déjà sur le routeur, nettoyer les
 * tickets devenus inutiles. Deux gestes rares, donc en bas de liste et non en
 * tête — ils ne doivent pas concurrencer les lots à vendre.
 */
export function MaintenanceActions({ onImport, onCleanup }: { onImport: (() => void) | null; onCleanup: () => void }) {
  const theme = useTheme();
  const { t } = useTranslation();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        borderTopWidth: 1,
        borderTopColor: theme.border,
        paddingTop: space.sm,
      }}
    >
      {onImport ? (
        <MaintenanceAction name="download-outline" label={t('fichiers.importTitle')} onPress={onImport} />
      ) : null}
      <MaintenanceAction name="sparkles-outline" label={t('fichiers.cleanupTitle')} onPress={onCleanup} />
    </View>
  );
}

/** Le compte rendu d'un import ou d'un nettoyage, refermé par l'opérateur. */
export function ResultBanner({
  tone,
  title,
  lines,
  onDismiss,
}: {
  tone: 'success' | 'warning';
  title: string;
  lines: readonly string[];
  onDismiss: () => void;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  return (
    <Banner tone={tone}>
      <View style={{ gap: space.sm }}>
        <Text style={{ color: theme.text, fontSize: type.body, fontWeight: weight.bold }}>{title}</Text>
        {lines.map((line) => (
          <Text key={line} style={{ color: theme.text, fontSize: type.body }}>
            {line}
          </Text>
        ))}
        <Button title={t('fichiers.cleanupDoneButton')} variant="ghost" onPress={onDismiss} />
      </View>
    </Banner>
  );
}

/** Entête d'un mois : le mois, puis ce qu'il contient. */
export function MonthHeader({ label, detail }: { label: string; detail: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: space.sm,
        borderRadius: radius.xs,
      }}
    >
      <Text accessibilityRole="header" style={{ color: theme.text, fontSize: type.title, fontWeight: weight.bold }}>
        {label}
      </Text>
      <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{detail}</Text>
    </View>
  );
}
