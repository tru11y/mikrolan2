export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { View, Text, FlatList } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Ionicons } from '@expo/vector-icons';
import { AppHeader } from '@/src/components/AppHeader';
import { useTheme, type ThemeColors } from '@/src/providers/theme-provider';
import { formatNumber } from '@/src/lib/format';
import { api, type InvoiceHistoryItem } from '@/src/lib/api';
import { billingPeriodLabel, paymentStatusLabel } from '@/src/lib/enumLabels';

function statusColor(theme: ThemeColors, status: string): string {
  switch (status) {
    case 'PAID':
      return theme.success;
    case 'PENDING':
      return theme.warning;
    case 'FAILED':
      return theme.danger;
    default:
      return theme.textMuted;
  }
}

function InvoiceRow({ item }: { item: InvoiceHistoryItem }) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const date = new Date(item.createdAt).toLocaleDateString(i18n.language, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const badgeColor = statusColor(theme, item.status);

  return (
    <View
      style={{
        backgroundColor: theme.surface,
        borderRadius: 12,
        padding: 16,
        marginBottom: 10,
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
      }}
    >
      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.text, fontWeight: '600', fontSize: 15 }}>
          {item.tier?.name ?? t('paymentHistory.invoiceFallback')}
        </Text>
        <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }}>
          {date} · {billingPeriodLabel(t, item.billingPeriod)}
        </Text>
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <Text style={{ color: theme.text, fontWeight: '700', fontSize: 15 }}>
          {formatNumber(item.amount, i18n.language)} {item.currency}
        </Text>
        <View
          style={{
            backgroundColor: badgeColor + '22',
            borderRadius: 6,
            paddingHorizontal: 8,
            paddingVertical: 2,
            marginTop: 4,
          }}
        >
          <Text
            style={{
              color: badgeColor,
              fontSize: 11,
              fontWeight: '600',
            }}
          >
            {paymentStatusLabel(t, item.status)}
          </Text>
        </View>
      </View>
    </View>
  );
}

export default function PaymentHistoryScreen() {
  const theme = useTheme();
  const { t } = useTranslation();

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['invoice-history'],
    queryFn: () => api.subscriptions.invoiceHistory(),
  });

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('paymentHistory.title')} back />

      <FlatList
        data={data ?? []}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <InvoiceRow item={item} />}
        contentContainerStyle={{ padding: 16, paddingTop: 0 }}
        refreshing={isLoading}
        onRefresh={refetch}
        initialNumToRender={15}
        maxToRenderPerBatch={15}
        windowSize={7}
        ListEmptyComponent={
          !isLoading ? (
            <View style={{ alignItems: 'center', paddingTop: 60 }}>
              <Ionicons
                name="receipt-outline"
                size={48}
                color={theme.textMuted}
              />
              <Text
                style={{
                  color: theme.textMuted,
                  fontSize: 15,
                  marginTop: 12,
                }}
              >
                {t('paymentHistory.empty')}
              </Text>
            </View>
          ) : null
        }
      />
    </View>
  );
}
