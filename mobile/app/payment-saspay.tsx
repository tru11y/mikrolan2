export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Platform,
  ScrollView,
  Text,
  View,
  type AppStateStatus,
} from 'react-native';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { canPurchaseInApp } from '@/src/lib/platformPolicy';
import { DISTRIBUTION } from '@/src/lib/appDistribution';
import { useTranslation } from 'react-i18next';
import { api, type BillingPeriod } from '@/src/lib/api';
import { describeError } from '@/src/lib/errors';
import { loadTiers, periodPrice } from '@/src/config/tiers';
import { reportSilent } from '@/src/lib/report';
import {
  billingPeriodKey,
  formatPaymentAmount,
  paymentOutcome,
  type PaymentIntentStatus,
} from '@/src/lib/paymentStatus';
import { AppHeader } from '@/src/components/AppHeader';
import { CopyLine } from '@/src/components/tickets/CopyLine';
import {
  Button,
  Card,
  IconChip,
  Row,
  space,
  type as typeScale,
  useToast,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

type Params = {
  tierKey?: string;
  tierName?: string;
  billingPeriod?: BillingPeriod;
};

// Poll parameters tuned for the SasPay webhook lifecycle:
// SasPay retries webhook delivery up to 5 times (immediate, +30s, +5m, +30m,
// +2h). The vast majority of successful payments show up within 30s. We poll
// aggressively for the first 2 minutes and then let the user confirm manually.
const POLL_INTERVAL_MS = 3_000;
const POLL_TIMEOUT_MS = 2 * 60_000;

export default function PaymentSaspayRoute() {
  return canPurchaseInApp(Platform.OS, DISTRIBUTION) ? <PaymentSaspayScreen /> : <Redirect href="/pro" />;
}

function PaymentSaspayScreen() {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const params = useLocalSearchParams<Params>();

  const tierKey = typeof params.tierKey === 'string' ? params.tierKey : null;
  const tierName = typeof params.tierName === 'string' ? params.tierName : null;
  const billingPeriod: BillingPeriod = params.billingPeriod === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';

  const [intentId, setIntentId] = useState<string | null>(null);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [amount, setAmount] = useState<number | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);
  const [status, setStatus] = useState<PaymentIntentStatus | null>(null);
  const [creating, setCreating] = useState(false);
  const [opening, setOpening] = useState(false);
  const [pollingSlow, setPollingSlow] = useState(false);

  // `amount` n'existe qu'une fois le checkout créé. Avant le paiement, le prix
  // affiché vient donc de la grille tarifaire, sinon la première carte titrerait
  // un « — » à la place de l'information décisive.
  const tiersQuery = useQuery({ queryKey: ['tiers'], queryFn: loadTiers });
  const previewAmount =
    tierKey === null
      ? null
      : (() => {
          const tier = (tiersQuery.data ?? []).find((x) => x.key === tierKey);
          return tier ? periodPrice(tier, billingPeriod === 'ANNUAL') : null;
        })();

  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stoppedRef = useRef(false);

  const stopPolling = useCallback(() => {
    stoppedRef.current = true;
    if (pollTimer.current) {
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
    if (slowTimer.current) {
      clearTimeout(slowTimer.current);
      slowTimer.current = null;
    }
  }, []);

  const checkOnce = useCallback(
    async (id: string) => {
      try {
        const intent = await api.saspay.getIntent(id);
        setStatus(intent.status);
        // La devise fait autorité côté serveur : on cesse de la supposer dès
        // qu'une intention a répondu.
        setCurrency(intent.currency);
        if (intent.status !== 'PENDING') {
          stopPolling();
        }
      } catch (err) {
        // On ne surface pas l'erreur en toast à chaque tick : seulement si
        // l'utilisateur a demandé une vérification manuelle (voir onCheckNow).
        reportSilent('saspay.intent.poll', err);
      }
    },
    [stopPolling],
  );

  const startPolling = useCallback(
    (id: string) => {
      stoppedRef.current = false;
      setPollingSlow(false);
      if (pollTimer.current) clearInterval(pollTimer.current);
      pollTimer.current = setInterval(() => {
        if (stoppedRef.current) return;
        void checkOnce(id);
      }, POLL_INTERVAL_MS);
      if (slowTimer.current) clearTimeout(slowTimer.current);
      slowTimer.current = setTimeout(() => {
        setPollingSlow(true);
        // On arrête le polling automatique après le timeout — l'utilisateur
        // peut toujours vérifier manuellement.
        if (pollTimer.current) {
          clearInterval(pollTimer.current);
          pollTimer.current = null;
        }
      }, POLL_TIMEOUT_MS);
    },
    [checkOnce],
  );

  useEffect(() => () => stopPolling(), [stopPolling]);

  // Reprise après retour d'application : si l'app revient au premier plan
  // et qu'un paiement est en attente, on relance la vérification immédiate.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'active' && intentId && status === 'PENDING') {
        void checkOnce(intentId);
        startPolling(intentId);
      }
    });
    return () => sub.remove();
  }, [intentId, status, checkOnce, startPolling]);

  const openCheckout = useCallback(
    async (url: string) => {
      setOpening(true);
      try {
        const ok = await Linking.canOpenURL(url);
        if (!ok) throw new Error('cannot open url');
        await Linking.openURL(url);
      } catch (err) {
        toast.show(t('saspay.openError'), 'danger');
        reportSilent('saspay.openUrl', err);
      } finally {
        setOpening(false);
      }
    },
    [toast, t],
  );

  const onPay = useCallback(async () => {
    if (!tierKey) {
      toast.show(t('saspay.createError'), 'danger');
      return;
    }
    setCreating(true);
    try {
      const res = await api.saspay.createCheckout({ tierKey, billingPeriod });
      setIntentId(res.intentId);
      setCheckoutUrl(res.checkoutUrl);
      setAmount(res.amount);
      setStatus('PENDING');
      startPolling(res.intentId);
      await openCheckout(res.checkoutUrl);
    } catch (err) {
      toast.show(describeError(err).message, 'danger');
    } finally {
      setCreating(false);
    }
  }, [tierKey, billingPeriod, toast, t, startPolling, openCheckout]);

  const onCheckNow = useCallback(async () => {
    if (!intentId) return;
    try {
      const intent = await api.saspay.getIntent(intentId);
      setStatus(intent.status);
      setCurrency(intent.currency);
      if (intent.status === 'PENDING') {
        toast.show(t('saspay.waiting'), 'info');
      } else {
        stopPolling();
      }
    } catch (err) {
      toast.show(describeError(err).message, 'danger');
    }
  }, [intentId, toast, t, stopPolling]);

  const onRetry = useCallback(() => {
    stopPolling();
    setIntentId(null);
    setCheckoutUrl(null);
    setStatus(null);
    setPollingSlow(false);
  }, [stopPolling]);

  const formattedAmount = formatPaymentAmount(amount ?? previewAmount, currency, i18n.language);
  const periodLabel = t(billingPeriodKey(billingPeriod));
  const outcome = status === null ? null : paymentOutcome(status);
  const outcomeColor = outcome?.tone === 'success' ? theme.success : theme.danger;

  /** Rappel du forfait et du montant : ce qui a été engagé, sans dire s'il reste dû. */
  const recap = (
    <Card>
      {tierName ? (
        <Row>
          <Text style={{ color: theme.textMuted, fontSize: typeScale.body }}>{t('saspay.plan')}</Text>
          <Text style={{ color: theme.text, fontSize: typeScale.body, fontWeight: weight.semibold }}>
            {tierName} · {periodLabel}
          </Text>
        </Row>
      ) : (
        <Row>
          <Text style={{ color: theme.textMuted, fontSize: typeScale.body }}>{t('saspay.billingPeriod')}</Text>
          <Text style={{ color: theme.text, fontSize: typeScale.body, fontWeight: weight.semibold }}>
            {periodLabel}
          </Text>
        </Row>
      )}
      <Row>
        <Text style={{ color: theme.textMuted, fontSize: typeScale.body }}>{t('saspay.amountLabel')}</Text>
        <Text style={{ color: theme.text, fontSize: typeScale.h2, fontWeight: weight.heavy }}>
          {formattedAmount ?? '—'}
        </Text>
      </Row>
      {intentId ? (
        <CopyLine label={t('saspay.reference')} value={intentId} accessibilityLabel={t('saspay.referenceCopy')} />
      ) : null}
    </Card>
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('saspay.title')} />
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg }}>
        {/* Avant tout paiement, le montant à payer est l'information décisive :
            il tient seul la première carte. Une fois le paiement lancé, c'est
            l'état du paiement qui passe devant et le montant devient un rappel. */}
        {status === null ? (
          <>
            <Card>
              <Text style={{ color: theme.textMuted, fontSize: typeScale.body }}>{t('saspay.summary')}</Text>
              <Text style={{ color: theme.text, fontSize: typeScale.h1, fontWeight: weight.heavy }}>
                {formattedAmount ?? '—'}
              </Text>
              {tierName ? (
                <Text style={{ color: theme.textMuted, fontSize: typeScale.body }}>
                  {tierName} · {periodLabel}
                </Text>
              ) : (
                <Text style={{ color: theme.textMuted, fontSize: typeScale.body }}>{periodLabel}</Text>
              )}
            </Card>
            <Text style={{ color: theme.textMuted, fontSize: typeScale.body }}>{t('saspay.disclaimer')}</Text>
            <Button
              title={creating ? t('saspay.ctaOpening') : t('saspay.cta')}
              onPress={onPay}
              disabled={creating || !tierKey}
              loading={creating}
            />
          </>
        ) : null}

        {status === 'PENDING' ? (
          <>
            <Card style={{ alignItems: 'center' }}>
              <ActivityIndicator color={theme.primary} />
              <Text
                style={{
                  color: theme.text,
                  fontSize: typeScale.title,
                  fontWeight: weight.bold,
                  textAlign: 'center',
                }}
              >
                {t('saspay.waiting')}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: typeScale.body, textAlign: 'center' }}>
                {t('saspay.waitingHint')}
              </Text>
              {pollingSlow ? (
                <Text style={{ color: theme.warning, fontSize: typeScale.body, textAlign: 'center' }}>
                  {t('saspay.pollingSlow')}
                </Text>
              ) : null}
              <View style={{ alignSelf: 'stretch', gap: space.sm, paddingTop: space.xs }}>
                <Button title={t('saspay.checkNow')} variant="ghost" onPress={onCheckNow} />
                {checkoutUrl ? (
                  <Button
                    title={opening ? t('saspay.ctaOpening') : t('saspay.openAgain')}
                    variant="ghost"
                    onPress={() => openCheckout(checkoutUrl)}
                    disabled={opening}
                  />
                ) : null}
              </View>
            </Card>
            {recap}
          </>
        ) : null}

        {outcome ? (
          <>
            <Card
              style={{
                alignItems: 'center',
                backgroundColor: withAlpha(outcomeColor, 0.12),
                borderWidth: 1,
                borderColor: withAlpha(outcomeColor, 0.3),
              }}
            >
              <IconChip name={outcome.icon} color={outcomeColor} size="xl" />
              <Text
                style={{
                  color: theme.text,
                  fontSize: typeScale.h2,
                  fontWeight: weight.heavy,
                  textAlign: 'center',
                }}
              >
                {t(outcome.titleKey)}
              </Text>
              <Text style={{ color: outcomeColor, fontSize: typeScale.body, textAlign: 'center' }}>
                {t(outcome.detailKey)}
              </Text>
              <View style={{ alignSelf: 'stretch', paddingTop: space.xs }}>
                {outcome.tone === 'success' ? (
                  <Button title={t('saspay.continue')} onPress={() => router.replace('/')} />
                ) : (
                  <Button title={t('saspay.retry')} onPress={onRetry} />
                )}
              </View>
            </Card>
            {recap}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}
