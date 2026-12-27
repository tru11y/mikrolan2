export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Linking, Platform, ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, extractErrorMessage } from '@/src/lib/api';
import { describeError } from '@/src/lib/errors';
import { withApi, LanAuthFailedError, LanUnreachableError } from '@/src/services/mikrotik-lan/MikroTikApiClient';
import { scanLan } from '@/src/services/mikrotik-lan/lanScan';
import { saveLocalCredentials } from '@/src/lib/router-credentials';
import { useAuth } from '@/src/providers/auth-provider';
import {
  Banner,
  Button,
  Card,
  Field,
  icon,
  Mono,
  NumberField,
  Press,
  radius,
  Row,
  Screen,
  space,
  type as typeScale,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { AppHeader } from '@/src/components/AppHeader';

type TestState =
  { kind: 'idle' } | { kind: 'testing' } | { kind: 'ok'; identity: string } | { kind: 'error'; message: string };

type ScanState =
  | { kind: 'idle' }
  | { kind: 'scanning'; done: number; total: number }
  | {
      kind: 'done';
      ip: string | null;
      gateway: string | null;
      hosts: string[];
    };

/** Rend un nom de routeur unique en le suffixant s'il est déjà pris — le
 *  nom d'usine RouterOS ("MikroTik") est identique sur tous les appareils
 *  non renommés, donc un simple auto-remplissage collisionne dès le 2e. */
function dedupeIdentity(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}-${i}`)) i += 1;
  return `${base}-${i}`;
}

/**
 * Ajouter un routeur est une suite de trois gestes, pas un formulaire plat :
 * le trouver sur le réseau, s'y connecter, le nommer. Chaque étape est annoncée
 * par son rang, et l'étape franchie porte une coche.
 */
function Step({
  index,
  title,
  hint,
  done,
  children,
}: {
  index: number;
  title: string;
  hint?: string;
  done?: boolean;
  children: ReactNode;
}) {
  const theme = useTheme();
  const accent = done ? theme.success : theme.primary;
  return (
    <Card>
      <Row style={{ justifyContent: 'flex-start', gap: space.md, alignItems: 'flex-start' }}>
        <View
          style={{
            width: 28,
            height: 28,
            borderRadius: radius.sm,
            backgroundColor: withAlpha(accent, 0.13),
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {done ? (
            <Ionicons name="checkmark" size={icon.sm} color={accent} />
          ) : (
            <Text style={{ color: accent, fontSize: typeScale.caption, fontWeight: weight.heavy }}>{index}</Text>
          )}
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.text, fontSize: typeScale.bodyLg, fontWeight: weight.bold }}>{title}</Text>
          {hint ? (
            <Text style={{ color: theme.textMuted, fontSize: typeScale.caption, marginTop: 2 }}>{hint}</Text>
          ) : null}
        </View>
      </Row>
      {children}
    </Card>
  );
}

export default function AddRouterScreen() {
  const { hasRemote, me } = useAuth();
  const theme = useTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const qc = useQueryClient();
  const existingRouters = useQuery({
    queryKey: ['routers'],
    queryFn: api.routers.list,
  });
  const takenIdentities = new Set((existingRouters.data ?? []).map((r) => r.identity));
  const [address, setAddress] = useState('');
  const [port, setPort] = useState('8728');
  const [identity, setIdentity] = useState('');
  const [alias, setAlias] = useState('');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [test, setTest] = useState<TestState>({ kind: 'idle' });
  const [scan, setScan] = useState<ScanState>({ kind: 'idle' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailUnverified, setEmailUnverified] = useState(false);
  const [identityNote, setIdentityNote] = useState<string | null>(null);

  const portNum = Number.parseInt(port, 10) || 8728;

  // Modifier l'adresse ou les identifiants invalide le test précédent : sinon l'étape 2
  // resterait cochée « validée » avec des identifiants jamais testés.
  function resetTest() {
    setTest((prev) => (prev.kind === 'idle' ? prev : { kind: 'idle' }));
  }

  async function runScan() {
    setError(null);
    setScan({ kind: 'scanning', done: 0, total: 255 });
    try {
      const res = await scanLan(portNum, (done, total) => setScan({ kind: 'scanning', done, total }));
      setScan({
        kind: 'done',
        ip: res.ip,
        gateway: res.gateway,
        hosts: res.hosts,
      });
      if (res.gateway && !address) setAddress(res.gateway);
    } catch (e) {
      setScan({ kind: 'idle' });
      setError(extractErrorMessage(e));
    }
  }

  async function testLocal() {
    setError(null);
    if (scan.kind === 'scanning') setScan({ kind: 'idle' });
    if (!address.trim()) {
      setTest({ kind: 'error', message: t('addRouter.addressRequired') });
      return;
    }
    setTest({ kind: 'testing' });
    try {
      const res = await withApi({ host: address.trim(), port: portNum, username, password }, (c) => c.systemIdentity());
      setTest({ kind: 'ok', identity: res.name });
      if (!identity) {
        const suggested = dedupeIdentity(res.name, takenIdentities);
        setIdentity(suggested);
        if (suggested !== res.name) {
          setIdentityNote(t('addRouter.nameAdapted', { name: res.name }));
        }
      }
    } catch (e) {
      const message =
        e instanceof LanAuthFailedError
          ? t('addRouter.authFailed')
          : e instanceof LanUnreachableError
            ? t('addRouter.unreachable')
            : extractErrorMessage(e);
      setTest({ kind: 'error', message });
    }
  }

  async function save() {
    setError(null);
    setEmailUnverified(false);
    setSaving(true);
    try {
      const isFirstRouter = (existingRouters.data ?? []).length === 0;
      const created = await api.routers.create({
        identity: identity.trim(),
        alias: alias.trim() || undefined,
        localAddress: `${address.trim()}:${portNum}`,
        mode: 'LOCAL',
        // Tenant payant : identifiants chiffrés côté serveur dès la création
        // (source durable, indépendante du téléphone). Gratuit : local uniquement.
        ...(hasRemote && address.trim() && password ? { credentials: { username, password } } : {}),
      });
      if (address.trim() && password) {
        await saveLocalCredentials(created.id, {
          host: address.trim(),
          port: portNum,
          username,
          password,
        });
      }
      await qc.invalidateQueries({ queryKey: ['routers'] });
      if (isFirstRouter) {
        router.replace({
          pathname: '/hotspot-setup',
          params: { routerId: created.id, onboarding: '1' },
        });
      } else {
        router.back();
      }
    } catch (e) {
      if (describeError(e).errorCode === 'EMAIL_NOT_VERIFIED') {
        setEmailUnverified(true);
      } else {
        const status = axios.isAxiosError(e) ? e.response?.status : null;
        setError(status === 409 ? t('addRouter.nameConflict', { name: identity.trim() }) : extractErrorMessage(e));
      }
    } finally {
      setSaving(false);
    }
  }

  const canSave = identity.trim().length >= 2;

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('addRouter.title')} back />
      <Screen>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={{ gap: space.lg }} keyboardShouldPersistTaps="handled">
            {error ? <Banner tone="danger">{error}</Banner> : null}

            <Step
              index={1}
              title={t('addRouter.stepFind')}
              hint={t('addRouter.apiInfo')}
              done={address.trim().length > 0}
            >
              <View style={{ flexDirection: 'row', gap: space.sm + 2 }}>
                <View style={{ flex: 1 }}>
                  <Field
                    label={t('addRouter.address')}
                    placeholder="192.168.88.1"
                    value={address}
                    onChangeText={(v) => {
                      setAddress(v);
                      resetTest();
                    }}
                    autoCapitalize="none"
                    keyboardType="numbers-and-punctuation"
                  />
                </View>
                <View style={{ width: 90 }}>
                  <NumberField
                    label={t('addRouter.port')}
                    placeholder="8728"
                    value={port}
                    onChangeValue={(v) => {
                      setPort(v);
                      resetTest();
                    }}
                    min={1}
                    max={65535}
                  />
                </View>
              </View>

              <Press
                onPress={runScan}
                disabled={scan.kind === 'scanning'}
                accessibilityRole="button"
                accessibilityLabel={t('addRouter.scanRouters')}
              >
                <Row style={{ justifyContent: 'flex-start', gap: space.sm, minHeight: 44 }}>
                  <View style={{ width: icon.sm, alignItems: 'center' }}>
                    <Ionicons name="search" size={icon.sm} color={theme.primaryMuted} />
                  </View>
                  <Text
                    style={{
                      color: theme.primaryMuted,
                      fontSize: typeScale.body,
                      fontWeight: weight.semibold,
                    }}
                  >
                    {scan.kind === 'scanning'
                      ? t('addRouter.scanning', { done: scan.done, total: scan.total })
                      : t('addRouter.scanRouters')}
                  </Text>
                </Row>
              </Press>

              {scan.kind === 'done' ? (
                <Mono style={{ color: theme.textMuted, fontSize: typeScale.caption }}>
                  {scan.ip
                    ? `${t('addRouter.phoneIp', { ip: scan.ip })}${scan.gateway ? ` · ${t('addRouter.gateway', { gateway: scan.gateway })}` : ''}`
                    : t('addRouter.ipUnavailable')}
                </Mono>
              ) : null}
              {scan.kind === 'done' && scan.hosts.length > 0 ? (
                <View style={{ gap: space.xs + 2 }}>
                  {scan.hosts.map((h) => (
                    <Press
                      key={h}
                      accessibilityRole="button"
                      accessibilityLabel={`${h}:${portNum}`}
                      onPress={() => {
                        setAddress(h);
                        setScan({ kind: 'idle' });
                        resetTest();
                      }}
                    >
                      <Row
                        style={{
                          justifyContent: 'flex-start',
                          gap: space.sm,
                          minHeight: 44,
                          paddingHorizontal: space.md,
                          borderRadius: radius.md,
                          backgroundColor: theme.surfaceAlt,
                        }}
                      >
                        <Mono style={{ flex: 1, color: theme.text }}>
                          {h}:{portNum}
                        </Mono>
                        <View style={{ width: icon.sm, alignItems: 'center' }}>
                          <Ionicons name="chevron-forward" size={icon.sm} color={theme.textMuted} />
                        </View>
                      </Row>
                    </Press>
                  ))}
                </View>
              ) : null}
              {scan.kind === 'done' && scan.hosts.length === 0 ? (
                <Banner tone="warning">{t('addRouter.noRouterDetected', { port: portNum })}</Banner>
              ) : null}
              {Platform.OS === 'ios' && scan.kind === 'done' && scan.hosts.length === 0 ? (
                <Press
                  accessibilityRole="button"
                  accessibilityLabel={t('addRouter.iosLocalNetworkHint')}
                  onPress={() => void Linking.openSettings()}
                >
                  <View style={{ minHeight: 44, justifyContent: 'center' }}>
                    <Text style={{ color: theme.primaryMuted, fontSize: typeScale.body }}>
                      {t('addRouter.iosLocalNetworkHint')}
                    </Text>
                  </View>
                </Press>
              ) : null}
            </Step>

            <Step
              index={2}
              title={t('addRouter.stepConnect')}
              hint={t(hasRemote ? 'addRouter.stepConnectHintRemote' : 'addRouter.stepConnectHint')}
              done={test.kind === 'ok'}
            >
              <Field
                label={t('addRouter.routerosUser')}
                value={username}
                onChangeText={(v) => {
                  setUsername(v);
                  resetTest();
                }}
                autoCapitalize="none"
              />
              <Field
                label={t('addRouter.routerosPassword')}
                value={password}
                onChangeText={(v) => {
                  setPassword(v);
                  resetTest();
                }}
                secureTextEntry
              />
              <Button
                title={t('addRouter.testLocal')}
                variant="ghost"
                onPress={testLocal}
                loading={test.kind === 'testing'}
              />
              {test.kind === 'ok' ? (
                <Banner tone="success">{t('addRouter.connected', { identity: test.identity })}</Banner>
              ) : null}
              {test.kind === 'error' ? <Banner tone="danger">{test.message}</Banner> : null}
            </Step>

            <Step index={3} title={t('addRouter.stepName')} done={canSave}>
              <Field
                label={t('addRouter.routerName')}
                placeholder={t('addRouter.namePlaceholder')}
                value={identity}
                onChangeText={(v) => {
                  setIdentity(v);
                  setIdentityNote(null);
                }}
                autoCapitalize="characters"
              />
              {identityNote ? <Banner tone="warning">{identityNote}</Banner> : null}
              <Field
                label={t('addRouter.alias')}
                placeholder={t('addRouter.aliasPlaceholder')}
                value={alias}
                onChangeText={setAlias}
              />
              <Button title={t('addRouter.saveRouter')} onPress={save} loading={saving} disabled={!canSave} />
            </Step>

            {/* Le bouton de vérification vivait dans un <Banner>, qui rend ses
                enfants dans un <Text> : un bouton n'y était pas cliquable. */}
            {emailUnverified ? (
              <Card>
                <Text style={{ color: theme.warning, fontSize: typeScale.body }}>
                  {t('emailVerification.required')}
                </Text>
                <Button
                  title={t('emailVerification.action')}
                  onPress={() =>
                    router.push({
                      pathname: '/verify-email',
                      params: { email: me?.user.email ?? '' },
                    })
                  }
                />
              </Card>
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </Screen>
    </View>
  );
}
