import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { api, type VendorCashSummaryItem } from '@/src/lib/api';
import { fmtXof } from '@/src/lib/analyticsFormat';
import { gapTone } from '@/src/lib/vendorCash';
import {
  Card,
  ErrorState,
  icon,
  Press,
  radius,
  Row,
  Skeleton,
  space,
  type,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { GapExplainer } from './GapExplainer';

export const CASH_SUMMARY_KEY = ['vendor-cash', 'summary'];

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

function VendorRow({ item }: { item: VendorCashSummaryItem }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const name = item.name ?? item.email;

  if (item.since === null) {
    return (
      <Card>
        <Text style={{ color: theme.text, fontSize: type.body, fontWeight: weight.bold }}>
          {name}
        </Text>
        <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
          {t('cash.noTicketsHandedOut')}
        </Text>
      </Card>
    );
  }

  // Ambre pour un écart positif, neutre sinon. Jamais de rouge, jamais
  // d'icône d'alerte : un écart est un montant à expliquer, pas une faute.
  const tone = gapTone(item.gapCumulativeXof);
  const gapColor = tone === 'warning' ? theme.warning : theme.textMuted;

  return (
    <Press
      accessibilityRole="button"
      accessibilityLabel={`${t('cash.vendorTitle')} ${name}`}
      onPress={() =>
        router.push({ pathname: '/caisse-vendeur', params: { vendorId: item.vendorId } })
      }
    >
      <Card>
        <Row>
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              color: theme.text,
              fontSize: type.body,
              fontWeight: weight.bold,
            }}
          >
            {name}
          </Text>
          {item.archived ? (
            <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
              {t('cash.archivedVendor')}
            </Text>
          ) : null}
          <Ionicons name="chevron-forward" size={icon.sm} color={theme.textMuted} />
        </Row>
        <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
          {t('cash.expectedSince', { date: shortDate(item.since) })}
        </Text>
        <Row>
          <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
            {t('cash.expected')}
          </Text>
          <Text style={{ color: theme.text, fontSize: type.caption, fontWeight: weight.semibold }}>
            {fmtXof(item.expectedXof)}
          </Text>
        </Row>
        <Row>
          <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
            {t('cash.handedOverAmount')}
          </Text>
          <Text style={{ color: theme.text, fontSize: type.caption }}>
            {fmtXof(item.handedOverXof)}
          </Text>
        </Row>
        <View style={{ height: 1, backgroundColor: theme.border, marginVertical: space.xs }} />
        <Row>
          <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
            {t('cash.gapCumulative')}
          </Text>
          <Row style={{ justifyContent: 'flex-end', gap: space.sm }}>
            <Text style={{ color: gapColor, fontSize: type.body, fontWeight: weight.bold }}>
              {item.gapCumulativeXof === 0
                ? t('cash.gapNone')
                : fmtXof(item.gapCumulativeXof)}
            </Text>
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: radius.pill,
                backgroundColor: withAlpha(gapColor, 0.8),
              }}
            />
          </Row>
        </Row>
        <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
          {t('cash.stockRemaining', { count: item.stockRemaining })}
        </Text>
        {item.lastRemittanceAt ? (
          <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
            {t('cash.lastRemittance', { date: shortDate(item.lastRemittanceAt) })}
          </Text>
        ) : null}
      </Card>
    </Press>
  );
}

/** Onglet « Caisse » de l'écran Vendeurs. Tri par nom, jamais par écart. */
export function CashTab() {
  const theme = useTheme();
  const { t } = useTranslation();
  const summary = useQuery({
    queryKey: CASH_SUMMARY_KEY,
    queryFn: () => api.vendorCash.summary(),
  });

  if (summary.isLoading) return <Skeleton />;
  if (summary.isError) {
    return (
      <ErrorState
        message={t('cash.errLoad')}
        onRetry={() => summary.refetch()}
        retrying={summary.isRefetching}
      />
    );
  }

  const data = summary.data;
  if (!data || data.vendors.length === 0) {
    return (
      <Text style={{ color: theme.textMuted, fontSize: type.body }}>{t('cash.emptyTeam')}</Text>
    );
  }

  return (
    <View style={{ gap: space.md }}>
      {data.vendors.map((v) => (
        <VendorRow key={v.vendorId} item={v} />
      ))}

      {/* Sans cette carte, le total ne tombe jamais juste : ces ventes
          existent mais n'ont pas de vendeur. */}
      <Card>
        <Text style={{ color: theme.text, fontSize: type.caption, fontWeight: weight.bold }}>
          {t('cash.unassignedTitle')}
        </Text>
        <Text style={{ color: theme.text, fontSize: type.caption }}>
          {t('cash.unassignedBody', {
            count: data.unassigned.ticketCount,
            amount: fmtXof(data.unassigned.valueXof),
          })}
        </Text>
        <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
          {t('cash.unassignedHint')}
        </Text>
      </Card>

      <GapExplainer />
    </View>
  );
}
