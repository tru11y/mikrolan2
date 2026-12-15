import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import type { BatchRow as BatchRowData } from '@/src/lib/batchList';
import { batchDateLabel, batchStateInfo, canDistribute } from '@/src/lib/filesScreen';
import { icon, Press, radius, space, type, useToneColor, weight, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { ActionPill } from './ActionPill';

export type DistributeKind = 'download' | 'print' | 'share';

/**
 * Un lot : une seule ligne tant qu'on n'y touche pas — le forfait, le nombre
 * de tickets et ce qu'il en reste à vendre. Distribuer et surtout supprimer
 * n'apparaissent qu'au dépliement : aucune action irréversible à une touche
 * de distance dans une liste qu'on parcourt.
 */
export function BatchRow({
  row,
  open,
  onToggle,
  busyKind,
  locked,
  onDistribute,
  onViewCodes,
  onDelete,
}: {
  row: BatchRowData;
  open: boolean;
  onToggle: () => void;
  /** Action de distribution en cours sur ce lot, s'il y en a une. */
  busyKind: DistributeKind | null;
  /** Une action est en cours (ici ou ailleurs) : on ne déclenche rien de plus. */
  locked: boolean;
  onDistribute: (kind: DistributeKind) => void;
  onViewCodes: () => void;
  onDelete: () => void;
}) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const toneColor = useToneColor();
  const state = batchStateInfo(row, t);
  const stateColor = toneColor(state.tone);
  const title = t('rapport.batchTitle', { plan: row.planName, count: row.titleCount });
  const distributable = canDistribute(row);
  const busy = busyKind !== null;

  return (
    <View>
      <Press
        accessibilityHint={t('fichiers.lotOpenHint')}
        accessibilityLabel={`${title}, ${state.text}`}
        selected={open}
        onPress={onToggle}
        scaleTo={0.99}
      >
        <View
          style={{
            minHeight: 60,
            paddingHorizontal: space.lg - 2,
            paddingVertical: space.md - 2,
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.md - 2,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={{ color: theme.text, fontSize: type.bodyLg, fontWeight: weight.semibold }}>
              {title}
            </Text>
            <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.caption }}>
              {t('rapport.batchSeq', { seq: row.seq })} · {batchDateLabel(row.createdAt, i18n.language)}
            </Text>
          </View>
          <View
            style={{
              paddingHorizontal: space.sm,
              paddingVertical: 3,
              borderRadius: radius.xs + 2,
              backgroundColor: withAlpha(stateColor, 0.14),
            }}
          >
            <Text style={{ color: stateColor, fontSize: type.caption, fontWeight: weight.semibold }}>{state.text}</Text>
          </View>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={icon.md - 2} color={theme.textMuted} />
        </View>
      </Press>

      {open ? (
        <View style={{ paddingHorizontal: space.lg - 2, paddingBottom: space.md, gap: space.sm }}>
          {distributable ? (
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <ActionPill
                name="share-outline"
                label={t('common.share')}
                color={theme.primary}
                onPress={() => onDistribute('share')}
                disabled={busy}
                loading={busyKind === 'share'}
              />
              <ActionPill
                name="print-outline"
                label={t('common.print')}
                color={theme.primary}
                onPress={() => onDistribute('print')}
                disabled={busy}
                loading={busyKind === 'print'}
              />
              <ActionPill
                name="document-outline"
                label={t('tickets.formatPdf')}
                color={theme.primary}
                onPress={() => onDistribute('download')}
                disabled={busy}
                loading={busyKind === 'download'}
              />
            </View>
          ) : (
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{t('fichiers.lotNoDistributable')}</Text>
          )}

          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              borderTopWidth: 1,
              borderTopColor: theme.border,
            }}
          >
            {row.available > 0 ? (
              <Press accessibilityRole="link" onPress={onViewCodes} disabled={locked}>
                <View style={{ minHeight: 44, justifyContent: 'center', paddingRight: space.md }}>
                  <Text style={{ color: theme.primary, fontSize: type.body, fontWeight: weight.semibold }}>
                    {t('fichiers.viewCodesOfLot', { count: row.available })}
                  </Text>
                </View>
              </Press>
            ) : (
              <View />
            )}
            <Press accessibilityLabel={t('fichiers.deleteBatch')} onPress={onDelete} disabled={locked}>
              <View
                style={{
                  minHeight: 44,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: space.xs + 2,
                  paddingLeft: space.md,
                }}
              >
                <Ionicons name="trash-outline" size={icon.sm} color={theme.danger} />
                <Text style={{ color: theme.danger, fontSize: type.body, fontWeight: weight.semibold }}>
                  {t('common.delete')}
                </Text>
              </View>
            </Press>
          </View>
        </View>
      ) : null}
    </View>
  );
}
