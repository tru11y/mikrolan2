export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useCallback, useMemo, useRef, useState } from 'react';
import { RefreshControl, ScrollView, View, Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type AnalyticsPeriod } from '@/src/lib/api';
import { exportMetricsCsv } from '@/src/lib/metricsCsv';
import { exportMetricsPdf } from '@/src/lib/metricsPdf';
import {
  Card,
  Empty,
  ErrorState,
  FadeIn,
  Press,
  Row,
  Skeleton,
  space,
  type as typeScale,
  useToast,
  weight,
} from '@/src/components/ui';
import { describeError } from '@/src/lib/errors';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';
import { useBackToDashboard } from '@/src/hooks/use-back-to-dashboard';
import { RapportSectionHeader } from '@/src/components/rapport/RapportSectionHeader';
import { RapportHourlyHeatmap } from '@/src/components/rapport/RapportHourlyHeatmap';
import { RapportDateRangeModal } from '@/src/components/rapport/RapportDateRangeModal';
import { RapportPeriodBar, RapportRouterBars } from '@/src/components/rapport/RapportV3';
import { RapportPlanTable, RapportRevenueCard, type ChartPoint } from '@/src/components/rapport/RapportBi';
import { RapportPlanPieChart } from '@/src/components/rapport/RapportPlanPieChart';
import { RapportBatches } from '@/src/components/rapport/RapportBatches';
import { RapportExportBar } from '@/src/components/rapport/RapportExportBar';
import { fmtDay, fmtXof } from '@/src/components/rapport/shared';
import {
  fmtRange,
  meaningfulGrowth,
  periodRange,
  rangeDays,
  startOfDay,
  toApiBounds,
  type DayRange,
  type PeriodKey,
} from '@/src/lib/rapportPeriod';

export default function RapportScreen() {
  useBackToDashboard();
  const toast = useToast();
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const { routerId } = useLocalSearchParams<{ routerId?: string }>();
  const navHeight = useBottomNavHeight();
  const qc = useQueryClient();
  const router = useRouter();

  const [periodKey, setPeriodKey] = useState<PeriodKey>('today');
  const [customRange, setCustomRange] = useState<DayRange | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const exportLock = useRef(false);
  const [refreshing, setRefreshing] = useState(false);

  const effectivePeriod: AnalyticsPeriod = periodKey;
  const bounds = useMemo(
    () => (periodKey === 'custom' && customRange ? toApiBounds(customRange) : null),
    [periodKey, customRange],
  );
  const customFrom = bounds?.from;
  const customTo = bounds?.to;

  const periodItems: { key: PeriodKey; label: string; flex: number }[] = [
    { key: 'today', label: t('rapport.today'), flex: 1.5 },
    { key: 'yesterday', label: t('rapport.yesterday'), flex: 1 },
    { key: 'last7days', label: t('rapport.last7Short'), flex: 0.8 },
    { key: 'last30days', label: t('rapport.last30Short'), flex: 0.8 },
    { key: 'custom', label: t('rapport.dates'), flex: 1.1 },
  ];
  const onSelectPeriod = (key: PeriodKey) => {
    // « Dates » sans plage choisie ouvre le calendrier ; la période ne change qu'à la validation.
    if (key === 'custom') setPickerOpen(true);
    else setPeriodKey(key);
  };

  // Recalculée à chaque rendu : après minuit, le libellé suit les données rafraîchies.
  const shownRange = periodRange(periodKey, customRange, startOfDay(new Date()));
  const singleDay = rangeDays(shownRange) === 1;

  const overview = useQuery({
    queryKey: ['analytics', 'overview', effectivePeriod, customFrom, customTo, routerId],
    queryFn: () =>
      api.analytics.overview({
        period: effectivePeriod,
        from: customFrom,
        to: customTo,
        routerId,
      }),
    placeholderData: keepPreviousData,
  });
  const analyticsRouters = useQuery({
    queryKey: ['analytics', 'routers', effectivePeriod, customFrom, customTo],
    queryFn: () =>
      api.analytics.routers({
        period: effectivePeriod,
        from: customFrom,
        to: customTo,
      }),
    placeholderData: keepPreviousData,
  });
  const traffic = useQuery({
    queryKey: ['analytics', 'traffic', effectivePeriod, customFrom, customTo, routerId],
    queryFn: () =>
      api.analytics.traffic({
        period: effectivePeriod,
        from: customFrom,
        to: customTo,
        routerId,
      }),
    placeholderData: keepPreviousData,
  });
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await qc.invalidateQueries({ queryKey: ['analytics'] });
    setRefreshing(false);
  }, [qc]);

  // Changement de dates : les chiffres encore affichés sont ceux de la période précédente.
  const loading = overview.isLoading || overview.isPlaceholderData;
  const days = rangeDays(shownRange);

  // Une seule mesure d'un bout à l'autre : des francs, par heure sur un jour, par jour sinon.
  const points: ChartPoint[] = useMemo(() => {
    if (singleDay) {
      const byHour = new Map((overview.data?.peakHours ?? []).map((h) => [h.hour, h]));
      return Array.from({ length: 24 }, (_, h) => ({
        label: `${h} h`,
        revenueXof: byHour.get(h)?.revenueXof ?? 0,
        sales: byHour.get(h)?.sales ?? 0,
      }));
    }
    return (overview.data?.timeSeries ?? []).map((d) => ({
      label: fmtDay(d.date),
      revenueXof: d.revenueXof,
      sales: d.salesCount,
    }));
  }, [singleDay, overview.data?.peakHours, overview.data?.timeSeries]);

  const salesCount = overview.data?.salesCount ?? 0;
  const summary = salesCount
    ? `${t('rapport.ticketsCount', { count: salesCount })} · ${t('rapport.avgBasketInline', { amount: fmtXof(overview.data?.averageSaleXof ?? 0, i18n.language) })}`
    : t('rapport.ticketsCount', { count: 0 });
  const toDate = overview.data?.comparison === 'to_date';
  const comparisonText = singleDay
    ? t(toDate ? 'rapport.vsYesterdaySameTime' : 'rapport.vsDayBefore')
    : t(toDate ? 'rapport.vsPreviousDaysToDate' : 'rapport.vsPreviousDays', { count: days });

  const planRows = (overview.data?.topPlans ?? []).map((p) => ({
    id: p.planId,
    name: p.name,
    tickets: p.salesCount,
    revenueXof: p.revenueXof,
    percent: p.revenueContributionPercent,
  }));
  const routerRows = (analyticsRouters.data ?? [])
    .filter((r) => r.revenueXof > 0)
    .slice(0, 5)
    .map((r) => ({
      id: r.routerId,
      name: r.routerName,
      revenueXof: r.revenueXof,
      percent: r.contributionPercent,
      growthPercent: meaningfulGrowth(r.growthPercent),
    }));

  // Résumé, forfaits et sessions sont lus au même instant : un export n'est jamais partiel ni incohérent.
  const runExport = async (write: typeof exportMetricsCsv) => {
    if (exportLock.current) return;
    exportLock.current = true;
    setExporting(true);
    try {
      const filters = { period: effectivePeriod, from: customFrom, to: customTo, routerId };
      const label = fmtRange(periodRange(periodKey, customRange, startOfDay(new Date())));
      const [fresh, plans, sessions] = await Promise.all([
        api.analytics.overview(filters),
        api.analytics.plans(filters),
        api.analytics.sessionStats(filters),
      ]);
      const growth = meaningfulGrowth(fresh.revenueGrowthPercent);
      await write({ overview: { ...fresh, revenueGrowthPercent: growth }, plans }, label, sessions);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      exportLock.current = false;
      setExporting(false);
    }
  };

  const openRouter = (id: string) => {
    const range = bounds ? `&from=${encodeURIComponent(bounds.from)}&to=${encodeURIComponent(bounds.to)}` : '';
    router.push(`/analytics-router/${id}?period=${effectivePeriod}${range}`);
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('bottomNav.sales')} back={Boolean(routerId)} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: navHeight }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.text} />}
      >
        <FadeIn>
              <View style={{ gap: space.sm }}>
                <RapportPeriodBar items={periodItems} selected={periodKey} onSelect={onSelectPeriod} />
                <Row>
                  <Text style={{ color: theme.textMuted, fontSize: typeScale.caption, fontWeight: weight.semibold }}>
                    {fmtRange(shownRange)}
                  </Text>
                  {periodKey === 'custom' ? (
                    <Press
                      accessibilityLabel={t('rapport.changeDates')}
                      onPress={() => setPickerOpen(true)}
                      style={{ minHeight: 44, justifyContent: 'center' }}
                    >
                      <View style={{ minHeight: 44, justifyContent: 'center' }}>
                        <Text style={{ color: theme.primary, fontSize: typeScale.body, fontWeight: weight.bold }}>
                          {t('rapport.changeDates')}
                        </Text>
                      </View>
                    </Press>
                  ) : null}
                </Row>
              </View>
            </FadeIn>

        {overview.error ? (
          <ErrorState message={t('rapport.loadError')} onRetry={onRefresh} />
        ) : (
          <>
            <FadeIn delay={50}>
              <RapportRevenueCard
                title={t('rapport.revenue')}
                revenueXof={overview.data?.revenueXof ?? 0}
                summary={summary}
                growthPercent={meaningfulGrowth(overview.data?.revenueGrowthPercent)}
                comparisonText={comparisonText}
                loading={loading}
                chartTitle={t(singleDay ? 'rapport.revenuePerHour' : 'rapport.revenuePerDay')}
                points={points}
                hourly={singleDay}
                peakPrefix={t(singleDay ? 'rapport.peakHour' : 'rapport.peakDay')}
                describePoint={(p) =>
                  `${p.label} · ${fmtXof(p.revenueXof, i18n.language)} · ${t('rapport.ticketsCount', { count: p.sales })}`
                }
                emptyText={t('rapport.noChartData')}
              />
            </FadeIn>

            <FadeIn delay={100}>
              <Card style={{ gap: space.md }}>
                <RapportSectionHeader icon="pricetags-outline" label={t('rapport.plansSold')} color={theme.warning} />
                {loading ? (
                  <Skeleton height={100} />
                ) : planRows.length ? (
                  <>
                    <RapportPlanPieChart
                      plans={planRows.map((p) => ({ planId: p.id, name: p.name, salesCount: p.tickets }))}
                      othersLabel={t('rapport.otherPlans')}
                      totalLabel={(n) => t('rapport.ticketsSoldShort', { count: n })}
                      a11ySummary={(top, percent) => t('rapport.planPieA11y', { plan: top, percent })}
                    />
                    <RapportPlanTable
                      rows={planRows}
                      days={days}
                      labels={{
                        plan: t('rapport.planCol'),
                        tickets: t('rapport.tickets'),
                        revenue: t('rapport.revenueCol'),
                        perDay: (n) => t('rapport.perDay', { n }),
                      }}
                    />
                  </>
                ) : (
                  <Empty icon="pricetags-outline" text={t('rapport.noPlanSales')} />
                )}
              </Card>
            </FadeIn>

            <FadeIn delay={120}>
              <RapportBatches routerId={routerId} />
            </FadeIn>

            {/* Un seul routeur qui vend répéterait le total : la répartition n'apparaît qu'à partir de deux. */}
            {!analyticsRouters.isPlaceholderData && routerRows.length > 1 ? (
              <FadeIn delay={150}>
                <Card style={{ gap: space.md }}>
                  <RapportSectionHeader
                    icon="hardware-chip-outline"
                    label={t('rapport.routersSection')}
                    color={theme.primary}
                  />
                  <RapportRouterBars
                    rows={routerRows}
                    onPress={openRouter}
                  />
                </Card>
              </FadeIn>
            ) : null}

            {/* Jour × heure n'a de sens que sur plusieurs jours ; sur un seul, le graphique du haut le dit déjà. */}
            {days >= 7 && !traffic.isPlaceholderData && traffic.data?.salesHeatmap?.length ? (
              <FadeIn delay={200}>
                <Card style={{ gap: space.md }}>
                  <RapportSectionHeader icon="flame-outline" label={t('rapport.hourlyHeatmap')} color={theme.warning} />
                  <RapportHourlyHeatmap cells={traffic.data.salesHeatmap} />
                </Card>
              </FadeIn>
            ) : null}

            <FadeIn delay={250}>
              <RapportExportBar
                csvLabel={t('rapport.exportCsv')}
                pdfLabel={t('rapport.exportPdf')}
                disabled={exporting || loading || !overview.data}
                onCsv={() => void runExport(exportMetricsCsv)}
                onPdf={() => void runExport(exportMetricsPdf)}
              />
            </FadeIn>
          </>
        )}
      </ScrollView>
      <RapportDateRangeModal
        key={pickerOpen ? 'open' : 'closed'}
        visible={pickerOpen}
        initial={customRange}
        onClose={() => setPickerOpen(false)}
        onApply={(range) => {
          setCustomRange(range);
          setPeriodKey('custom');
          setPickerOpen(false);
        }}
      />
      <BottomNav active="rapport" />
    </View>
  );
}
