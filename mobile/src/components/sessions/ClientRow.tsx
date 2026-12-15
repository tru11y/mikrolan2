import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import type { LiveSession } from '@/src/lib/api';
import { fmtDurationHMS, parseRouterOsUptime } from '@/src/lib/format';
import { reportSilent } from '@/src/lib/report';
import { Button, icon, Mono, Press, radius, Row, space, type, weight, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

function fmtBytes(v: number): string {
  const bytes = Number.isFinite(v) ? v : 0;
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} Ko`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} Mo`;
  return `${(bytes / 1024 ** 3).toFixed(2)} Go`;
}

export { fmtBytes };

/** Une valeur technique entière, copiable d'une touche. */
function CopyLine({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  async function copy() {
    try {
      await Clipboard.setStringAsync(value);
    } catch (err) {
      reportSilent('sessions.copy', err, { label });
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }

  return (
    <Press accessibilityRole="button" accessibilityLabel={t('sessions.copyValue', { label })} onPress={copy}>
      <Row style={{ minHeight: 44, gap: space.md }}>
        <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{label}</Text>
        <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-end' }}>
          <Mono style={{ color: theme.text, fontSize: type.caption }}>{value}</Mono>
        </View>
        <Ionicons
          name={copied ? 'checkmark' : 'copy-outline'}
          size={icon.sm}
          color={copied ? theme.success : theme.textMuted}
        />
      </Row>
    </Press>
  );
}

/**
 * Un client connecté. La déconnexion n'apparaît qu'au dépliement : c'est un
 * geste irréversible, il ne doit pas être à une touche de distance dans une liste.
 */
export function ClientRow({
  session,
  bytesIn,
  bytesOut,
  maxTraffic,
  open,
  onToggle,
  onDisconnect,
  last,
}: {
  session: LiveSession;
  bytesIn: number;
  bytesOut: number;
  maxTraffic: number;
  open: boolean;
  onToggle: () => void;
  onDisconnect: () => void;
  last: boolean;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  const total = bytesIn + bytesOut;
  const share = maxTraffic > 0 ? Math.min((total / maxTraffic) * 100, 100) : 0;
  const name = session.user || '—';
  const initials = (session.user ?? '??').substring(0, 2).toUpperCase();
  // Repliée, la ligne ne montre que l'IP : une MAC tronquée n'apprend rien.
  // L'adresse complète et copiable est dans le détail.
  const address = session.ipAddress ?? '';

  return (
    <View
      style={{
        paddingVertical: space.md,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: theme.border,
      }}
    >
      <Press
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityHint={t('sessions.rowHint')}
        selected={open}
        onPress={onToggle}
      >
        <View style={{ gap: space.sm }}>
          <Row style={{ gap: space.md }}>
            <View
              style={{
                width: 36,
                height: 36,
                borderRadius: 18,
                backgroundColor: withAlpha(theme.success, 0.13),
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text style={{ color: theme.success, fontSize: type.caption, fontWeight: weight.bold }}>{initials}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: theme.text, fontSize: type.body, fontWeight: weight.bold }}>
                {name}
              </Text>
              {address ? (
                <Mono numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.caption }}>
                  {address}
                </Mono>
              ) : null}
            </View>
            {session.uptime ? (
              <Mono
                style={{
                  color: theme.textMuted,
                  fontSize: type.caption,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {fmtDurationHMS(parseRouterOsUptime(session.uptime))}
              </Mono>
            ) : null}
            <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={icon.sm} color={theme.textMuted} />
          </Row>

          <View style={{ gap: space.xs }}>
            <View style={{ height: 4, borderRadius: 2, backgroundColor: withAlpha(theme.primary, 0.15) }}>
              <View style={{ height: 4, borderRadius: 2, backgroundColor: theme.primary, width: `${share}%` }} />
            </View>
            <Row style={{ gap: space.sm, justifyContent: 'flex-start' }}>
              <Ionicons name="arrow-down" size={12} color={theme.success} />
              <Mono style={{ color: theme.textMuted, fontSize: type.caption }}>{fmtBytes(bytesIn)}</Mono>
              <Ionicons name="arrow-up" size={12} color={theme.primary} />
              <Mono style={{ color: theme.textMuted, fontSize: type.caption }}>{fmtBytes(bytesOut)}</Mono>
            </Row>
          </View>
        </View>
      </Press>

      {open ? (
        <View style={{ marginTop: space.sm, gap: space.sm }}>
          {session.user ? <CopyLine label={t('sessions.ticketLabel')} value={session.user} /> : null}
          {session.ipAddress ? <CopyLine label={t('sessions.ipLabel')} value={session.ipAddress} /> : null}
          {session.macAddress ? <CopyLine label={t('sessions.macLabel')} value={session.macAddress} /> : null}
          <Button title={t('sessions.disconnect')} variant="danger" onPress={onDisconnect} />
        </View>
      ) : null}
    </View>
  );
}

export const CLIENT_ROW_RADIUS = radius.sm;
