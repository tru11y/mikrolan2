import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import type { VoucherItem } from '@/src/lib/api';
import { voucherStatusLabel } from '@/src/lib/enumLabels';
import { Badge, icon, Mono, Press, radius, space, type, weight, type Tone } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { ActionPill } from './ActionPill';

const STATUS_TONE: Record<VoucherItem['status'], Tone> = {
  GENERATED: 'primary',
  ACTIVE: 'success',
  USED: 'muted',
  EXPIRED: 'warning',
  REVOKED: 'danger',
};

/**
 * Un ticket : le code d'abord, en chiffre monospace — c'est ce qu'on lit à voix
 * haute au client. Le QR reste dans le PDF et le partage.
 */
export function TicketRow({
  voucher,
  planLabel,
  open,
  onToggle,
  onShare,
  onRevoke,
  onDelete,
}: {
  voucher: VoucherItem;
  /** « Journée · 500 FCFA », ou null quand le forfait est inconnu. */
  planLabel: string | null;
  open: boolean;
  onToggle: () => void;
  onShare: () => void;
  onRevoke: () => void;
  onDelete: () => void;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  const provisioned = voucher.provisioned === true;
  const status = voucherStatusLabel(t, voucher.status);
  const canRevoke = voucher.status !== 'REVOKED' && voucher.status !== 'ACTIVE';
  const canDelete = voucher.status !== 'ACTIVE';

  return (
    <View
      style={{
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: theme.border,
        backgroundColor: theme.surface,
      }}
    >
      <Press
        accessibilityHint={t('fichiers.ticketOpenHint')}
        accessibilityLabel={`${provisioned ? voucher.code : t('fichiers.voucherUnavailable')}, ${status}`}
        selected={open}
        onPress={onToggle}
        scaleTo={0.99}
      >
        <View
          style={{
            minHeight: 56,
            paddingHorizontal: space.lg - 2,
            paddingVertical: space.sm,
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.md - 2,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            {provisioned ? (
              <Mono numberOfLines={1} style={{ color: theme.text, fontSize: type.title, letterSpacing: 0.5 }}>
                {voucher.code}
              </Mono>
            ) : (
              <Text
                numberOfLines={1}
                style={{ color: theme.warning, fontSize: type.bodyLg, fontWeight: weight.semibold }}
              >
                {t('fichiers.voucherUnavailable')}
              </Text>
            )}
            <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.caption }}>
              {planLabel ?? t('fichiers.voucherNotProvisioned')}
            </Text>
          </View>
          <Badge label={status} tone={STATUS_TONE[voucher.status]} />
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={icon.md - 2} color={theme.textMuted} />
        </View>
      </Press>

      {open ? (
        <View
          style={{
            flexDirection: 'row',
            gap: space.sm,
            paddingHorizontal: space.lg - 2,
            paddingBottom: space.md,
          }}
        >
          {provisioned ? (
            <ActionPill name="share-outline" label={t('common.share')} color={theme.primary} onPress={onShare} />
          ) : null}
          {canRevoke ? (
            <ActionPill name="ban-outline" label={t('common.revoke')} color={theme.danger} onPress={onRevoke} />
          ) : null}
          {canDelete ? (
            <ActionPill name="trash-outline" label={t('common.delete')} color={theme.danger} onPress={onDelete} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
