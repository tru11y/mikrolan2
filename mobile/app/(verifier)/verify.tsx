export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import {
  Button,
  Card,
  Field,
  Screen,
  Subtitle,
  Title,
  space,
  toneColor,
  type,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { api, type TicketVerificationResponse } from '@/src/lib/api';
import {
  httpErrorView,
  isValidLength,
  normalizeTicketCode,
  verdictView,
  type HttpErrorView,
  type VerdictView,
} from '@/src/lib/verifierMapping';
import { fmtPlanDuration } from '@/src/lib/ticketVerification';
import { reportSilent } from '@/src/lib/report';

type ScreenState =
  | { kind: 'idle' }
  | { kind: 'result'; result: TicketVerificationResponse; view: VerdictView }
  | { kind: 'error'; view: HttpErrorView };

export default function VerifyScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<ScreenState>({ kind: 'idle' });
  // Verrou synchrone : deux taps dans le même tick React ne doivent pas
  // franchir le check busy avant que setBusy(true) soit propagé.
  const inflight = useRef(false);

  const canSubmit = useMemo(() => !busy && isValidLength(code), [busy, code]);

  async function verify(): Promise<void> {
    if (!canSubmit) return;
    if (inflight.current) return;
    inflight.current = true;
    const normalized = normalizeTicketCode(code);
    setBusy(true);
    try {
      const result = await api.ticketVerification.verify(normalized);
      setState({ kind: 'result', result, view: verdictView(result) });
    } catch (err) {
      // JAMAIS le code complet dans les logs mobiles.
      reportSilent('verify-ticket.request-failed', err);
      const httpStatus = axios.isAxiosError(err) ? err.response?.status : undefined;
      setState({ kind: 'error', view: httpErrorView(httpStatus) });
    } finally {
      setBusy(false);
      inflight.current = false;
    }
  }

  function reset(): void {
    setCode('');
    setState({ kind: 'idle' });
  }

  const blocking = state.kind === 'error' && state.view.blocking;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Screen>
        <ScrollView
          contentContainerStyle={{ padding: space.lg, gap: space.md }}
          keyboardShouldPersistTaps="handled"
        >
          <Title>{t('verifier.verifyTitle')}</Title>
          <Subtitle>{t('verifier.verifySubtitle')}</Subtitle>

          {!blocking && (
            <Card>
              <Field
                label={t('verifier.codeLabel')}
                placeholder={t('verifier.codePlaceholder')}
                value={code}
                onChangeText={setCode}
                autoCapitalize="characters"
                autoCorrect={false}
                autoComplete="off"
                maxLength={64}
                editable={!busy}
                returnKeyType="go"
                onSubmitEditing={verify}
                testID="verify-ticket-code-input"
              />
              <View style={{ marginTop: space.md }}>
                <Button
                  title={busy ? t('verifier.verifying') : t('verifier.verify')}
                  onPress={verify}
                  loading={busy}
                  disabled={!canSubmit}
                  accessibilityLabel={t('verifier.verifyA11y')}
                />
              </View>
            </Card>
          )}

          {state.kind === 'result' && (
            <Card>
              <View style={{ gap: space.sm }}>
                <Text style={{ color: toneColor(state.view.tone), fontSize: type.body, fontWeight: '700' }}>
                  {t(state.view.title)}
                </Text>
                {state.view.subtitle && (
                  <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                    {t(state.view.subtitle)}
                  </Text>
                )}
                {state.result.ticket && state.result.status === 'VALID' && (
                  <View style={{ gap: space.xs }}>
                    <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                      {t('verifier.plan', { name: state.result.ticket.planName })}
                    </Text>
                    <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                      {t('verifier.duration', { value: fmtPlanDuration(state.result.ticket.durationMinutes) })}
                    </Text>
                  </View>
                )}
                <Text style={{ color: toneColor(state.view.tone), fontWeight: '700' }}>
                  {t(state.view.actionLabel)}
                </Text>
                <View style={{ marginTop: space.sm, gap: space.sm }}>
                  <Button
                    title={t('verifier.verifyAnother')}
                    variant="ghost"
                    onPress={reset}
                  />
                </View>
              </View>
            </Card>
          )}

          {state.kind === 'error' && (
            <Card>
              <View style={{ gap: space.sm }}>
                <Text style={{ color: toneColor(state.view.tone), fontSize: type.body, fontWeight: '700' }}>
                  {t(state.view.title)}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                  {t(state.view.subtitle)}
                </Text>
                {!state.view.blocking && (
                  <Button title={t('verifier.retry')} variant="ghost" onPress={reset} />
                )}
              </View>
            </Card>
          )}

          <View style={{ marginTop: space.lg }}>
            <Button
              title={t('verifier.myAccount')}
              variant="ghost"
              onPress={() => router.push('/(verifier)/account')}
            />
          </View>
        </ScrollView>
      </Screen>
    </KeyboardAvoidingView>
  );
}
