export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as WebBrowser from 'expo-web-browser';
import { useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useNetInfo } from '@react-native-community/netinfo';
import { Banner, Button, Press, SectionTitle, space, Subtitle, Title } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { AppHeader } from '@/src/components/AppHeader';
import { useTunnelSession } from '@/src/hooks/useTunnelSession';
import { minutesRemaining, type LocalEndpoint } from '@/src/services/remote-tunnel/tunnelSession';

const DEFAULT_DURATION_MIN = 15;

/**
 * Accès distant par tunnel WSS 443 (WiFi filtrant).
 * - Android : bascule auto TUNNEL (repli DIRECT manuel via l'écran classique si échec).
 * - WebFig → navigateur externe (expo-web-browser) sur l'URL loopback.
 */
export default function RemoteTunnelScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const { routerId } = useLocalSearchParams<{ routerId: string }>();
  const net = useNetInfo();
  const { state, open, close } = useTunnelSession(routerId);
  const [now, setNow] = useState(Date.now());

  const online = net.isConnected !== false;
  const autoTunnel = Platform.OS === 'android';

  useEffect(() => {
    if (!autoTunnel || !online) return;
    if (state.phase === 'idle') void open(DEFAULT_DURATION_MIN);
  }, [autoTunnel, online, state.phase, open]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const remaining = useMemo(() => minutesRemaining(state, now), [state, now]);

  const webfig = state.endpoints.find((e) => e.name === 'webfig');
  const winbox = state.endpoints.find((e) => e.name === 'winbox');

  const openWebfig = useCallback((ep: LocalEndpoint) => {
    void WebBrowser.openBrowserAsync(ep.url);
  }, []);

  const copyAddress = useCallback((ep: LocalEndpoint) => {
    void Clipboard.setStringAsync(`${ep.host}:${ep.port}`);
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('remoteTunnel.title')} back />
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg }}>
        {!online && <Banner tone="warning">{t('remoteTunnel.offline')}</Banner>}

        {state.phase === 'error' && (
          <Banner tone="danger">{t('remoteTunnel.errorBanner')}</Banner>
        )}
        {state.phase === 'expired' && (
          <Banner tone="warning">{t('remoteTunnel.expiredBanner')}</Banner>
        )}

        <View style={{ gap: space.xs }}>
          <Title>{t('remoteTunnel.statusTitle')}</Title>
          <Subtitle>{phaseLabel(state.phase, t)}</Subtitle>
          {remaining !== null && state.phase === 'ready' && (
            <Text style={{ color: theme.textMuted }}>
              {t('remoteTunnel.remaining', { min: remaining })}
            </Text>
          )}
        </View>

        {(state.phase === 'idle' || state.phase === 'error' || state.phase === 'expired') && (
          <Button title={t('remoteTunnel.openAccess')} onPress={() => void open(DEFAULT_DURATION_MIN)} />
        )}

        {state.phase === 'ready' && (
          <>
            <SectionTitle>{t('remoteTunnel.toolsTitle')}</SectionTitle>

            <ServiceCard
              title={t('remoteTunnel.webfigTitle')}
              subtitle={webfig ? t('remoteTunnel.webfigReady') : t('remoteTunnel.linking')}
              actionLabel={t('remoteTunnel.openInBrowser')}
              disabled={!webfig}
              onPress={() => webfig && openWebfig(webfig)}
            />

            {winbox && (
              <ServiceCard
                title={t('remoteTunnel.winboxTitle')}
                subtitle={`${winbox.host}:${winbox.port}`}
                actionLabel={t('remoteTunnel.copyAddress')}
                instruction={t('remoteTunnel.winboxInstruction')}
                onPress={() => copyAddress(winbox)}
              />
            )}

            <Button title={t('remoteTunnel.closeAccess')} variant="danger" onPress={close} />
          </>
        )}
      </ScrollView>
    </View>
  );
}

function ServiceCard({
  title,
  subtitle,
  actionLabel,
  onPress,
  disabled,
  instruction,
}: {
  title: string;
  subtitle: string;
  actionLabel: string;
  onPress: () => void;
  disabled?: boolean;
  instruction?: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ backgroundColor: theme.surface, borderRadius: 16, padding: 16, gap: space.sm }}>
      <Text style={{ color: theme.text, fontSize: 16, fontWeight: '600' }}>{title}</Text>
      <Text style={{ color: theme.textMuted, fontFamily: 'monospace' }}>{subtitle}</Text>
      {instruction && (
        <Text style={{ color: theme.textMuted, fontSize: 13 }}>{instruction}</Text>
      )}
      <Press
        accessibilityLabel={actionLabel}
        onPress={onPress}
        disabled={disabled}
        style={{ opacity: disabled ? 0.5 : 1 }}
      >
        <Text style={{ color: theme.primary, fontWeight: '600' }}>{actionLabel}</Text>
      </Press>
    </View>
  );
}

function phaseLabel(phase: string, t: TFunction): string {
  switch (phase) {
    case 'requesting':
      return t('remoteTunnel.phase.requesting');
    case 'granted':
      return t('remoteTunnel.phase.granted');
    case 'connecting':
      return t('remoteTunnel.phase.connecting');
    case 'ready':
      return t('remoteTunnel.phase.ready');
    case 'closing':
      return t('remoteTunnel.phase.closing');
    case 'closed':
      return t('remoteTunnel.phase.closed');
    case 'expired':
      return t('remoteTunnel.phase.expired');
    case 'error':
      return t('remoteTunnel.phase.error');
    default:
      return t('remoteTunnel.phase.idle');
  }
}
