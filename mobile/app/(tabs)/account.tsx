export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { reportSilent, swallow } from '@/src/lib/report';
import { useCallback, useState } from 'react';
import { Linking, Modal, Platform, ScrollView, Switch, Text, View, Pressable, FlatList } from 'react-native';
import { canPurchaseInApp, usesApkReleases } from '@/src/lib/platformPolicy';
import { DISTRIBUTION } from '@/src/lib/appDistribution';
import * as Crypto from 'expo-crypto';
import * as AppleAuthentication from 'expo-apple-authentication';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import i18n from '@/src/i18n';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { useAuth } from '@/src/providers/auth-provider';
import { useAppLock } from '@/src/providers/app-lock-provider';
import { usePushStatus } from '@/src/providers/push-notifications-provider';
import { useBatteryOptimization } from '@/src/hooks/use-battery-optimization';
import { useBackToDashboard } from '@/src/hooks/use-back-to-dashboard';
import { useTheme } from '@/src/providers/theme-provider';
import { useThemeMode } from '@/src/providers/theme-provider';
import { api, extractErrorMessage } from '@/src/lib/api';
import { describeError } from '@/src/lib/errors';
import { loadTiers } from '@/src/config/tiers';
import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  FadeIn,
  Field,
  Mono,
  Press,
  radius,
  Row,
  space,
  type as typeScale,
  weight,
  withAlpha,
  icon as iconSize,
} from '@/src/components/ui';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';

import { COUNTRIES } from '@/src/lib/countries';

type DeleteProof = Parameters<typeof api.auth.deleteAccount>[0];

function SettingRow({
  icon,
  iconColor,
  title,
  subtitle,
  right,
  onPress,
  danger,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  iconColor: string;
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  onPress?: () => void;
  danger?: boolean;
}) {
  const theme = useTheme();
  const Wrapper = onPress ? Press : View;
  return (
    <Wrapper
      {...(onPress ? { onPress } : {})}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        minHeight: 56,
        paddingVertical: space.md,
        paddingHorizontal: space.md,
      }}
    >
      <View
        style={{
          width: 34,
          height: 34,
          borderRadius: radius.sm,
          backgroundColor: withAlpha(iconColor, 0.1),
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Ionicons name={icon} size={iconSize.sm} color={iconColor} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          style={{ color: danger ? theme.danger : theme.text, fontSize: typeScale.body, fontWeight: weight.semibold }}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text style={{ color: theme.textMuted, fontSize: typeScale.caption, marginTop: 1 }}>{subtitle}</Text>
        ) : null}
      </View>
      {right ?? (onPress ? <Ionicons name="chevron-forward" size={iconSize.sm} color={theme.textMuted} /> : null)}
    </Wrapper>
  );
}

function GroupTitle({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text
      style={{
        color: theme.textMuted,
        fontSize: typeScale.caption,
        fontWeight: weight.semibold,
        textTransform: 'uppercase',
        letterSpacing: 0.6,
        marginTop: space.sm,
        marginBottom: space.xs,
        marginLeft: space.xs,
      }}
    >
      {children}
    </Text>
  );
}

function SectionCard({ children, delay }: { children: React.ReactNode; delay?: number }) {
  const theme = useTheme();
  return (
    <FadeIn delay={delay}>
      <View
        style={{
          backgroundColor: theme.surface,
          borderRadius: 14,
          overflow: 'hidden',
        }}
      >
        {children}
      </View>
    </FadeIn>
  );
}

function SectionSep() {
  const theme = useTheme();
  return <View style={{ height: 1, backgroundColor: theme.border, marginLeft: 60 }} />;
}

export default function AccountScreen() {
  useBackToDashboard();
  const { t } = useTranslation();
  const theme = useTheme();
  const { mode: themeMode, setMode: setThemeMode } = useThemeMode();
  const navHeight = useBottomNavHeight();
  const router = useRouter();
  const qc = useQueryClient();
  const { me, isPro, logout, refreshProfile, googleAuthAvailable, reauthenticateWithGoogle } = useAuth();
  const tiersQuery = useQuery({ queryKey: ['tiers'], queryFn: loadTiers, enabled: isPro });
  const planName =
    tiersQuery.data?.find((tier) => tier.key === me?.entitlement.tierKey)?.name ?? t('account.planFallback');
  const pushStatus = usePushStatus();
  const { supported: appLockSupported, enabled: appLockEnabled, setEnabled: setAppLockEnabled } = useAppLock();
  const [appLockBusy, setAppLockBusy] = useState(false);
  async function toggleAppLock(value: boolean) {
    setAppLockBusy(true);
    try {
      await setAppLockEnabled(value);
    } finally {
      setAppLockBusy(false);
    }
  }
  const battery = useBatteryOptimization();
  useFocusEffect(
    useCallback(() => {
      battery.recheck();
    }, [battery.recheck]),
  );
  const version = Constants.expoConfig?.version ?? '0.1.0';

  const [editingProfile, setEditingProfile] = useState(false);
  const [name, setName] = useState(me?.user.name ?? '');
  const [country, setCountry] = useState(me?.user.country ?? '');
  const [showCountryPicker, setShowCountryPicker] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  async function selectCountry(c: (typeof COUNTRIES)[number]) {
    const previousCountry = country;
    setCountry(c.name);
    setShowCountryPicker(false);
    setProfileMsg(null);
    i18n.changeLanguage(c.lang);
    AsyncStorage.setItem('mikrolan_language', c.lang).catch(swallow('account.language-persist'));
    try {
      await api.auth.updateProfile({ name: name.trim() || null, country: c.name });
      await refreshProfile();
    } catch (err) {
      reportSilent('account.country-autosave', err);
      // L'enregistrement a échoué : ne pas laisser l'UI afficher un faux succès.
      setCountry(previousCountry);
      setProfileMsg({ tone: 'danger', text: extractErrorMessage(err) });
    }
  }

  async function saveProfile() {
    setProfileBusy(true);
    setProfileMsg(null);
    try {
      await api.auth.updateProfile({ name: name.trim() || null, country: country.trim() || null });
      await refreshProfile();
      setProfileMsg({ tone: 'success', text: t('account.profileUpdated') });
      setEditingProfile(false);
    } catch (e) {
      setProfileMsg({ tone: 'danger', text: extractErrorMessage(e) });
    } finally {
      setProfileBusy(false);
    }
  }

  const [notifBusy, setNotifBusy] = useState(false);
  async function toggleNotifications(enabled: boolean) {
    setNotifBusy(true);
    try {
      await api.auth.updateNotifications(enabled);
      await refreshProfile();
    } catch (e) {
      setProfileMsg({ tone: 'danger', text: extractErrorMessage(e) });
    } finally {
      setNotifBusy(false);
    }
  }

  const [loggingOutAll, setLoggingOutAll] = useState(false);
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);
  async function logoutAllSessions() {
    setConfirmLogoutAll(false);
    setLoggingOutAll(true);
    try {
      await api.auth.logoutAllSessions();
    } catch (err) {
      reportSilent('account.logout-all', err);
    }
    await logout();
  }

  const [editingRevoke, setEditingRevoke] = useState(false);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeMsg, setRevokeMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const canRevokeRemoteAccess =
    (me?.user.role === 'OWNER' || me?.user.role === 'SUPER_ADMIN') && Boolean(me?.tenant.remoteAccessVersion);

  async function revokeRemoteAccess() {
    setRevokeBusy(true);
    setRevokeMsg(null);
    try {
      await api.remoteAccess.revoke();
      await refreshProfile();
      await qc.invalidateQueries({ queryKey: ['routers'] });
      await qc.invalidateQueries({ queryKey: ['router-remote'] });
      setEditingRevoke(false);
      setRevokeMsg({ tone: 'success', text: t('legal.remoteRevoked') });
    } catch (e) {
      setRevokeMsg({ tone: 'danger', text: extractErrorMessage(e) });
    } finally {
      setRevokeBusy(false);
    }
  }

  const [editingDelete, setEditingDelete] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteMsg, setDeleteMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [deleteEmailUnverified, setDeleteEmailUnverified] = useState(false);
  const [confirmDeleteWith, setConfirmDeleteWith] = useState<'google' | 'apple' | null>(null);
  const [deleteTotp, setDeleteTotp] = useState('');
  // Preuve déjà obtenue, en attente du code 2FA (évite de redemander Google/Apple).
  const [deleteProofAwaitingTotp, setDeleteProofAwaitingTotp] = useState<DeleteProof | null>(null);
  const appleReauthAvailable = Platform.OS === 'ios';

  async function reauthWithApple(): Promise<DeleteProof | null> {
    // Le serveur exige le nonce pour la suppression : un jeton Apple seul ne suffit pas.
    const nonce = Crypto.randomUUID();
    try {
      const credential = await AppleAuthentication.signInAsync({ requestedScopes: [], nonce });
      return credential.identityToken ? { appleIdentityToken: credential.identityToken, appleNonce: nonce } : null;
    } catch (e) {
      if ((e as { code?: string })?.code === 'ERR_REQUEST_CANCELED') return null;
      throw e;
    }
  }

  async function reauthWithGoogle(): Promise<DeleteProof | null> {
    const idToken = await reauthenticateWithGoogle();
    return idToken ? { googleIdToken: idToken } : null;
  }

  function deleteWithProvider() {
    const provider = confirmDeleteWith;
    setConfirmDeleteWith(null);
    void deleteAccountWith(provider === 'apple' ? reauthWithApple : reauthWithGoogle);
  }

  async function deleteAccountWith(getProof: () => Promise<DeleteProof | null>) {
    setDeleteBusy(true);
    setDeleteMsg(null);
    setDeleteEmailUnverified(false);
    try {
      const proof = await getProof();
      // Ré-authentification annulée : rien à supprimer.
      if (!proof) return;
      try {
        // `totpCode` n'est envoyé que s'il a été demandé : un ancien serveur
        // (schéma strict) rejetterait un champ inconnu.
        await api.auth.deleteAccount(deleteTotp ? { ...proof, totpCode: deleteTotp } : proof);
      } catch (e) {
        const { errorCode } = describeError(e);
        if (errorCode === 'AUTH_MFA_REQUIRED' || errorCode === 'AUTH_MFA_INVALID') {
          setDeleteProofAwaitingTotp(proof);
          setDeleteMsg({ tone: 'danger', text: t('account.emailMfaNeeded') });
          return;
        }
        throw e;
      }
      await logout();
    } catch (e) {
      // Preuve refusée (expirée, mauvais compte…) : repartir de la ré-authentification.
      setDeleteProofAwaitingTotp(null);
      if (describeError(e).errorCode === 'EMAIL_NOT_VERIFIED') {
        setDeleteEmailUnverified(true);
      } else {
        setDeleteMsg({ tone: 'danger', text: extractErrorMessage(e) });
      }
    } finally {
      setDeleteBusy(false);
    }
  }

  const [editingPassword, setEditingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordMsg, setPasswordMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  async function savePassword() {
    setPasswordBusy(true);
    setPasswordMsg(null);
    try {
      await api.auth.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setPasswordMsg({ tone: 'success', text: t('account.passwordChanged') });
      setTimeout(() => void logout(), 1200);
    } catch (e) {
      setPasswordMsg({ tone: 'danger', text: extractErrorMessage(e) });
    } finally {
      setPasswordBusy(false);
    }
  }

  const [editingEmail, setEditingEmail] = useState(false);
  const [emailStep, setEmailStep] = useState<'request' | 'confirm'>('request');
  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailTotp, setEmailTotp] = useState('');
  const [needTotp, setNeedTotp] = useState(false);
  const [emailCode, setEmailCode] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailMsg, setEmailMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  async function requestEmailChange() {
    setEmailBusy(true);
    setEmailMsg(null);
    try {
      await api.auth.requestEmailChange(newEmail.trim().toLowerCase(), emailPassword, emailTotp.trim() || undefined);
      setEmailStep('confirm');
    } catch (e) {
      // MFA active : le serveur réclame (AUTH_MFA_REQUIRED, 1er essai sans code)
      // ou rejette (AUTH_MFA_INVALID) le code 2FA → on révèle le champ.
      const { errorCode } = describeError(e);
      if (errorCode === 'AUTH_MFA_REQUIRED' || errorCode === 'AUTH_MFA_INVALID') {
        setNeedTotp(true);
        setEmailMsg({ tone: 'danger', text: t('account.emailMfaNeeded') });
      } else {
        setEmailMsg({ tone: 'danger', text: extractErrorMessage(e) });
      }
    } finally {
      setEmailBusy(false);
    }
  }

  async function confirmEmailChange() {
    setEmailBusy(true);
    setEmailMsg(null);
    try {
      await api.auth.confirmEmailChange(emailCode.trim());
      setEmailMsg({ tone: 'success', text: t('account.emailChanged') });
      // Le changement d'identité révoque toutes les sessions côté serveur.
      setTimeout(() => void logout(), 1400);
    } catch (e) {
      setEmailMsg({ tone: 'danger', text: extractErrorMessage(e) });
    } finally {
      setEmailBusy(false);
    }
  }

  async function setNewPasswordForOAuth() {
    setPasswordBusy(true);
    setPasswordMsg(null);
    try {
      await api.auth.setPassword(newPassword);
      setNewPassword('');
      setPasswordMsg({ tone: 'success', text: t('account.passwordSet') });
      await refreshProfile();
    } catch (e) {
      setPasswordMsg({ tone: 'danger', text: extractErrorMessage(e) });
    } finally {
      setPasswordBusy(false);
    }
  }

  const initials = (me?.user.name || me?.user.email || '?')
    .split(/[\s@]+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('account.title')} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: space.lg, gap: 14, paddingBottom: navHeight }}>
        {/* Profile header */}
        <FadeIn>
          <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
            <View
              style={{
                width: 48,
                height: 48,
                borderRadius: 24,
                backgroundColor: withAlpha(theme.primary, 0.12),
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text style={{ color: theme.primary, fontSize: typeScale.title, fontWeight: weight.bold }}>
                {initials}
              </Text>
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                numberOfLines={1}
                style={{ color: theme.text, fontSize: typeScale.bodyLg, fontWeight: weight.bold }}
              >
                {me?.user.name || t('common.notSpecified')}
              </Text>
              <Mono numberOfLines={1} style={{ color: theme.textMuted, fontSize: typeScale.caption }}>
                {me?.user.email}
              </Mono>
            </View>
            {isPro ? (
              <Row
                style={{
                  gap: space.xs,
                  backgroundColor: withAlpha(theme.gold, 0.12),
                  borderRadius: radius.sm,
                  paddingHorizontal: space.sm,
                  paddingVertical: space.xs,
                }}
              >
                <Ionicons name="diamond" size={12} color={theme.gold} />
                <Text style={{ color: theme.gold, fontSize: typeScale.caption, fontWeight: weight.bold }}>
                  {planName}
                </Text>
              </Row>
            ) : null}
          </Card>
        </FadeIn>

        {/* Profile section */}
        <GroupTitle>{t('account.groupProfile')}</GroupTitle>
        <SectionCard delay={50}>
          <SettingRow
            icon="person-outline"
            iconColor={theme.primary}
            title={t('account.name')}
            subtitle={me?.user.name || t('common.notSpecified')}
            onPress={() => setEditingProfile((v) => !v)}
          />
          {editingProfile ? (
            <View style={{ gap: 10, padding: 14, paddingTop: 0 }}>
              {profileMsg ? <Banner tone={profileMsg.tone}>{profileMsg.text}</Banner> : null}
              <Field
                label={t('account.fullName')}
                value={name}
                onChangeText={setName}
                placeholder={t('account.namePlaceholder')}
              />
              <Button title={t('account.saveChanges')} onPress={saveProfile} loading={profileBusy} />
            </View>
          ) : null}
          <SectionSep />
          <SettingRow
            icon="flag-outline"
            iconColor={theme.success}
            title={t('account.country')}
            subtitle={country || me?.user.country || t('common.notSpecified')}
            onPress={() => setShowCountryPicker(true)}
          />
        </SectionCard>

        {/* Country picker modal */}
        <Modal
          visible={showCountryPicker}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setShowCountryPicker(false)}
        >
          <View style={{ flex: 1, backgroundColor: theme.bg }}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: space.lg,
                paddingTop: space.xl,
                paddingBottom: space.md,
                borderBottomWidth: 1,
                borderBottomColor: theme.border,
              }}
            >
              <Text style={{ flex: 1, color: theme.text, fontSize: typeScale.title, fontWeight: '700' }}>
                {t('account.country')}
              </Text>
              <Press accessibilityLabel={t('common.close')} onPress={() => setShowCountryPicker(false)} scaleTo={0.85}>
                <Ionicons name="close" size={24} color={theme.textMuted} />
              </Press>
            </View>
            <FlatList
              data={COUNTRIES}
              keyExtractor={(c) => c.code}
              contentContainerStyle={{ paddingBottom: space.xxl }}
              renderItem={({ item: c }) => (
                <Pressable
                  onPress={() => selectCountry(c)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    paddingVertical: 14,
                    paddingHorizontal: space.lg,
                    backgroundColor:
                      country === c.name || me?.user.country === c.name ? withAlpha(theme.primary, 0.1) : 'transparent',
                  }}
                >
                  <Text style={{ fontSize: 22 }}>{c.flag}</Text>
                  <Text style={{ color: theme.text, fontSize: typeScale.body, fontWeight: '500', flex: 1 }}>
                    {c.name}
                  </Text>
                  {country === c.name || me?.user.country === c.name ? (
                    <Ionicons name="checkmark-circle" size={20} color={theme.primary} />
                  ) : null}
                </Pressable>
              )}
              ItemSeparatorComponent={() => (
                <View style={{ height: 1, backgroundColor: theme.border, marginHorizontal: space.lg }} />
              )}
            />
          </View>
        </Modal>

        {/* Preferences */}
        <GroupTitle>{t('account.groupPreferences')}</GroupTitle>
        <SectionCard delay={100}>
          <SettingRow
            icon={themeMode === 'dark' ? 'moon' : 'sunny-outline'}
            iconColor={theme.warning}
            title={t('account.darkMode')}
            subtitle={themeMode === 'dark' ? t('account.darkModeOn') : t('account.darkModeOff')}
            right={
              <Switch
                value={themeMode === 'dark'}
                onValueChange={(v) => setThemeMode(v ? 'dark' : 'light')}
                trackColor={{ false: theme.border, true: theme.primary }}
                thumbColor={theme.onStrong}
              />
            }
          />
          <SectionSep />
          <SettingRow
            icon="notifications-outline"
            iconColor={theme.primary}
            title={t('account.notifications')}
            subtitle={t('account.notificationsSubtitle')}
            right={
              <Switch
                value={me?.user.notificationsEnabled ?? true}
                onValueChange={toggleNotifications}
                disabled={notifBusy}
                trackColor={{ false: theme.border, true: theme.primary }}
                thumbColor={theme.onStrong}
              />
            }
          />
          {pushStatus === 'permission_denied' ? (
            <View style={{ paddingHorizontal: 14, paddingBottom: 10, gap: 6 }}>
              <Banner tone="warning">{t('account.notificationsBlocked')}</Banner>
              <Press onPress={() => Linking.openSettings()}>
                <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 12 }}>
                  {t('account.openPhoneSettings')}
                </Text>
              </Press>
            </View>
          ) : pushStatus === 'missing_config' || pushStatus === 'failed' ? (
            <View style={{ paddingHorizontal: 14, paddingBottom: 10 }}>
              <Banner tone="warning">{t('account.notificationsUnavailable')}</Banner>
            </View>
          ) : null}
          {battery.available && battery.ignored === false ? (
            <View style={{ paddingHorizontal: 14, paddingBottom: 10, gap: 6 }}>
              <Banner tone="warning">{t('account.batteryWarning')}</Banner>
              <Press onPress={battery.request}>
                <Text style={{ color: theme.primary, fontWeight: '700', fontSize: 12 }}>
                  {t('account.disableBatterySaver')}
                </Text>
              </Press>
            </View>
          ) : null}
          {appLockSupported ? (
            <>
              <SectionSep />
              <SettingRow
                icon="finger-print-outline"
                iconColor={theme.success}
                title={t('account.biometricLock')}
                subtitle={t('account.biometricSubtitle')}
                right={
                  <Switch
                    value={appLockEnabled}
                    onValueChange={toggleAppLock}
                    disabled={appLockBusy}
                    trackColor={{ false: theme.border, true: theme.primary }}
                    thumbColor={theme.onStrong}
                  />
                }
              />
            </>
          ) : null}
        </SectionCard>

        {/* Security */}
        <GroupTitle>{t('account.groupSecurity')}</GroupTitle>
        <SectionCard delay={150}>
          <SettingRow
            icon="key-outline"
            iconColor={theme.warning}
            title={me?.user.hasPassword ? t('account.changePassword') : t('account.setPassword')}
            subtitle={!me?.user.hasPassword ? t('account.oauthAccount') : undefined}
            onPress={() => setEditingPassword((v) => !v)}
          />
          {editingPassword ? (
            <View style={{ gap: 10, padding: 14, paddingTop: 0 }}>
              {passwordMsg ? <Banner tone={passwordMsg.tone}>{passwordMsg.text}</Banner> : null}
              {me?.user.hasPassword ? (
                <Field
                  label={t('account.currentPassword')}
                  value={currentPassword}
                  onChangeText={setCurrentPassword}
                  secureTextEntry
                />
              ) : null}
              <Field
                label={me?.user.hasPassword ? t('account.newPassword') : t('login.password')}
                value={newPassword}
                onChangeText={setNewPassword}
                placeholder={t('login.passwordMinChars')}
                secureTextEntry
              />
              <Button
                title={me?.user.hasPassword ? t('account.changePassword') : t('account.setPassword')}
                variant="ghost"
                onPress={me?.user.hasPassword ? savePassword : setNewPasswordForOAuth}
                loading={passwordBusy}
                disabled={
                  me?.user.hasPassword ? currentPassword.length < 1 || newPassword.length < 10 : newPassword.length < 10
                }
              />
            </View>
          ) : null}
          {me?.user.hasPassword ? (
            <>
              <SectionSep />
              <SettingRow
                icon="mail-outline"
                iconColor={theme.primary}
                title={t('account.changeEmail')}
                subtitle={me?.user.email}
                onPress={() => setEditingEmail((v) => !v)}
              />
              {editingEmail ? (
                <View style={{ gap: 10, padding: 14, paddingTop: 0 }}>
                  {emailMsg ? <Banner tone={emailMsg.tone}>{emailMsg.text}</Banner> : null}
                  {emailStep === 'request' ? (
                    <>
                      <Text style={{ color: theme.textMuted, fontSize: 12 }}>{t('account.changeEmailHint')}</Text>
                      <Field
                        label={t('account.newEmail')}
                        value={newEmail}
                        onChangeText={setNewEmail}
                        keyboardType="email-address"
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder={t('login.emailPlaceholder')}
                      />
                      <Field
                        label={t('account.currentPassword')}
                        value={emailPassword}
                        onChangeText={setEmailPassword}
                        secureTextEntry
                      />
                      {needTotp ? (
                        <Field
                          label={t('account.mfaCode')}
                          value={emailTotp}
                          onChangeText={(v) => setEmailTotp(v.replace(/\D/g, '').slice(0, 6))}
                          keyboardType="number-pad"
                          placeholder="000000"
                        />
                      ) : null}
                      <Button
                        title={t('account.sendCode')}
                        variant="ghost"
                        onPress={requestEmailChange}
                        loading={emailBusy}
                        disabled={
                          !/^\S+@\S+\.\S+$/.test(newEmail.trim()) ||
                          emailPassword.length < 1 ||
                          (needTotp && emailTotp.length !== 6)
                        }
                      />
                    </>
                  ) : (
                    <>
                      <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                        {t('account.changeEmailCodeSent', { email: newEmail.trim().toLowerCase() })}
                      </Text>
                      <Field
                        label={t('forgotPassword.codeLabel')}
                        value={emailCode}
                        onChangeText={(v) => setEmailCode(v.replace(/\D/g, '').slice(0, 6))}
                        keyboardType="number-pad"
                        placeholder="000000"
                      />
                      <Button
                        title={t('account.confirmEmailChange')}
                        onPress={confirmEmailChange}
                        loading={emailBusy}
                        disabled={emailCode.length !== 6}
                      />
                    </>
                  )}
                </View>
              ) : null}
            </>
          ) : null}
          <SectionSep />
          <SettingRow
            icon="log-out-outline"
            iconColor={theme.textMuted}
            title={t('account.logoutAll')}
            subtitle={loggingOutAll ? t('account.loggingOut') : undefined}
            onPress={() => setConfirmLogoutAll(true)}
          />
        </SectionCard>

        {/* Actions */}
        <GroupTitle>{t('account.groupManage')}</GroupTitle>
        <SectionCard delay={200}>
          {!canPurchaseInApp(Platform.OS, DISTRIBUTION) ? (
            <>
              <SettingRow
                icon="ribbon-outline"
                iconColor={theme.warning}
                title={t('account.subscriptionTitle')}
                subtitle={t('account.subscriptionSubtitle')}
                onPress={() => router.push('/pro')}
              />
              <SectionSep />
            </>
          ) : !isPro ? (
            <>
              <SettingRow
                icon="diamond-outline"
                iconColor={theme.warning}
                title={t('account.goProTitle')}
                subtitle={t('account.goProSubtitle')}
                onPress={() => router.push('/pro')}
              />
              <SectionSep />
            </>
          ) : (
            <>
              <SettingRow
                icon="swap-vertical-outline"
                iconColor={theme.warning}
                title={t('account.changePlanTitle')}
                subtitle={t('account.changePlanSubtitle')}
                onPress={() => router.push('/pro')}
              />
              <SectionSep />
            </>
          )}
          {me?.user.role === 'OWNER' || me?.user.role === 'ADMIN' ? (
            <>
              <SettingRow
                icon="people-outline"
                iconColor={theme.primary}
                title={t('verifiers.title')}
                subtitle={t('verifiers.intro')}
                onPress={() => router.push('/vendeurs')}
              />
              <SectionSep />
              <SettingRow
                icon="git-network-outline"
                iconColor={theme.primary}
                title={t('routerLinks.title')}
                subtitle={t('routerLinks.menuSubtitle')}
                onPress={() => router.push('/router-links')}
              />
              <SectionSep />
              {/* Phase pilote : la vente en ligne n'est proposée qu'aux comptes ivoiriens (le serveur l'impose). */}
              {me?.tenant.country === "Côte d'Ivoire" ? (
                <>
                  <SettingRow
                    icon="phone-portrait-outline"
                    iconColor={theme.primary}
                    title={t('onlineSales.title')}
                    subtitle={t('onlineSales.menuSubtitle')}
                    onPress={() => router.push('/online-sales')}
                  />
                  <SectionSep />
                </>
              ) : null}
            </>
          ) : null}
          <SettingRow
            icon="chatbubble-ellipses-outline"
            iconColor={theme.primary}
            title={t('account.supportTitle')}
            subtitle={t('account.supportSubtitle')}
            onPress={() => router.push('/support')}
          />
          {usesApkReleases(Platform.OS, DISTRIBUTION) ? (
            <>
              <SectionSep />
              <SettingRow
                icon="download-outline"
                iconColor={theme.primary}
                title={t('account.appDownloadTitle')}
                subtitle={t('account.appDownloadSubtitle')}
                onPress={() => router.push('/app-download')}
              />
            </>
          ) : null}
          {revokeMsg && !editingRevoke ? (
            <View style={{ paddingHorizontal: 14, paddingBottom: 10 }}>
              <Banner tone={revokeMsg.tone}>{revokeMsg.text}</Banner>
            </View>
          ) : null}
          {canRevokeRemoteAccess ? (
            <>
              <SectionSep />
              <SettingRow
                icon="git-network-outline"
                iconColor={theme.warning}
                title={t('legal.remoteAuthTitle')}
                subtitle={t('legal.remoteAuthSubtitle')}
                onPress={() => setEditingRevoke((v) => !v)}
              />
              {editingRevoke ? (
                <View style={{ gap: 10, padding: 14, paddingTop: 0 }}>
                  {revokeMsg ? <Banner tone={revokeMsg.tone}>{revokeMsg.text}</Banner> : null}
                  <Banner tone="warning">{t('legal.remoteRevokeWarning')}</Banner>
                  <Button
                    title={t('legal.remoteRevokeConfirm')}
                    variant="danger"
                    onPress={revokeRemoteAccess}
                    loading={revokeBusy}
                  />
                </View>
              ) : null}
            </>
          ) : null}
          {me?.user.role === 'SUPER_ADMIN' ? (
            <>
              <SectionSep />
              <SettingRow
                icon="shield-checkmark-outline"
                iconColor={theme.success}
                title={t('account.adminTitle')}
                subtitle={t('account.adminSubtitle')}
                onPress={() => router.push('/admin')}
              />
            </>
          ) : null}
        </SectionCard>

        {/* Danger zone */}
        <GroupTitle>{t('account.groupDanger')}</GroupTitle>
        <SectionCard delay={250}>
          <SettingRow
            icon="trash-outline"
            iconColor={theme.danger}
            title={t('account.deleteAccount')}
            subtitle={t('account.deleteAccountSubtitle')}
            danger
            onPress={() => setEditingDelete((v) => !v)}
          />
          {editingDelete ? (
            <View style={{ gap: 10, padding: 14, paddingTop: 0 }}>
              {deleteMsg ? <Banner tone={deleteMsg.tone}>{deleteMsg.text}</Banner> : null}
              {deleteEmailUnverified ? (
                <Banner tone="warning">
                  <Text style={{ color: theme.warning, marginBottom: 8 }}>{t('emailVerification.required')}</Text>
                  <Button
                    title={t('emailVerification.action')}
                    onPress={() =>
                      router.push({
                        pathname: '/verify-email',
                        params: { email: me?.user.email ?? '' },
                      })
                    }
                  />
                </Banner>
              ) : null}
              {deleteProofAwaitingTotp ? (
                <>
                  <Field
                    label={t('account.mfaCode')}
                    value={deleteTotp}
                    onChangeText={(v) => setDeleteTotp(v.replace(/\D/g, '').slice(0, 6))}
                    keyboardType="number-pad"
                    placeholder="000000"
                  />
                  <Button
                    title={t('account.deleteConfirm')}
                    variant="danger"
                    onPress={() => void deleteAccountWith(async () => deleteProofAwaitingTotp)}
                    loading={deleteBusy}
                    disabled={deleteTotp.length !== 6}
                  />
                </>
              ) : me?.user.hasPassword ? (
                <>
                  <Field
                    label={t('account.confirmPassword')}
                    value={deletePassword}
                    onChangeText={setDeletePassword}
                    secureTextEntry
                  />
                  <Button
                    title={t('account.deleteConfirm')}
                    variant="danger"
                    onPress={() => void deleteAccountWith(async () => ({ password: deletePassword }))}
                    loading={deleteBusy}
                    disabled={deletePassword.length < 1}
                  />
                </>
              ) : googleAuthAvailable || appleReauthAvailable ? (
                <>
                  <Text style={{ color: theme.textMuted, fontSize: 12 }}>{t('account.deleteReauthHint')}</Text>
                  {googleAuthAvailable ? (
                    <Button
                      title={t('account.deleteWithGoogle')}
                      variant="danger"
                      onPress={() => setConfirmDeleteWith('google')}
                      loading={deleteBusy}
                    />
                  ) : null}
                  {appleReauthAvailable ? (
                    <Button
                      title={t('account.deleteWithApple')}
                      variant="danger"
                      onPress={() => setConfirmDeleteWith('apple')}
                      loading={deleteBusy}
                    />
                  ) : null}
                </>
              ) : (
                <Banner tone="danger">{t('account.deleteSetPasswordFirst')}</Banner>
              )}
            </View>
          ) : null}
        </SectionCard>

        {/* Footer */}
        <View style={{ gap: 8, alignItems: 'center', paddingTop: 8 }}>
          <View style={{ flexDirection: 'row', gap: 16 }}>
            <Press onPress={() => Linking.openURL('https://api.mikrolan.net/api/legal/terms')}>
              <Text style={{ color: theme.primary, fontSize: 11 }}>{t('common.cgu')}</Text>
            </Press>
            <Press onPress={() => Linking.openURL('https://api.mikrolan.net/api/legal/privacy')}>
              <Text style={{ color: theme.primary, fontSize: 11 }}>{t('common.privacyPolicy')}</Text>
            </Press>
          </View>
          <Mono style={{ color: withAlpha(theme.textMuted, 0.5), fontSize: 11 }}>MikroLan v{version}</Mono>
        </View>
      </ScrollView>
      <BottomNav active="account" />

      <ConfirmDialog
        visible={confirmLogoutAll}
        icon="log-out-outline"
        title={t('account.logoutAllConfirmTitle')}
        message={t('account.logoutAllConfirmMessage')}
        confirmLabel={t('account.logoutAll')}
        cancelLabel={t('common.cancel')}
        busy={loggingOutAll}
        onConfirm={logoutAllSessions}
        onCancel={() => setConfirmLogoutAll(false)}
      />
      <ConfirmDialog
        visible={confirmDeleteWith !== null}
        icon="trash-outline"
        title={t('account.deleteConfirmTitle')}
        message={t('account.deleteConfirmMessage')}
        confirmLabel={confirmDeleteWith === 'apple' ? t('account.deleteWithApple') : t('account.deleteWithGoogle')}
        cancelLabel={t('common.cancel')}
        focusCancel
        onConfirm={deleteWithProvider}
        onCancel={() => setConfirmDeleteWith(null)}
      />
    </View>
  );
}
