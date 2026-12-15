export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useEffect, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { api, type VoucherVerificationResult } from '@/src/lib/api';
import { reportSilent } from '@/src/lib/report';
import { describeError } from '@/src/lib/errors';
import { fmtDateFull } from '@/src/lib/format';
import {
  effectiveState,
  fmtDayTime,
  fmtRemaining,
  remainingMs,
  verdictSpec,
  type VerdictSpec,
} from '@/src/lib/ticketVerification';
import { hasValidityWindow, ticketMetaLine } from '@/src/lib/ticketPresentation';
import {
  Badge,
  Banner,
  Button,
  Card,
  IconChip,
  Label,
  radius,
  Row,
  space,
  type,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { CopyLine } from '@/src/components/tickets/CopyLine';
import { DetailLine, DetailSection } from '@/src/components/tickets/TicketDetails';
import { useTheme } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';

type Verdict = VerdictSpec & { result: VoucherVerificationResult; titleText: string; detailText: string };

function fmtBytes(raw: string): string {
  const n = Number(raw);
  if (n < 1024) return `${n} o`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} Ko`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} Mo`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} Go`;
}

// Masque l'adresse MAC : on garde juste le dernier octet pour confirmer
// l'appareil sans exposer l'identifiant matériel complet au vérificateur.
function maskMac(mac: string): string {
  const parts = mac.split(':');
  if (parts.length < 2) return '••';
  return parts.map((p, i) => (i === parts.length - 1 ? p : '••')).join(':');
}

export default function VerifyTicketScreen() {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const { routerId } = useLocalSearchParams<{ routerId: string }>();
  const navHeight = useBottomNavHeight();

  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  // Compteur local : mis à jour sans aucune requête réseau.
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [openDetails, setOpenDetails] = useState(false);
  const [openSession, setOpenSession] = useState(false);

  async function verify() {
    const wanted = code.trim();
    if (!wanted) return;
    setBusy(true);
    setError(null);
    setVerdict(null);
    setOpenDetails(false);
    setOpenSession(false);
    try {
      const result = await api.vouchers.verify(wanted, undefined, routerId);
      const spec = verdictSpec(result.state);
      const serverMs = Date.parse(result.serverNow);
      setClockOffsetMs(Number.isNaN(serverMs) ? 0 : serverMs - Date.now());
      setNowMs(Date.now());
      setVerdict({
        ...spec,
        titleText: t(`verifyTicket.${spec.title}`),
        detailText: t(`verifyTicket.${spec.detail}`),
        result,
      });
    } catch (e) {
      const described = describeError(e);
      if (described.status === 401 || described.status === 404) {
        setVerdict({
          tone: 'invalid',
          icon: 'ban-outline',
          title: 'states.UNAVAILABLE',
          detail: 'stateDetails.UNAVAILABLE',
          titleText: t('verifyTicket.unknown'),
          detailText: t('verifyTicket.unknownDetail'),
          result: null as never,
        });
      } else {
        reportSilent('verify-ticket.verify', e, { routerId });
        setError(described.message);
      }
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!verdict?.result) return;
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [verdict]);

  const toneColor: Record<Verdict['tone'], string> = {
    valid: theme.success,
    used: theme.warning,
    invalid: theme.danger,
  };
  const r = verdict?.result;
  const remaining = r
    ? remainingMs({ expiresAt: r.expiresAt, durationSeconds: r.durationSeconds, nowMs, clockOffsetMs })
    : 0;
  const eff = r ? effectiveState(r.state, r.usedAt, remaining) : null;
  const shown: Verdict | null =
    verdict && r && eff && eff !== r.state
      ? {
          ...verdictSpec(eff),
          result: r,
          titleText: t(`verifyTicket.${verdictSpec(eff).title}`),
          detailText: t(`verifyTicket.${verdictSpec(eff).detail}`),
        }
      : verdict;
  const accent = shown ? toneColor[shown.tone] : theme.primary;
  const s = r?.session;
  const expired = remaining <= 0 && Boolean(r?.expiresAt);
  const sessionStatusLabel =
    s?.status === 'ACTIVE'
      ? t('verifyTicket.statusActive')
      : s?.status === 'TERMINATED'
        ? t('verifyTicket.statusTerminated')
        : t('verifyTicket.statusExpired');

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('verifyTicket.title')} back />
      <ScrollView
        contentContainerStyle={{
          gap: space.lg,
          padding: space.lg,
          paddingBottom: navHeight,
        }}
        keyboardShouldPersistTaps="handled"
      >
        <Card style={{ gap: space.md }}>
          <Label>{t('verifyTicket.codeLabel')}</Label>
          <View
            style={{
              backgroundColor: theme.surfaceAlt,
              borderRadius: radius.md,
              paddingHorizontal: space.md,
              justifyContent: 'center',
              minHeight: 48,
            }}
          >
            <TextInput
              value={code}
              onChangeText={(v) => {
                setCode(v.replace(/\s/g, ''));
                setVerdict(null);
              }}
              onSubmitEditing={verify}
              returnKeyType="search"
              autoCapitalize="characters"
              autoCorrect={false}
              placeholder={t('verifyTicket.codePlaceholder')}
              placeholderTextColor={theme.textMuted}
              accessibilityLabel={t('verifyTicket.codeInputA11y')}
              style={{
                color: theme.text,
                fontFamily: theme.mono,
                fontSize: type.bodyLg,
                paddingVertical: space.md,
                letterSpacing: 1,
              }}
            />
          </View>
          <Button title={t('verifyTicket.verify')} onPress={verify} loading={busy} disabled={!code.trim()} />
          {shown ? null : (
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{t('verifyTicket.subtitle')}</Text>
          )}
        </Card>

        {error ? <Banner tone="danger">{error}</Banner> : null}

        {shown ? (
          <Card style={{ gap: space.md, borderWidth: 1, borderColor: withAlpha(accent, 0.5) }}>
            {/* Le verdict d'abord : c'est la seule chose qu'un vendeur doit lire pour décider. */}
            <Row style={{ gap: space.md, justifyContent: 'flex-start' }}>
              <IconChip name={shown.icon} color={accent} size="lg" outlined />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: accent, fontSize: type.h2, fontWeight: weight.bold }}>{shown.titleText}</Text>
                <Text style={{ color: theme.textMuted, fontSize: type.caption, marginTop: 2 }}>{shown.detailText}</Text>
              </View>
            </Row>

            {r && eff && hasValidityWindow(eff) ? (
              <View
                style={{
                  borderRadius: radius.md,
                  backgroundColor: withAlpha(accent, 0.08),
                  padding: space.md,
                  gap: 2,
                }}
              >
                <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                  {r.usedAt ? t('verifyTicket.remaining') : t('verifyTicket.totalDuration')}
                </Text>
                <Text
                  style={{
                    color: expired ? theme.danger : accent,
                    fontSize: type.h1,
                    fontWeight: weight.bold,
                  }}
                >
                  {fmtRemaining(remaining, t('verifyTicket.expiredShort'))}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
                  {r.usedAt && r.expiresAt
                    ? `${t('verifyTicket.expiresAt')} · ${fmtDayTime(r.expiresAt) ?? '—'}`
                    : t('verifyTicket.afterFirstConnection')}
                </Text>
              </View>
            ) : null}

            {r ? (
              <>
                <CopyLine
                  label={t('verifyTicket.code')}
                  value={r.code}
                  accessibilityLabel={t('verifyTicket.copyValue', { label: t('verifyTicket.code') })}
                  strong
                />
                <DetailLine
                  label={t('verifyTicket.plan')}
                  value={ticketMetaLine(
                    { name: r.planName, durationMinutes: r.durationMinutes, priceXof: r.priceXof },
                    i18n.language,
                  )}
                />

                <DetailSection
                  title={t('verifyTicket.details')}
                  hint={t('verifyTicket.toggleHint')}
                  open={openDetails}
                  onToggle={() => setOpenDetails((v) => !v)}
                >
                  {r.routerName ? <DetailLine label={t('verifyTicket.router')} value={r.routerName} /> : null}
                  {fmtDayTime(r.createdAt) ? (
                    <DetailLine label={t('verifyTicket.createdAt')} value={fmtDayTime(r.createdAt) as string} />
                  ) : null}
                  <DetailLine
                    label={t('verifyTicket.firstConnection')}
                    value={fmtDayTime(r.usedAt) ?? t('verifyTicket.neverUsed')}
                  />
                  <Row style={{ gap: space.md, minHeight: 24 }}>
                    <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                      {t('verifyTicket.provisioning')}
                    </Text>
                    <Badge
                      label={r.provisioned ? t('verifyTicket.provisioned') : t('verifyTicket.notProvisioned')}
                      tone={r.provisioned ? 'success' : 'warning'}
                    />
                  </Row>
                  {r.source === 'LEGACY' ? (
                    <DetailLine
                      label={t('verifyTicket.source')}
                      value={t('verifyTicket.sourceLegacy')}
                      color={theme.warning}
                    />
                  ) : null}
                </DetailSection>
              </>
            ) : null}

            {s ? (
              <DetailSection
                title={t('verifyTicket.session')}
                hint={t('verifyTicket.toggleHint')}
                open={openSession}
                onToggle={() => setOpenSession((v) => !v)}
              >
                <DetailLine
                  label={t('verifyTicket.state')}
                  value={sessionStatusLabel}
                  color={s.status === 'ACTIVE' ? theme.success : theme.textMuted}
                />
                <DetailLine label={t('verifyTicket.start')} value={fmtDateFull(s.startedAt)} />
                {s.terminatedAt ? (
                  <DetailLine label={t('verifyTicket.end')} value={fmtDateFull(s.terminatedAt)} />
                ) : null}
                {s.lastSeenAt ? (
                  <DetailLine label={t('verifyTicket.lastActivity')} value={fmtDateFull(s.lastSeenAt)} />
                ) : null}
                <DetailLine label={t('verifyTicket.downloaded')} value={fmtBytes(s.bytesIn)} />
                <DetailLine label={t('verifyTicket.uploaded')} value={fmtBytes(s.bytesOut)} />
                {s.macAddress ? <DetailLine label={t('verifyTicket.mac')} value={maskMac(s.macAddress)} /> : null}
              </DetailSection>
            ) : null}
          </Card>
        ) : null}
      </ScrollView>
      <BottomNav active="tickets" />
    </View>
  );
}
