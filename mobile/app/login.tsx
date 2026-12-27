export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { reportSilent, swallow } from '@/src/lib/report';
import { useEffect, useState } from 'react';
import { Image, KeyboardAvoidingView, Linking, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import { requestAppleCredential } from '@/src/lib/appleAuth';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/src/providers/auth-provider';
import { canSubmitAuth, type AuthMode } from '@/src/lib/authForm';
import { Banner, Button, OutlinedField, Press, space, type as typeScale, weight } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { ConsentCheckbox, REGULATORY_ATTESTATION_LABEL } from '@/src/components/ConsentCheckbox';
import { AuthModeTabs } from '@/src/components/auth/AuthModeTabs';
import { AuthProviderButton } from '@/src/components/auth/AuthProviderButton';
import { CountrySelectField } from '@/src/components/auth/CountrySelectField';

export default function LoginScreen() {
  const theme = useTheme();
  const {
    login,
    signup,
    appleLogin,
    googleAuthAvailable,
    promptGoogleLogin,
    isBusy,
    error,
    clearError,
    apiBaseUrl,
    updateApiBaseUrl,
    isAuthenticated,
  } = useAuth();
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState<string | null>(null);
  useEffect(() => {
    // Session restaurée après un démarrage hors ligne : on quitte l'écran de connexion.
    if (!isAuthenticated) return;
    // Après une inscription, on passe par l'écran de vérification d'email (enforcement
    // SOFT : le compte est déjà utilisable, cet écran ne bloque pas l'accès).
    if (pendingVerifyEmail) {
      router.replace({ pathname: '/verify-email', params: { email: pendingVerifyEmail } });
    } else {
      router.replace('/');
    }
  }, [isAuthenticated, pendingVerifyEmail, router]);
  const [mode, setMode] = useState<AuthMode>('login');
  const [tenantName, setTenantName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [country, setCountry] = useState('');
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [attestedCompliance, setAttestedCompliance] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [baseUrl, setBaseUrl] = useState(apiBaseUrl);

  const isSignup = mode === 'signup';

  function switchMode(next: AuthMode) {
    if (next === mode) return;
    clearError();
    setAcceptedLegal(false);
    setAttestedCompliance(false);
    setMode(next);
  }

  function handleGoogle() {
    clearError();
    promptGoogleLogin();
  }

  async function handleApple() {
    clearError();
    const credential = await requestAppleCredential();
    if (!credential) return;
    await appleLogin(credential.identityToken, credential.nonce, credential.fullName).catch(swallow('login.apple'));
  }

  async function submit() {
    clearError();
    try {
      if (mode === 'signup') {
        setPendingVerifyEmail(email.trim().toLowerCase());
        await signup(
          tenantName.trim(),
          email.trim(),
          password,
          attestedCompliance,
          country || undefined,
        );
      } else {
        await login(email.trim(), password);
      }
    } catch (e) {
      // Error is shown through the auth context; keep the trace.
      setPendingVerifyEmail(null);
      reportSilent('login.submit', e);
    }
  }

  const canSubmit =
    canSubmitAuth(mode, { email, password, tenantName, acceptedLegal }) &&
    (mode === 'login' || attestedCompliance);
  const hasProviders = googleAuthAvailable || Platform.OS === 'ios';

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            paddingTop: insets.top + space.xxl,
            paddingHorizontal: space.xxl,
            paddingBottom: space.xxl + insets.bottom,
            gap: space.xl,
          }}
          keyboardShouldPersistTaps="handled"
        >
          {/* Identité stable : le titre ne change plus avec le mode (c'est
              l'onglet actif qui le dit), et il redescend de 30 px à l'échelle h1. */}
          <View style={{ alignItems: 'center', gap: space.sm }}>
            <Image
              source={require('@/assets/images/logo.png')}
              style={{ width: 64, height: 64 }}
              resizeMode="contain"
            />
            <Text style={{ color: theme.text, fontSize: typeScale.h1, fontWeight: weight.heavy }}>
              {t('login.welcome')}
            </Text>
            <Text style={{ color: theme.textMuted, fontSize: typeScale.body, textAlign: 'center' }}>
              {t('login.subtitle')}
            </Text>
          </View>

          <AuthModeTabs
            mode={mode}
            onChange={switchMode}
            loginLabel={t('login.submitLogin')}
            signupLabel={t('login.createAccount')}
          />

          {error ? <Banner tone="danger">{error}</Banner> : null}

          <View style={{ gap: space.xl }}>
            {isSignup ? (
              <>
                <OutlinedField
                  label={t('login.orgName')}
                  value={tenantName}
                  onChangeText={setTenantName}
                  autoCapitalize="words"
                  placeholder={t('login.orgPlaceholder')}
                />
                <CountrySelectField
                  value={country}
                  onChange={setCountry}
                  labels={{
                    label: t('login.country'),
                    placeholder: t('login.countryPlaceholder'),
                    searchPlaceholder: t('login.countrySearch'),
                    noMatch: t('login.countryNoMatch'),
                    close: t('common.close'),
                  }}
                />
              </>
            ) : null}
            <OutlinedField
              label={t('login.email')}
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoComplete="email"
              placeholder={t('login.emailPlaceholder')}
            />
            <OutlinedField
              label={t('login.password')}
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPassword}
              onToggleSecure={() => setShowPassword((v) => !v)}
              placeholder={isSignup ? t('login.passwordMinChars') : t('login.passwordPlaceholder')}
            />
            {!isSignup ? (
              <Press
                accessibilityLabel={t('login.forgotPassword')}
                onPress={() => {
                  clearError();
                  router.push('/forgot-password');
                }}
                style={{ alignSelf: 'flex-end' }}
              >
                <View style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: space.xs }}>
                  <Text style={{ color: theme.primary, fontWeight: weight.semibold, fontSize: typeScale.body }}>
                    {t('login.forgotPassword')}
                  </Text>
                </View>
              </Press>
            ) : null}
          </View>

          {/* Le consentement passe AVANT le bouton : il conditionne l'envoi, donc
              un bouton grisé sans la case cochée juste au-dessus n'avait aucune
              explication visible. */}
          {isSignup ? (
            <ConsentCheckbox
              checked={acceptedLegal}
              onToggle={() => setAcceptedLegal((v) => !v)}
              accessibilityLabel={t('login.signupLegal')}
            >
              <Text style={{ color: theme.textMuted, fontSize: typeScale.body }}>
                {t('login.signupLegal')}{' '}
                <Text
                  style={{ textDecorationLine: 'underline' }}
                  onPress={() => Linking.openURL('https://api.mikrolan.net/api/legal/terms')}
                >
                  {t('login.termsOfUse')}
                </Text>{' '}
                {t('login.and')}{' '}
                <Text
                  style={{ textDecorationLine: 'underline' }}
                  onPress={() => Linking.openURL('https://api.mikrolan.net/api/legal/privacy')}
                >
                  {t('common.privacyPolicy')}
                </Text>
                .
              </Text>
            </ConsentCheckbox>
          ) : null}

          {/* Attestation de régularité, distincte de l'acceptation des CGU. Libellé non
              traduit : les fichiers i18n sont hors du périmètre de cette modification. */}
          {isSignup ? (
            <ConsentCheckbox
              checked={attestedCompliance}
              onToggle={() => setAttestedCompliance((v) => !v)}
              accessibilityLabel={REGULATORY_ATTESTATION_LABEL}
            >
              <Text style={{ color: theme.textMuted, fontSize: typeScale.caption }}>
                {REGULATORY_ATTESTATION_LABEL}
              </Text>
            </ConsentCheckbox>
          ) : null}

          <View style={{ gap: space.lg }}>
            {/* Le Button partagé, pas une pilule maison : le premier écran vu
                par un client doit ressembler au reste de l'app. */}
            <Button
              title={isSignup ? t('login.submitSignup') : t('login.submitLogin')}
              onPress={submit}
              loading={isBusy}
              disabled={!canSubmit}
            />

            {hasProviders ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
                <View style={{ flex: 1, height: 1, backgroundColor: theme.border }} />
                <Text style={{ color: theme.textMuted, fontSize: typeScale.caption }}>{t('common.or')}</Text>
                <View style={{ flex: 1, height: 1, backgroundColor: theme.border }} />
              </View>
            ) : null}

            {googleAuthAvailable ? (
              <AuthProviderButton
                iconName="logo-google"
                label={t('login.continueWithGoogle')}
                onPress={handleGoogle}
                disabled={isBusy}
              />
            ) : null}

            {Platform.OS === 'ios' ? (
              <AuthProviderButton
                iconName="logo-apple"
                label={t('login.continueWithApple')}
                onPress={handleApple}
                disabled={isBusy}
              />
            ) : null}
          </View>

          <View style={{ flex: 1, minHeight: space.md }} />

          <View style={{ gap: space.md }}>
            {__DEV__ ? (
              <>
                <Press
                  accessibilityLabel={showConfig ? t('login.hideConfig') : t('login.configureServer')}
                  onPress={() => setShowConfig((v) => !v)}
                  style={{ alignSelf: 'center' }}
                >
                  <View style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md }}>
                    <Text style={{ color: theme.textMuted, fontSize: typeScale.caption }}>
                      {showConfig ? t('login.hideConfig') : t('login.configureServer')}
                    </Text>
                  </View>
                </Press>
                {showConfig ? (
                  <View style={{ gap: space.lg, paddingTop: space.sm }}>
                    <OutlinedField
                      label={t('login.serverUrl')}
                      value={baseUrl}
                      onChangeText={setBaseUrl}
                      keyboardType="url"
                      placeholder={t('login.serverUrlPlaceholder')}
                    />
                    <Button title={t('login.saveUrl')} variant="ghost" onPress={() => updateApiBaseUrl(baseUrl)} />
                  </View>
                ) : null}
              </>
            ) : null}

            <Text style={{ color: theme.textMuted, fontSize: typeScale.caption, textAlign: 'center' }}>
              {t('common.version', { version: Constants.expoConfig?.version ?? '0.1.0' })}
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}
