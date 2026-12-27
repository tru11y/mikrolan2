export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { reportSilent } from '@/src/lib/report';
import { useEffect, useRef, useState } from 'react';
import { Linking, Platform, ScrollView, Switch, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { randomUUID } from 'expo-crypto';
import * as IntentLauncher from 'expo-intent-launcher';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, extractErrorMessage } from '@/src/lib/api';
import { deleteLocalCredentials, getLocalCredentials } from '@/src/lib/router-credentials';
import { withApi } from '@/src/services/mikrotik-lan/MikroTikApiClient';
import { forgetRouterIdentity, resolveVerifiedLanRoute } from '@/src/lib/lanRouting';
import { createVoucherIdempotencyRepo, type KeyValueStorage } from '@/src/lib/voucherIdempotency';
import { useActiveRouter } from '@/src/providers/active-router-provider';
import { useAuth } from '@/src/providers/auth-provider';
import {
  ActionSheet,
  type ActionSheetAction,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Field,
  icon as iconScale,
  Label,
  Press,
  radius,
  Row,
  space,
  type as typeScale,
  weight,
  withAlpha,
  type IoniconName,
} from '@/src/components/ui';
import { groupRouterSettings, type RouterSettingsSectionKey } from '@/src/lib/routerSettingsSections';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';

const MIKROTIK_APP_STORE_URL = 'https://apps.apple.com/app/mikrotik/id1323064830';

type Item = {
  id: string;
  title: string;
  subtitle: string;
  icon: IoniconName;
  color: string;
  danger?: boolean;
  onPress: () => void;
};

// Only attempt LAN when the router's host is on the current Wi-Fi subnet —
// otherwise the pinned TCP socket hard-crashes the app (see router/[id].tsx),
// and WebFig/SSH/Winbox would silently target an unreachable LAN IP.
async function resolveAccessMode(routerId: string) {
  // `onLan` = identité du MikroTik joint vérifiée pour CE routerId (jamais un simple sous-réseau commun).
  const route = await resolveVerifiedLanRoute(routerId);
  return { onLan: route.state === 'VERIFIED', creds: route.creds };
}

// Le routeur est déjà supprimé côté serveur : un échec ici ne doit pas bloquer la sortie de l'écran.
async function purgeRouterLocalData(routerId: string): Promise<void> {
  const voucherIntentions = createVoucherIdempotencyRepo(AsyncStorage as unknown as KeyValueStorage, randomUUID);
  await Promise.all([
    forgetRouterIdentity(routerId).catch((e) => reportSilent('router-settings.forget-identity', e, { routerId })),
    voucherIntentions
      .forgetRouter(routerId)
      .catch((e) => reportSilent('router-settings.forget-vouchers', e, { routerId })),
  ]);
}

/** Pastille d'icône des lignes de réglage — un seul rendu pour toutes. */
function RowIcon({ name, color }: { name: IoniconName; color: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        width: 40,
        height: 40,
        borderRadius: radius.md,
        backgroundColor: theme.surfaceAlt,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Ionicons name={name} size={iconScale.md} color={color} />
    </View>
  );
}

function SectionLabel({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text
      style={{
        color: theme.textMuted,
        fontSize: typeScale.caption,
        fontWeight: weight.bold,
        letterSpacing: 0.6,
        textTransform: 'uppercase',
        marginBottom: space.sm,
      }}
    >
      {children}
    </Text>
  );
}

function SettingsRow({ item, first }: { item: Item; first: boolean }) {
  const theme = useTheme();
  return (
    <Press accessibilityRole="button" accessibilityLabel={item.title} onPress={item.onPress}>
      <Row
        style={{
          gap: space.sm,
          paddingHorizontal: space.lg,
          paddingVertical: space.md,
          minHeight: 64,
          borderTopWidth: first ? 0 : 1,
          borderTopColor: theme.border,
        }}
      >
        <RowIcon name={item.icon} color={item.color} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text
            style={{
              color: item.danger ? theme.danger : theme.text,
              fontSize: typeScale.body,
              fontWeight: weight.bold,
            }}
          >
            {item.title}
          </Text>
          <Text style={{ color: theme.textMuted, fontSize: typeScale.caption }}>{item.subtitle}</Text>
        </View>
        <View style={{ width: iconScale.md, alignItems: 'center' }}>
          <Ionicons name="chevron-forward" size={iconScale.md} color={theme.textMuted} />
        </View>
      </Row>
    </Press>
  );
}

const SECTION_LABEL_KEY: Record<RouterSettingsSectionKey, string> = {
  hotspot: 'routerSettings.sectionHotspot',
  remote: 'routerSettings.sectionRemote',
  sensitive: 'routerSettings.sectionSensitive',
};

export default function RouterSettingsScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const navHeight = useBottomNavHeight();
  const { routerId } = useLocalSearchParams<{ routerId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const { clearActiveRouter } = useActiveRouter();
  const { hasRemote } = useAuth();
  const [rebootOpen, setRebootOpen] = useState(false);
  const [sheet, setSheet] = useState<{
    icon: IoniconName;
    title: string;
    message?: string;
    mono?: boolean;
    actions: ActionSheetAction[];
  } | null>(null);
  const closeSheet = () => setSheet(null);
  const [rebootBusy, setRebootBusy] = useState(false);
  const [rebootResult, setRebootResult] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const routerQuery = useQuery({
    queryKey: ['router', routerId],
    queryFn: () => api.routers.get(routerId),
    enabled: Boolean(routerId),
  });

  const remoteQuery = useQuery({
    queryKey: ['router-remote', routerId],
    queryFn: () => api.routers.remoteStatus(routerId),
    enabled: Boolean(routerId) && hasRemote,
  });

  // Les ports WebFig/SSH/Winbox du VPS ne sont ouverts que sur demande, pour
  // l'IP de ce téléphone et quelques minutes : on ouvre juste avant d'utiliser.
  async function openRemoteAccess() {
    try {
      const res = await api.routers.openRemoteAccess(routerId);
      void remoteQuery.refetch();
      return res.accessUrls;
    } catch {
      setSheet({
        icon: 'alert-circle-outline',
        title: 'WebFig / SSH / Winbox',
        message: t('routerSettings.remoteOpenFailed'),
        actions: [{ label: t('common.close'), variant: 'cancel', onPress: closeSheet }],
      });
      return undefined;
    }
  }

  const [alias, setAlias] = useState('');
  const [pushEnabled, setPushEnabled] = useState(true);
  const [aliasBusy, setAliasBusy] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initedRouterRef = useRef<string | null>(null);
  useEffect(() => {
    if (!routerQuery.data) return;
    if (initedRouterRef.current === routerId) return;
    initedRouterRef.current = routerId;
    setAlias(routerQuery.data.alias ?? '');
    setPushEnabled(routerQuery.data.pushNotifications);
  }, [routerQuery.data, routerId]);

  async function togglePush(value: boolean) {
    if (!routerId) return;
    setPushEnabled(value);
    try {
      await api.routers.update(routerId, { pushNotifications: value });
      await qc.invalidateQueries({ queryKey: ['router', routerId] });
    } catch (e) {
      reportSilent('router-settings.push-toggle', e, { routerId });
      setPushEnabled(!value);
    }
  }

  async function saveAlias() {
    if (!routerId) return;
    setAliasBusy(true);
    setError(null);
    try {
      await api.routers.update(routerId, { alias: alias.trim() || null });
      await qc.invalidateQueries({ queryKey: ['router', routerId] });
      await qc.invalidateQueries({ queryKey: ['routers'] });
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setAliasBusy(false);
    }
  }

  async function removeRouter() {
    if (!routerId) return;
    setRemoveBusy(true);
    setError(null);
    try {
      await api.routers.remove(routerId);
      await deleteLocalCredentials(routerId);
      await purgeRouterLocalData(routerId);
      await clearActiveRouter();
      await qc.invalidateQueries({ queryKey: ['routers'] });
      setRemoveOpen(false);
      router.dismissTo('/(tabs)/routeurs');
    } catch (e) {
      setError(extractErrorMessage(e));
      setRemoveBusy(false);
      setRemoveOpen(false);
    }
  }

  const go = (pathname: string) => router.push({ pathname, params: { routerId } });
  async function rebootRouter() {
    if (!routerId) return;
    setRebootBusy(true);
    setRebootResult(null);

    // 1) LAN first: works offline on the router's Wi-Fi, only when on-subnet.
    const { onLan, creds } = await resolveAccessMode(routerId);
    if (creds && onLan) {
      try {
        await withApi(creds, (c) => c.reboot());
        setRebootResult({
          tone: 'success',
          text: t('routerSettings.rebootSuccess'),
        });
        return;
      } catch (e) {
        setRebootResult({ tone: 'danger', text: extractErrorMessage(e) });
        return;
      } finally {
        setRebootBusy(false);
      }
    }

    // 2) Remote fallback (PRO tunnel).
    if (remoteQuery.data?.status === 'ACTIVE') {
      try {
        await api.routers.rebootRemote(routerId);
        setRebootResult({
          tone: 'success',
          text: t('routerSettings.rebootSuccess'),
        });
      } catch (e) {
        setRebootResult({ tone: 'danger', text: extractErrorMessage(e) });
      } finally {
        setRebootBusy(false);
      }
      return;
    }

    setRebootBusy(false);
    setRebootResult({
      tone: 'danger',
      text: t('routerSettings.routerUnreachable'),
    });
  }

  const items: Item[] = [
    {
      id: 'lan_credentials',
      title: t('routerSettings.lanCredentials'),
      subtitle: t('routerSettings.lanCredentialsSubtitle'),
      icon: 'key-outline',
      color: theme.primaryMuted,
      onPress: () => go('/router-credentials'),
    },
    {
      id: 'anti_tethering',
      title: t('routerSettings.blockSharing'),
      subtitle: t('routerSettings.blockSharingSubtitle'),
      icon: 'share-social-outline',
      color: theme.warning,
      onPress: () => go('/internet-sharing'),
    },
    {
      id: 'dns_name',
      title: t('routerSettings.loginPage'),
      subtitle: t('routerSettings.loginPageSubtitle'),
      icon: 'globe-outline',
      color: theme.primaryMuted,
      onPress: () => go('/login-page'),
    },
    {
      id: 'ip_bindings',
      title: t('routerSettings.authorizedDevices'),
      subtitle: t('routerSettings.authorizedDevicesSubtitle'),
      icon: 'shield-outline',
      color: theme.primary,
      onPress: () => go('/ip-bindings'),
    },
    {
      id: 'users',
      title: t('routerSettings.usersAndSessions'),
      subtitle: t('routerSettings.usersAndSessionsSubtitle'),
      icon: 'people-outline',
      color: theme.primaryMuted,
      onPress: () => go('/sessions'),
    },
    {
      id: 'ticket_template',
      title: t('routerSettings.ticketSettingsLabel'),
      subtitle: t('routerSettings.ticketSettingsSubtitle'),
      icon: 'receipt-outline',
      color: theme.gold,
      onPress: () => go('/ticket-settings'),
    },
    ...(hasRemote
      ? [
          // WebFig / SSH / Winbox : ALWAYS go through the VPS DNAT URL, never
          // LAN. Matches mikroserver v1 behaviour: the dashboard button just
          // opens `http://<vps>:<port>/`, regardless of network. LAN detection
          // was tried but fails predictably on the router's own hotspot Wi-Fi
          // (captive portal), and it obscures the real infra when it kicks in.
          {
            id: 'webfig',
            title: t('routerSettings.webfig'),
            subtitle: t('routerSettings.webfigSubtitle'),
            icon: 'globe-outline' as IoniconName,
            color: theme.primary,
            onPress: async () => {
              const urls = await openRemoteAccess();
              if (urls === undefined) return;
              if (urls?.webfig) {
                Linking.openURL(urls.webfig.url);
              } else {
                setSheet({
                  icon: 'globe-outline',
                  title: 'WebFig',
                  message: t('routerSettings.remoteNotEnabled'),
                  actions: [{ label: t('common.close'), variant: 'cancel', onPress: closeSheet }],
                });
              }
            },
          },
          {
            id: 'ssh',
            title: t('routerSettings.sshAccess'),
            subtitle: t('routerSettings.sshSubtitle'),
            icon: 'terminal-outline' as IoniconName,
            color: theme.primaryMuted,
            onPress: async () => {
              const urls = await openRemoteAccess();
              if (urls === undefined) return;
              if (!urls?.ssh) {
                setSheet({
                  icon: 'terminal-outline',
                  title: 'SSH',
                  message: t('routerSettings.remoteNotEnabledShort'),
                  actions: [{ label: t('common.close'), variant: 'cancel', onPress: closeSheet }],
                });
                return;
              }
              const { command, host, port } = urls.ssh;
              setSheet({
                icon: 'terminal-outline',
                title: t('routerSettings.sshAccess'),
                message: t('routerSettings.sshSubtitle'),
                actions: [
                  {
                    label: t('common.copy'),
                    onPress: () => {
                      void Clipboard.setStringAsync(command);
                      closeSheet();
                    },
                  },
                  {
                    label: t('common.open'),
                    tone: 'primary',
                    onPress: () => {
                      closeSheet();
                      Linking.openURL(`ssh://admin@${host}:${port}`).catch(() => {
                        setSheet({
                          icon: 'terminal-outline',
                          title: 'SSH',
                          message: t('routerSettings.noSshClient'),
                          actions: [{ label: t('common.close'), variant: 'cancel', onPress: closeSheet }],
                        });
                      });
                    },
                  },
                  { label: t('common.close'), variant: 'cancel', onPress: closeSheet },
                ],
              });
            },
          },
          {
            id: 'winbox',
            title: t('routerSettings.winbox'),
            subtitle: t('routerSettings.winboxSubtitle'),
            icon: 'cube-outline' as IoniconName,
            color: theme.gold,
            onPress: async () => {
              const urls = await openRemoteAccess();
              if (urls === undefined) return;
              if (!urls?.winbox) {
                setSheet({
                  icon: 'cube-outline',
                  title: 'Winbox',
                  message: t('routerSettings.remoteNotEnabledShort'),
                  actions: [{ label: t('common.close'), variant: 'cancel', onPress: closeSheet }],
                });
                return;
              }
              const { address, host, port } = urls.winbox;
              setSheet({
                icon: 'cube-outline',
                title: t('routerSettings.winbox'),
                message: t('routerSettings.winboxSubtitle'),
                actions: [
                  {
                    label: t('common.copy'),
                    onPress: () => {
                      void Clipboard.setStringAsync(address);
                      closeSheet();
                    },
                  },
                  {
                    label: t('routerSettings.openMikrotikApp'),
                    tone: 'primary',
                    onPress: () => {
                      closeSheet();
                      if (Platform.OS === 'ios') {
                        void Linking.openURL(MIKROTIK_APP_STORE_URL).catch((e) =>
                          reportSilent('router-settings.mikrotik-app-store', e),
                        );
                        return;
                      }
                      const pkg = 'com.mikrotik.android.tikapp';
                      IntentLauncher.startActivityAsync('android.intent.action.MAIN', { packageName: pkg }).catch(
                        () => {
                          Linking.openURL(`market://details?id=${pkg}`).catch(() => {
                            setSheet({
                              icon: 'cube-outline',
                              title: t('routerSettings.winbox'),
                              message: t('routerSettings.mikrotikNotInstalled'),
                              actions: [{ label: t('common.close'), variant: 'cancel', onPress: closeSheet }],
                            });
                          });
                        },
                      );
                    },
                  },
                  { label: t('common.close'), variant: 'cancel', onPress: closeSheet },
                ],
              });
            },
          },
        ]
      : []),
    {
      id: 'reboot',
      title: t('routerSettings.rebootRouter'),
      subtitle: t('routerSettings.rebootSubtitle'),
      icon: 'refresh-outline',
      color: theme.danger,
      danger: true,
      onPress: () => setRebootOpen(true),
    },
  ];

  const sections = groupRouterSettings(items);
  const routerName = routerQuery.data?.alias || routerQuery.data?.identity || '';

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('routerSettings.screenTitle')} back />
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: navHeight }}>
        {error ? <Banner tone="danger">{error}</Banner> : null}

        {/* D'abord : de quel routeur parle-t-on, et comment il s'appelle. */}
        <View>
          <SectionLabel>{t('routerSettings.sectionRouter')}</SectionLabel>
          <Card>
            {routerName ? (
              <Row style={{ gap: space.sm, justifyContent: 'flex-start' }}>
                <RowIcon name="hardware-chip-outline" color={theme.primary} />
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <Text
                    numberOfLines={1}
                    style={{ color: theme.text, fontSize: typeScale.bodyLg, fontWeight: weight.bold }}
                  >
                    {routerName}
                  </Text>
                  {routerQuery.data?.identity ? (
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.textMuted, fontSize: typeScale.caption, fontFamily: theme.mono }}
                    >
                      {routerQuery.data.identity}
                    </Text>
                  ) : null}
                </View>
              </Row>
            ) : null}
            <Label>{t('routerSettings.alias')}</Label>
            <Field value={alias} onChangeText={setAlias} placeholder={t('routerSettings.routerNamePlaceholder')} />
            <Button title={t('common.save')} onPress={saveAlias} loading={aliasBusy} />

            <Row style={{ gap: space.sm, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: theme.border }}>
              <RowIcon name="notifications-outline" color={theme.primary} />
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text style={{ color: theme.text, fontSize: typeScale.body, fontWeight: weight.bold }}>
                  {t('routerSettings.pushNotifications')}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: typeScale.caption }}>
                  {t('routerSettings.pushSubtitle')}
                </Text>
              </View>
              <Switch
                value={pushEnabled}
                onValueChange={togglePush}
                accessibilityLabel={t('routerSettings.pushNotifications')}
                trackColor={{ false: theme.border, true: theme.primary }}
                thumbColor={theme.onStrong}
              />
            </Row>
          </Card>
        </View>

        {/* Puis les réglages, par nature : le hotspot, les outils techniques,
            et ce qui coupe le service — plus noyé au milieu de la même liste. */}
        {sections.map((section) => (
          <View key={section.key}>
            <SectionLabel>{t(SECTION_LABEL_KEY[section.key])}</SectionLabel>
            <View
              style={{
                backgroundColor: theme.surface,
                borderRadius: radius.xl,
                overflow: 'hidden',
                borderWidth: section.key === 'sensitive' ? 1 : 0,
                borderColor: withAlpha(theme.danger, 0.3),
              }}
            >
              {section.items.map((item, i) => (
                <SettingsRow key={item.id} item={item} first={i === 0} />
              ))}
              {section.key === 'sensitive' ? (
                <View style={{ padding: space.lg, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <Button
                    title={t('routerSettings.deleteRouter')}
                    variant="danger"
                    onPress={() => setRemoveOpen(true)}
                  />
                </View>
              ) : null}
            </View>
          </View>
        ))}
      </ScrollView>

      <ConfirmDialog
        visible={rebootOpen}
        icon="refresh-outline"
        title={t('routerSettings.rebootConfirmTitle')}
        message={t('routerSettings.rebootConfirmMessage')}
        confirmLabel={t('routerSettings.rebootLabel')}
        busy={rebootBusy}
        banner={rebootResult}
        onConfirm={rebootRouter}
        onCancel={() => {
          setRebootOpen(false);
          setRebootResult(null);
        }}
      />

      {/* La suppression était déclenchée par un simple appui : elle détruit le
          routeur et ses identifiants locaux, elle mérite une confirmation. */}
      <ConfirmDialog
        visible={removeOpen}
        icon="trash-outline"
        title={t('routerSettings.deleteConfirmTitle')}
        message={t('routerSettings.deleteConfirmMessage', {
          name: routerQuery.data?.alias || routerQuery.data?.identity || '',
        })}
        confirmLabel={t('common.delete')}
        busy={removeBusy}
        onConfirm={removeRouter}
        onCancel={() => setRemoveOpen(false)}
      />

      <ActionSheet
        visible={sheet != null}
        icon={sheet?.icon ?? 'information-circle-outline'}
        title={sheet?.title ?? ''}
        message={sheet?.message}
        mono={sheet?.mono}
        actions={sheet?.actions ?? []}
        onClose={closeSheet}
      />

      <BottomNav active="index" />
    </View>
  );
}
