export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api, extractErrorMessage } from '@/src/lib/api';
import { reportSilent } from '@/src/lib/report';
import {
  Banner,
  Button,
  OutlinedField,
  Screen,
  icon,
  radius,
  space,
  type,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

function VerifyHeader({ title }: { title: string }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  return (
    <View
      style={{
        paddingTop: insets.top,
        backgroundColor: theme.surface,
        borderBottomWidth: 1,
        borderBottomColor: theme.border,
      }}
    >
      <View
        style={{
          height: 56,
          paddingHorizontal: space.lg,
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
        }}
      >
        <Pressable
          accessibilityLabel="Retour"
          onPress={() => router.replace('/')}
          hitSlop={8}
          style={{
            width: 34,
            height: 34,
            borderRadius: radius.md,
            backgroundColor: theme.surfaceAlt,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Ionicons name="chevron-back" size={icon.md} color={theme.text} />
        </Pressable>
        <Text style={{ color: theme.text, fontWeight: '800', fontSize: type.bodyLg }}>
          {title}
        </Text>
      </View>
    </View>
  );
}

export default function VerifyEmailScreen() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ email?: string }>();
  const initialEmail = typeof params.email === 'string' ? params.email : '';

  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [resent, setResent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function verify() {
    setError(null);
    setResent(false);
    setBusy(true);
    try {
      await api.auth.verifyEmail(email.trim().toLowerCase(), code.trim());
      router.replace('/');
    } catch (e) {
      reportSilent('verify-email.verify', e);
      setError(extractErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setError(null);
    setBusy(true);
    try {
      await api.auth.resendVerification(email.trim().toLowerCase());
      setResent(true);
    } catch (e) {
      reportSilent('verify-email.resend', e);
      setError(extractErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const canVerify = /^\d{6}$/.test(code.trim()) && email.trim().length > 3;

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <VerifyHeader title="Vérifier l'e-mail" />
      <Screen>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={{ flex: 1 }}
        >
          <ScrollView
            contentContainerStyle={{ padding: space.lg, gap: space.xl }}
            keyboardShouldPersistTaps="handled"
          >
            {error ? <Banner tone="danger">{error}</Banner> : null}
            {resent ? (
              <Banner tone="success">
                Un nouveau code vient d&apos;être envoyé si cette adresse correspond à un compte non vérifié.
              </Banner>
            ) : null}

            <Text style={{ color: theme.textMuted, fontSize: type.body }}>
              Saisissez le code à 6 chiffres envoyé à {email || 'votre adresse e-mail'}.
            </Text>
            <OutlinedField
              label="Code de vérification"
              value={code}
              onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad"
              placeholder="000000"
            />
            <Button title="Vérifier" onPress={verify} loading={busy} disabled={!canVerify} />
            <Button title="Renvoyer le code" variant="ghost" onPress={resend} loading={busy} />
            <Button
              title="Plus tard"
              variant="ghost"
              onPress={() => router.replace('/')}
            />
          </ScrollView>
        </KeyboardAvoidingView>
      </Screen>
    </View>
  );
}
