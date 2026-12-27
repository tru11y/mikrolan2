export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, extractErrorMessage } from '@/src/lib/api';
import { fmtXof } from '@/src/lib/analyticsFormat';
import {
  adjustmentNoteError,
  parseAdjustment,
  parseAmount,
  periodDays,
} from '@/src/lib/vendorCash';
import {
  Button,
  Card,
  ErrorState,
  Field,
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
import { GapExplainer } from '@/src/components/cash/GapExplainer';
import { CASH_SUMMARY_KEY } from '@/src/components/cash/CashTab';

function shortDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

/** Saisie d'une remise de caisse. Clôt la période ouverte du vendeur. */
export default function RemiseCaisseScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const toast = useToast();
  const router = useRouter();
  const qc = useQueryClient();
  const { vendorId } = useLocalSearchParams<{ vendorId: string }>();

  const [amount, setAmount] = useState('');
  const [adjustment, setAdjustment] = useState('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);

  const detail = useQuery({
    queryKey: ['vendor-cash', 'vendor', vendorId],
    queryFn: () => api.vendorCash.vendor(vendorId),
    enabled: Boolean(vendorId),
  });

  const parsedAmount = parseAmount(amount);
  const parsedAdjustment = parseAdjustment(adjustment);
  const adjustmentValue = parsedAdjustment.ok ? parsedAdjustment.value : 0;
  const noteErrorKey = adjustmentNoteError(adjustmentValue, note);

  const amountError = touched && !parsedAmount.ok ? t(parsedAmount.errorKey) : null;
  const adjustmentError =
    touched && !parsedAdjustment.ok ? t(parsedAdjustment.errorKey) : null;
  const noteError = touched && noteErrorKey ? t(noteErrorKey) : null;

  const expectedXof = detail.data?.expectedXof ?? 0;
  const gapPreview = parsedAmount.ok
    ? expectedXof + adjustmentValue - parsedAmount.value
    : null;

  const record = useMutation({
    // Réseau forcé et aucun renvoi automatique : un POST rejoué créerait une
    // seconde remise, donc une seconde clôture de période.
    networkMode: 'always',
    retry: false,
    mutationFn: () => {
      if (!parsedAmount.ok) throw new Error(t('cash.errAmountInvalid'));
      return api.vendorCash.recordRemittance(vendorId, {
        amountXof: parsedAmount.value,
        ...(adjustmentValue !== 0
          ? { adjustmentXof: adjustmentValue, adjustmentNote: note.trim() }
          : {}),
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['vendor-cash'] });
      await qc.invalidateQueries({ queryKey: CASH_SUMMARY_KEY });
      router.back();
    },
    onError: (err) => toast.error(extractErrorMessage(err)),
  });

  const canSubmit = parsedAmount.ok && parsedAdjustment.ok && noteErrorKey === null;

  if (detail.isLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <AppHeader title={t('cash.remittanceTitle', { name: '' })} back />
        <View style={{ padding: space.lg }}>
          <Skeleton />
        </View>
      </View>
    );
  }

  if (detail.isError || !detail.data) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <AppHeader title={t('cash.remittanceTitle', { name: '' })} back />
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

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <AppHeader title={t('cash.remittanceTitle', { name: d.name ?? d.email })} back />
      <ScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.md }}
        keyboardShouldPersistTaps="handled"
      >
        <Card>
          <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
            {t('cash.periodSince', {
              date: shortDate(d.period.start),
              days: periodDays(d.period.start, new Date()),
            })}
          </Text>
          <Row>
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
              {t('cash.expected')}
            </Text>
            <Text style={{ color: theme.text, fontSize: type.body, fontWeight: weight.bold }}>
              {fmtXof(expectedXof)}
            </Text>
          </Row>
          {d.estimatedCount > 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
              {t('cash.estimatedPrices', { count: d.estimatedCount })}
            </Text>
          ) : null}
        </Card>

        <Card>
          <Field
            label={t('cash.amountLabel')}
            value={amount}
            onChangeText={setAmount}
            onBlur={() => setTouched(true)}
            keyboardType="number-pad"
            inputMode="numeric"
            placeholder={t('cash.amountPlaceholder')}
            error={amountError}
          />
          <Field
            label={t('cash.adjustmentLabel')}
            value={adjustment}
            onChangeText={setAdjustment}
            onBlur={() => setTouched(true)}
            keyboardType="numbers-and-punctuation"
            placeholder="0"
            hint={t('cash.adjustmentHelp')}
            error={adjustmentError}
          />
          {adjustmentValue !== 0 ? (
            <Field
              label={t('cash.adjustmentNoteLabel')}
              value={note}
              onChangeText={setNote}
              onBlur={() => setTouched(true)}
              placeholder={t('cash.adjustmentNotePlaceholder')}
              maxLength={500}
              error={noteError}
            />
          ) : null}

          <View style={{ height: 1, backgroundColor: theme.border, marginVertical: space.xs }} />
          <Row>
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
              {t('cash.observedGap')}
            </Text>
            <Text style={{ color: theme.text, fontSize: type.body, fontWeight: weight.bold }}>
              {gapPreview === null ? '—' : fmtXof(gapPreview)}
            </Text>
          </Row>
          <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
            {t('cash.closesPeriod')}
          </Text>
          <View style={{ marginTop: space.sm }}>
            <Button
              title={t('cash.submit')}
              loading={record.isPending}
              disabled={!canSubmit}
              onPress={() => {
                setTouched(true);
                if (canSubmit) record.mutate();
              }}
            />
          </View>
        </Card>

        <SectionTitle>{t('cash.gapExplainTitle')}</SectionTitle>
        <GapExplainer />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
