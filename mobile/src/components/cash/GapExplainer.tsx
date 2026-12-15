import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { icon, radius, space, type, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

/**
 * Encart permanent — JAMAIS repliable, jamais masqué derrière un geste.
 * C'est le garde-fou éditorial du dispositif : on affiche un écart, on
 * n'accuse personne. Voir docs/CAISSE_RAPPROCHEMENT.md §7.
 */
export function GapExplainer({ extraKey }: { extraKey?: string | null }) {
  const theme = useTheme();
  const { t } = useTranslation();
  return (
    <View
      style={{
        gap: space.sm,
        padding: space.md,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: theme.border,
        backgroundColor: withAlpha(theme.textMuted, 0.06),
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Ionicons name="information-circle-outline" size={icon.sm} color={theme.textMuted} />
        <Text style={{ color: theme.text, fontSize: type.caption, fontWeight: '700' }}>
          {t('cash.gapExplainTitle')}
        </Text>
      </View>
      <Text style={{ color: theme.textMuted, fontSize: type.caption, lineHeight: 19 }}>
        {t('cash.gapExplainBody')}
      </Text>
      <Text style={{ color: theme.textMuted, fontSize: type.micro, lineHeight: 17 }}>
        {t('cash.delayNotice')}
      </Text>
      <Text style={{ color: theme.textMuted, fontSize: type.micro, lineHeight: 17 }}>
        {t('cash.widerThanSalesNotice')}
      </Text>
      {extraKey ? (
        <Text style={{ color: theme.textMuted, fontSize: type.micro, lineHeight: 17 }}>
          {t(extraKey)}
        </Text>
      ) : null}
    </View>
  );
}
