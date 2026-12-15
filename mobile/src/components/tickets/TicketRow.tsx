import { ActivityIndicator, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import type { VoucherSearchItem } from '@/src/lib/api';
import { isTicketActionable, ticketMetaLine } from '@/src/lib/ticketPresentation';
import { TICKET_STATUS_LABEL, TICKET_STATUS_TONE } from '@/src/lib/ticketSearch';
import {
  Badge,
  icon,
  Mono,
  Press,
  radius,
  Row,
  space,
  type,
  weight,
  withAlpha,
  type IoniconName,
} from '@/src/components/ui';
import { CopyLine } from '@/src/components/tickets/CopyLine';
import { useTheme } from '@/src/providers/theme-provider';

export type TicketAction = 'share' | 'print' | 'download';

const ACTION_ICON: Record<TicketAction, IoniconName> = {
  share: 'share-outline',
  print: 'print-outline',
  download: 'download-outline',
};

const ACTIONS: readonly TicketAction[] = ['share', 'print', 'download'];

function ActionButton({
  action,
  label,
  loading,
  disabled,
  onPress,
}: {
  action: TicketAction;
  label: string;
  loading: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Press
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        gap: space.xs,
        minHeight: 48,
        paddingVertical: space.sm,
        borderRadius: radius.md,
        backgroundColor: withAlpha(theme.primary, 0.08),
      }}
    >
      <View style={{ height: icon.md, justifyContent: 'center' }}>
        {loading ? (
          <ActivityIndicator color={theme.primary} size="small" />
        ) : (
          <Ionicons name={ACTION_ICON[action]} size={icon.sm} color={theme.primary} />
        )}
      </View>
      <Text numberOfLines={1} style={{ color: theme.primary, fontSize: type.caption, fontWeight: weight.semibold }}>
        {label}
      </Text>
    </Press>
  );
}

/**
 * Un ticket du lot : une ligne = un ticket. Les actions (partage, impression, téléchargement)
 * n'apparaissent qu'au dépliement — la liste reste lisible et on ne réimprime pas par erreur.
 */
export function TicketRow({
  item,
  open,
  onToggle,
  busyAction,
  locked,
  onAct,
  last,
}: {
  item: VoucherSearchItem;
  open: boolean;
  onToggle: () => void;
  /** Action en cours sur CE ticket. */
  busyAction: TicketAction | null;
  /** Une action est en cours sur un autre ticket. */
  locked: boolean;
  onAct: (action: TicketAction) => void;
  last: boolean;
}) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const actionable = isTicketActionable(item.status);
  const label: Record<TicketAction, string> = {
    share: t('common.share'),
    print: t('common.print'),
    download: t('common.download'),
  };

  return (
    <View
      style={{
        paddingVertical: space.sm,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: theme.border,
      }}
    >
      <Press
        accessibilityLabel={item.code}
        accessibilityHint={t('lotTickets.rowHint')}
        selected={open}
        onPress={onToggle}
      >
        <Row style={{ gap: space.md, minHeight: 44 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Mono
              numberOfLines={1}
              style={{ color: theme.text, fontSize: type.title, fontWeight: weight.bold, letterSpacing: 1 }}
            >
              {item.code}
            </Mono>
            <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.caption }}>
              {ticketMetaLine(item.plan, i18n.language)}
            </Text>
          </View>
          <Badge label={TICKET_STATUS_LABEL[item.status]} tone={TICKET_STATUS_TONE[item.status]} />
          <View style={{ width: icon.md, alignItems: 'center' }}>
            <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={icon.sm} color={theme.textMuted} />
          </View>
        </Row>
      </Press>

      {open ? (
        <View style={{ gap: space.sm, marginTop: space.xs }}>
          <CopyLine label={t('lotTickets.codeLabel')} value={item.code} accessibilityLabel={t('lotTickets.copyCode')} />
          {actionable ? (
            <Row style={{ gap: space.sm }}>
              {ACTIONS.map((action) => (
                <ActionButton
                  key={action}
                  action={action}
                  label={label[action]}
                  loading={busyAction === action}
                  disabled={locked || busyAction !== null}
                  onPress={() => onAct(action)}
                />
              ))}
            </Row>
          ) : (
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{t('lotTickets.revokedNotice')}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}
