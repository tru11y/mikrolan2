export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, extractErrorMessage, type VendorHandoutLine } from '@/src/lib/api';
import { fmtXof } from '@/src/lib/analyticsFormat';
import { gapHintKey, gapTone, periodDays } from '@/src/lib/vendorCash';
import {
  Button,
  Card,
  ErrorState,
  Row,
  SectionTitle,
  Skeleton,
  space,
  type,
  useToast,
  weight,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { AppHeader } from '@/src/components/AppHeader';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { GapExplainer } from '@/src/components/cash/GapExplainer';
import { CASH_SUMMARY_KEY } from '@/src/components/cash/CashTab';

function shortDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

/**
 * Caisse d'un vendeur : période ouverte, tickets confiés, historique des
 * remises. L'écart cumulé est mis en avant, celui d'une remise isolée reste
 * secondaire — voir docs/CAISSE_RAPPROCHEMENT.md §3.3.
 */
export default function CaisseVendeurScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const toast = useToast();
  const router = useRouter();
  const qc = useQueryClient();
  const navHeight = useBottomNavHeight();
  const { vendorId } = useLocalSearchParams<{ vendorId: string }>();

  const detail = useQuery({
    queryKey: ['vendor-cash', 'vendor', vendorId],
    queryFn: () => api.vendorCash.vendor(vendorId),
    enabled: Boolean(vendorId),
  });

  const returnUnsold = useMutation({
    mutationFn: (handoutId: string) => api.vendorCash.returnUnsold(handoutId),
    networkMode: 'always',
    retry: false,
    onSuccess: async (res) => {
      toast.show(t('cash.returnUnsoldDone', { count: res.released }));
      await qc.invalidateQueries({ queryKey: ['vendor-cash'] });
      await qc.invalidateQueries({ queryKey: CASH_SUMMARY_KEY });
    },
    onError: (err) => toast.show(extractErrorMessage(err)),
  });

  if (detail.isLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <AppHeader title={t('cash.vendorTitle')} back />
        <View style={{ padding: space.lg }}>
          <Skeleton />
        </View>
      </View>
    );
  }

  if (detail.isError || !detail.data) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <AppHeader title={t('cash.vendorTitle')} back />
        <View style={{ padding: space.lg }}>
          <ErrorState
            message={t('cash.errLoad')}
            onRetry={() => detail.refetch()}
            retrying={detail.isRefetching}
          />
        </View>
      </View>
    );
  }

  const d = detail.data;
  const name = d.name ?? d.email;
  const days = periodDays(d.period.start, new Date());
  const gapColor = gapTone(d.gapCumulativeXof) === 'warning' ? theme.warning : theme.textMuted;
  const hintKey = gapHintKey(d.gapCumulativeXof);

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={name} back />
      <ScrollView
        contentContainerStyle={{
          padding: space.lg,
          gap: space.md,
          paddingBottom: navHeight + space.lg,
        }}
      >
        <Card>
          <SectionTitle>{t('cash.currentPeriod')}</SectionTitle>
          <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
            {t('cash.periodSince', { date: shortDate(d.period.start), days })}
          </Text>
          <Row>
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
              {t('cash.expected')}
            </Text>
            <Text style={{ color: theme.text, fontSize: type.body, fontWeight: weight.bold }}>
              {fmtXof(d.expectedXof)}
            </Text>
          </Row>
          <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
            {t('cash.consumedCount', { count: d.ticketCount, active: d.activeCount })}
          </Text>
          <Row>
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
              {t('cash.toReconcile')}
            </Text>
            <Text style={{ color: theme.text, fontSize: type.caption, fontWeight: weight.semibold }}>
              {fmtXof(d.expectedXof)}
            </Text>
          </Row>
          {d.estimatedCount > 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
              {t('cash.estimatedPrices', { count: d.estimatedCount })}
            </Text>
          ) : null}
          {d.unknownCount > 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
              {t('cash.unknownPrices', { count: d.unknownCount })}
            </Text>
          ) : null}
          <View style={{ marginTop: space.sm }}>
            <Button
              title={t('cash.submit')}
              onPress={() =>
                router.push({ pathname: '/remise-caisse', params: { vendorId: d.vendorId } })
              }
            />
          </View>
        </Card>

        <Card>
          <SectionTitle>{t('cash.ticketsHandedOut')}</SectionTitle>
          {d.handouts.length === 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
              {t('cash.noTicketsHandedOut')}
            </Text>
          ) : (
            d.handouts.map((h: VendorHandoutLine) => (
              <View key={h.id} style={{ gap: 2, marginBottom: space.sm }}>
                <Text style={{ color: theme.text, fontSize: type.caption }}>
                  {t('cash.handoutLine', { batch: h.batchSeq, plan: h.planName })}
                  {h.seqFrom !== null && h.seqTo !== null
                    ? ` · ${t('cash.distributionRange', { from: h.seqFrom, to: h.seqTo })}`
                    : ''}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
                  {t('cash.handoutSold', { sold: h.soldCount, left: h.remainingCount })}
                </Text>
                {h.remainingCount > 0 ? (
                  <Button
                    title={t('cash.returnUnsold')}
                    variant="ghost"
                    loading={returnUnsold.isPending}
                    onPress={() => returnUnsold.mutate(h.id)}
                  />
                ) : null}
              </View>
            ))
          )}
          <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
            {t('cash.stockRemaining', { count: d.stockRemaining })}
          </Text>
        </Card>

        <Card>
          <SectionTitle>{t('cash.history')}</SectionTitle>
          {d.remittances.length === 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
              {t('cash.noRemittance')}
            </Text>
          ) : (
            d.remittances.map((r) => (
              <View key={r.id} style={{ gap: 2, marginBottom: space.sm }}>
                <Row>
                  <Text style={{ color: theme.text, fontSize: type.caption }}>
                    {shortDate(r.periodEnd)}
                  </Text>
                  <Text style={{ color: theme.text, fontSize: type.caption }}>
                    {t('cash.historyLine', { amount: fmtXof(r.amountXof) })}
                  </Text>
                </Row>
                <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
                  {t('cash.historyExpected', { amount: fmtXof(r.expectedXof) })} ·{' '}
                  {t('cash.historyGap', { amount: fmtXof(r.gapXof) })}
                </Text>
                {r.adjustmentNote ? (
                  <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
                    « {r.adjustmentNote} »
                  </Text>
                ) : null}
                {r.status === 'CANCELLED' ? (
                  <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
                    {t('cash.cancelledBadge')}
                  </Text>
                ) : null}
              </View>
            ))
          )}
          <View style={{ height: 1, backgroundColor: theme.border, marginVertical: space.xs }} />
          <Row>
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
              {t('cash.gapCumulative')}
            </Text>
            <Text style={{ color: gapColor, fontSize: type.body, fontWeight: weight.bold }}>
              {d.gapCumulativeXof === 0 ? t('cash.gapNone') : fmtXof(d.gapCumulativeXof)}
            </Text>
          </Row>
        </Card>

        <GapExplainer extraKey={hintKey} />
      </ScrollView>
      <BottomNav />
    </View>
  );
}
