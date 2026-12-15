import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { api } from '@/src/lib/api';
import { nextBatchSort, sortBatches, toBatchRow, type BatchRow, type BatchSort } from '@/src/lib/batchList';
import type { LotState } from '@/src/lib/lotState';
import { Card, Empty, Press, Skeleton, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { RapportSectionHeader } from './RapportSectionHeader';

const SHOWN = 5;

/**
 * Lots de tickets dans Ventes : nommés par forfait (ce qu'on cherche), triables,
 * et ouverts dans Fichiers pour partager ou imprimer. Tous les routeurs, ou
 * seulement celui du filtre.
 */
export function RapportBatches({ routerId }: { routerId?: string }) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const [sort, setSort] = useState<BatchSort>('recent');

  const routers = useQuery({ queryKey: ['routers'], queryFn: api.routers.list });
  const ids = routerId ? [routerId] : (routers.data ?? []).map((r) => r.id);
  const batches = useQueries({
    queries: ids.map((id) => ({ queryKey: ['batches', id], queryFn: () => api.routers.listBatches(id) })),
  });

  const loading = (!routerId && routers.isLoading) || batches.some((q) => q.isLoading);
  const rows = useMemo(
    () => sortBatches(batches.flatMap((q) => q.data ?? []), sort).map(toBatchRow).filter((r) => !r.archived),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sort, batches.map((q) => q.dataUpdatedAt).join(',')],
  );
  // « Voir les autres lots » ouvre les lots du routeur filtré, sinon de celui qui en a le plus.
  const moreRouterId = (() => {
    if (routerId) return routerId;
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.routerId, (counts.get(r.routerId) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  })();
  const routerName = (id: string) => {
    const r = routers.data?.find((x) => x.id === id);
    return r ? r.alias || r.identity : '';
  };
  const date = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  const stateLabel: Record<LotState, { text: (r: BatchRow) => string; color: string }> = {
    completed: { text: (r) => (r.sellable != null ? t('rapport.lotSellable', { count: r.sellable }) : t('rapport.lotReady')), color: theme.success },
    partial: { text: (r) => (r.sellable != null ? t('rapport.lotSellable', { count: r.sellable }) : t('rapport.lotPartial', { available: r.available, requested: r.requested })), color: theme.warning },
    generating: { text: () => t('rapport.lotGenerating'), color: theme.primary },
    failed: { text: () => t('rapport.lotFailed'), color: theme.danger },
    empty: { text: () => t('rapport.lotEmpty'), color: theme.textMuted },
  };

  return (
    <Card style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <RapportSectionHeader icon="documents-outline" label={t('rapport.batchesSection')} color={theme.primary} />
        </View>
        <Press
          accessibilityLabel={t('rapport.batchSortA11y', { sort: t(`rapport.batchSort_${sort}`) })}
          onPress={() => setSort(nextBatchSort(sort))}
        >
          <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 8 }}>
            <Ionicons name="swap-vertical" size={16} color={theme.primary} />
            <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '600' }}>{t(`rapport.batchSort_${sort}`)}</Text>
          </View>
        </Press>
      </View>

      {loading ? (
        <View style={{ gap: 8 }}>
          <Skeleton height={52} />
          <Skeleton height={52} />
        </View>
      ) : !rows.length ? (
        <Empty icon="documents-outline" text={t('rapport.noBatch')} />
      ) : (
        <View>
          {rows.slice(0, SHOWN).map((r, i, shown) => {
            const st = stateLabel[r.state];
            return (
              <Press
                key={r.id}
                accessibilityLabel={`${t('rapport.batchTitle', { plan: r.planName, count: r.titleCount })}, ${st.text(r)}`}
                onPress={() => router.push({ pathname: '/fichiers', params: { routerId: r.routerId } })}
              >
                <View
                  style={{
                    minHeight: 60,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    paddingVertical: 8,
                    borderBottomWidth: i < shown.length - 1 ? 1 : 0,
                    borderBottomColor: theme.border,
                  }}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text numberOfLines={1} style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>
                      {t('rapport.batchTitle', { plan: r.planName, count: r.titleCount })}
                    </Text>
                    <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: 13 }}>
                      {[t('rapport.batchSeq', { seq: r.seq }), date(r.createdAt), routeId(routerId, r.routerId, routerName)]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>
                  <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: withAlpha(st.color, 0.14) }}>
                    <Text style={{ color: st.color, fontSize: 12, fontWeight: '600' }}>{st.text(r)}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                </View>
              </Press>
            );
          })}
          {rows.length > SHOWN ? (
            <Press accessibilityRole="link" onPress={() => router.push({ pathname: '/fichiers', params: { routerId: moreRouterId } })}>
              <View style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '600' }}>
                  {t('rapport.batchMore', { count: rows.length - SHOWN })}
                </Text>
              </View>
            </Press>
          ) : null}
        </View>
      )}
    </Card>
  );
}

/** Le nom du routeur n'apporte rien quand le rapport est déjà filtré sur lui. */
function routeId(filter: string | undefined, id: string, name: (id: string) => string): string {
  return filter ? '' : name(id);
}
