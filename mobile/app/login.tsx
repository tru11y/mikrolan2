export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { reportSilent, swallow } from '@/src/lib/report';
import { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { COUNTRIES } from '@/src/lib/countries';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as AppleAuthentication from 'expo-apple-authentication';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/src/providers/auth-provider';
import { Ionicons } from '@expo/vector-icons';
import {
  Banner,
  Button,
  OutlinedField,
  Press,
  radius,
  space,
  type,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { ConsentCheckbox, REGULATORY_ATTESTATION_LABEL } from '@/src/components/ConsentCheckbox';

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
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [tenantName, setTenantName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [country, setCountry] = useState('');
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [attestedCompliance, setAttestedCompliance] = useState(false);
  const [showCountryPicker, setShowCountryPicker] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [baseUrl, setBaseUrl] = useState(apiBaseUrl);

  const nonce = useMemo(() => Crypto.randomUUID(), []);

  function handleGoogle() {
    clearError();
    promptGoogleLogin();
  }

  async function handleApple() {
    clearError();
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
        nonce,
      });
      if (!credential.identityToken) return;
      const fullName = credential.fullName
        ? [credential.fullName.givenName, credential.fullName.familyName]
            .filter(Boolean)
            .join(' ')
        : undefined;
      await appleLogin(credential.identityToken, nonce, fullName || undefined).catch(swallow('login.apple'));
    } catch (e) {
      // ERR_REQUEST_CANCELED : l'utilisateur a annulé, pas une erreur à afficher.
      if ((e as { code?: string })?.code !== 'ERR_REQUEST_CANCELED') throw e;
    }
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
    email.trim().length > 3 &&
    password.length >= (mode === 'signup' ? 10 : 1) &&
    (mode === 'login' || (tenantName.trim().length >= 2 && acceptedLegal && attestedCompliance));

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            paddingTop: insets.top + space.xxxl + space.lg,
            paddingHorizontal: space.xxl,
            paddingBottom: space.xxl + insets.bottom,
            gap: space.xl,
          }}
          keyboardShouldPersistTaps="handled"
        >
          <View style={{ alignItems: 'center', gap: space.sm }}>
            <Image
              source={require('@/assets/images/logo.png')}
              style={{ width: 80, height: 80 }}
              resizeMode="contain"
            />
            <Text style={{ color: theme.text, fontSize: type.display, fontWeight: weight.heavy }}>
              {mode === 'signup' ? t('login.createAccount') : t('login.welcome')}
            </Text>
            <Text style={{ color: theme.textMuted, fontSize: type.caption, textAlign: 'center' }}>
              {t('login.subtitle')}
            </Text>
          </View>

          {error ? <Banner tone="danger">{error}</Banner> : null}

          <View style={{ gap: space.xl }}>
            {mode === 'signup' ? (
              <>
                <OutlinedField
                  label={t('login.orgName')}
                  value={tenantName}
                  onChangeText={setTenantName}
                  autoCapitalize="words"
                  placeholder={t('login.orgPlaceholder')}
                />
                <TouchableOpacity
                  onPress={() => setShowCountryPicker(true)}
                  activeOpacity={0.7}
                  style={{
                    borderWidth: 1,
                    borderColor: theme.border,
                    borderRadius: radius.lg,
                    paddingHorizontal: space.lg,
                    paddingVertical: space.md + 2,
                    backgroundColor: theme.surface,
                  }}
                >
                  <Text style={{ color: theme.textMuted, fontSize: type.micro, marginBottom: 2 }}>
                    {t('login.country')}
                  </Text>
                  <Text style={{ color: country ? theme.text : theme.textMuted, fontSize: type.body }}>
                    {country
                      ? `${COUNTRIES.find((c) => c.name === country)?.flag ?? ''} ${country}`
                      : t('login.countryPlaceholder')}
                  </Text>
                </TouchableOpacity>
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
              placeholder={mode === 'signup' ? t('login.passwordMinChars') : t('login.passwordPlaceholder')}
            />
            {mode === 'login' ? (
              <Press
                onPress={() => {
                  clearError();
                  router.push('/forgot-password');
                }}
              >
                <Text
                  style={{
                    color: theme.textMuted,
                    fontWeight: '600',
                    fontSize: type.micro,
                    textAlign: 'right',
                  }}
                >
                  {t('login.forgotPassword')}
                </Text>
              </Press>
            ) : null}
          </View>

          <View style={{ gap: space.lg }}>
            {/* Le Button partagé, pas une pilule maison : le premier écran vu
                par un client doit ressembler au reste de l'app. */}
            <Button
              title={mode === 'signup' ? t('login.submitSignup') : t('login.submitLogin')}
              onPress={submit}
              loading={isBusy}
              disabled={!canSubmit}
            />

            {mode === 'signup' ? (
              <ConsentCheckbox
                checked={acceptedLegal}
                onToggle={() => setAcceptedLegal((v) => !v)}
                accessibilityLabel={t('login.signupLegal')}
              >
                <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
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
            {mode === 'signup' ? (
              <ConsentCheckbox
                checked={attestedCompliance}
                onToggle={() => setAttestedCompliance((v) => !v)}
                accessibilityLabel={REGULATORY_ATTESTATION_LABEL}
              >
                <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                  {REGULATORY_ATTESTATION_LABEL}
                </Text>
              </ConsentCheckbox>
            ) : null}

            {googleAuthAvailable ? (
              <>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: space.md,
                  }}
                >
                  <View style={{ flex: 1, height: 1, backgroundColor: theme.border }} />
                  <Text style={{ color: theme.textMuted, fontSize: type.micro }}>{t('common.or')}</Text>
                  <View style={{ flex: 1, height: 1, backgroundColor: theme.border }} />
                </View>
                <Press
                  onPress={handleGoogle}
                  disabled={isBusy}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: space.sm,
                    height: 48,
                    borderRadius: radius.lg,
                    backgroundColor: theme.surface,
                    opacity: isBusy ? 0.5 : 1,
                  }}
                >
                  <Ionicons name="logo-google" size={20} color={theme.text} />
                  <Text style={{ color: theme.text, fontWeight: '600', fontSize: type.body }}>
                    {t('login.continueWithGoogle')}
                  </Text>
                </Press>
              </>
            ) : null}

            {Platform.OS === 'ios' ? (
              <Press
                onPress={handleApple}
                disabled={isBusy}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: space.sm,
                  height: 48,
                  borderRadius: radius.lg,
                  backgroundColor: theme.surface,
                  opacity: isBusy ? 0.5 : 1,
                }}
              >
                <Ionicons name="logo-apple" size={20} color={theme.text} />
                <Text style={{ color: theme.text, fontWeight: '600', fontSize: type.body }}>
                  {t('login.continueWithApple')}
                </Text>
              </Press>
            ) : null}

            <Press
              onPress={() => {
                clearError();
                // Les deux cases repartent décochées : un consentement donné dans un mode
                // ne doit pas survivre au passage dans l'autre.
                setAcceptedLegal(false);
                setAttestedCompliance(false);
                setMode(mode === 'login' ? 'signup' : 'login');
              }}
              style={{ alignItems: 'center' }}
            >
              <Text
                style={{
                  color: theme.primary,
                  fontWeight: '700',
                  fontSize: type.body,
                }}
              >
                {mode === 'login'
                  ? t('login.noAccount')
                  : t('login.hasAccount')}
              </Text>
            </Press>
          </View>

          <View style={{ flex: 1, minHeight: space.md }} />

          <View style={{ gap: space.md }}>
            {__DEV__ ? (
              <>
                <Press onPress={() => setShowConfig((v) => !v)} style={{ alignItems: 'center' }}>
                  <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
                    {showConfig ? t('login.hideConfig') : t('login.configureServer')}
                  </Text>
                </Press>
                {showConfig ? (
                  <View
                    style={{
                      backgroundColor: theme.surface,
                      borderRadius: radius.lg,
                      padding: space.lg,
                      gap: space.sm + 2,
                    }}
                  >
                    <OutlinedField
                      label={t('login.serverUrl')}
                      value={baseUrl}
                      onChangeText={setBaseUrl}
                      keyboardType="url"
                      placeholder={t('login.serverUrlPlaceholder')}
                    />
                    <Button
                      title={t('login.saveUrl')}
                      variant="ghost"
                      onPress={() => updateApiBaseUrl(baseUrl)}
                    />
                  </View>
                ) : null}
              </>
            ) : null}

            <Text style={{ color: theme.textMuted, fontSize: type.micro, textAlign: 'center' }}>
              {t('common.version', { version: Constants.expoConfig?.version ?? '0.1.0' })}
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      <Modal visible={showCountryPicker} animationType="slide" transparent>
        <View style={{ flex: 1, backgroundColor: withAlpha(theme.bg, 0.95), paddingTop: insets.top }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.xxl, paddingVertical: space.lg }}>
            <Text style={{ color: theme.text, fontSize: type.title, fontWeight: weight.heavy }}>
              {t('login.country')}
            </Text>
            <Press onPress={() => setShowCountryPicker(false)}>
              <Ionicons name="close" size={24} color={theme.text} />
            </Press>
          </View>
          <FlatList
            data={COUNTRIES}
            keyExtractor={(c) => c.code}
            contentContainerStyle={{ paddingBottom: space.xxl }}
            renderItem={({ item }) => (
              <TouchableOpacity
                onPress={() => { setCountry(item.name); setShowCountryPicker(false); }}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: space.md,
                  paddingHorizontal: space.xxl,
                  paddingVertical: space.md,
                  backgroundColor: country === item.name ? withAlpha(theme.primary, 0.1) : 'transparent',
                }}
              >
                <Text style={{ fontSize: 24 }}>{item.flag}</Text>
                <Text style={{ color: theme.text, fontSize: type.body, flex: 1 }}>{item.name}</Text>
                {country === item.name ? <Ionicons name="checkmark" size={20} color={theme.primary} /> : null}
              </TouchableOpacity>
            )}
          />
        </View>
      </Modal>
    </View>
  );
}
