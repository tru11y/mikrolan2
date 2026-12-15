import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/src/lib/api';
import { Banner, Button, Card, Row, SectionTitle, space, type, weight } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

/**
 * Répartition d'un lot entre vendeurs, non confiés compris : sans cette
 * dernière ligne le stock ne tombe jamais juste.
 * docs/CAISSE_RAPPROCHEMENT.md §2.3.5.
 */
export function BatchDistribution({
  batchId,
  routerId,
}: {
  batchId: string;
  routerId?: string;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  const router = useRouter();

  const query = useQuery({
    queryKey: ['vendor-cash', 'distribution', batchId],
    queryFn: () => api.vendorCash.distribution(batchId),
    enabled: Boolean(batchId),
  });

  // Silencieux en cas d'échec : ce bloc est un complément de l'écran du lot,
  // il ne doit jamais empêcher de consulter ou d'imprimer les tickets.
  if (!query.data) return null;
  const d = query.data;
  const active = d.handouts.filter((h) => h.returnedAt === null);

  return (
    <Card>
      <SectionTitle>{t('cash.distribution')}</SectionTitle>
      <Text style={{ color: theme.text, fontSize: type.caption }}>
        {t('cash.distributionTotal', { count: d.totalTickets })}
      </Text>

      {active.map((h) => (
        <Row key={h.id}>
          <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontSize: type.caption }}>
            {t('cash.distributionLine', {
              name: h.vendorName ?? h.vendorEmail,
              count: h.quantity,
            })}
          </Text>
          {h.seqFrom !== null && h.seqTo !== null ? (
            <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
              {t('cash.distributionRange', { from: h.seqFrom, to: h.seqTo })}
            </Text>
          ) : null}
        </Row>
      ))}

      <Text style={{ color: theme.textMuted, fontSize: type.caption, fontWeight: weight.semibold }}>
        {t('cash.distributionUnassigned', { count: d.unassignedCount })}
      </Text>

      {/* Un lot imprimé avant la mise à jour n'a pas d'ordre connu : on
          l'explique au lieu de laisser l'exploitant deviner pourquoi le
          découpage lui est refusé. */}
      {!d.splittable && d.unassignedCount > 0 ? (
        <Banner tone="warning">{t('cash.legacyBatchNotice')}</Banner>
      ) : null}

      {d.unassignedCount > 0 ? (
        <View style={{ marginTop: space.sm }}>
          <Button
            title={d.splittable ? t('cash.handOut') : t('cash.handOutWholeBatch')}
            variant="ghost"
            onPress={() =>
              router.push({
                pathname: '/confier-tickets',
                params: { batchId, ...(routerId ? { routerId } : {}) },
              })
            }
          />
        </View>
      ) : null}
    </Card>
  );
}
