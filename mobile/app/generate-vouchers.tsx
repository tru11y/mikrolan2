export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import axios from 'axios';
import { useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { randomUUID } from 'expo-crypto';
import {
  createVoucherIdempotencyRepo,
  isBlockingServerError,
  parseRetryAfterSeconds,
  reconcileIntentions,
  type BlockAcknowledgement,
  type KeyValueStorage,
} from '@/src/lib/voucherIdempotency';
import { Alert, ScrollView, Share, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Plan, type VoucherItem, type GenerateResult } from '@/src/lib/api';
import { useTranslation } from 'react-i18next';
import { describeError } from '@/src/lib/errors';
import { formatNumber } from '@/src/lib/format';
import { stockByPlan } from '@/src/lib/sellStock';
import { bestSellerId } from '@/src/lib/planHighlight';
import { lanBlockMessageKey, resolveVerifiedLanRoute } from '@/src/lib/lanRouting';
import { PartialPushError, pushVouchersLan } from '@/src/services/mikrotik-lan/hotspotLan';
import { finalGenerationOutcome, shouldPushViaLan } from '@/src/lib/voucherGeneration';
import { reportSilent, swallow } from '@/src/lib/report';
import { TicketCard } from '@/src/components/TicketCard';
import { printTickets, printTicketsDirect } from '@/src/lib/ticketsPdf';
import { LAST_BATCH_KEY, parseLastBatch, serializeLastBatch } from '@/src/lib/lastBatch';
import { Banner, Button, ErrorState, Press, Skeleton, type, useToast, weight, withAlpha } from '@/src/components/ui';
import { useTheme, type ThemeColors } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';

/** Plafond serveur d'un lot de tickets. */
const MAX_QUANTITY = 500;

function FieldLabel({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text
      style={{
        color: theme.textMuted,
        fontSize: 12,
        fontWeight: '600',
        letterSpacing: 0.8,
        textTransform: 'uppercase',
      }}
    >
      {children}
    </Text>
  );
}

function fmtDuration(min: number): string {
  if (min % 1440 === 0) return `${min / 1440}j`;
  if (min % 60 === 0) return `${min / 60}h`;
  return `${min}min`;
}

type OutputFormat = 'screen' | 'pdf';
type TFn = (key: string, opts?: Record<string, unknown>) => string;

function Row({
  label,
  value,
  theme,
  emphasis,
}: {
  label: string;
  value: string;
  theme: ThemeColors;
  emphasis?: boolean;
}) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text style={{ color: theme.textMuted, fontSize: emphasis ? 13 : 12 }}>{label}</Text>
      <Text
        style={{
          color: emphasis ? theme.success : theme.text,
          fontSize: emphasis ? 15 : 13,
          fontWeight: emphasis ? '800' : '600',
        }}
      >
        {value}
      </Text>
    </View>
  );
}

/**
 * Écran de résultat (V2) : remplace le formulaire une fois le lot créé. Le
 * verdict en tête, la valeur, puis les actions immédiates ; le détail des
 * tickets reste un tap volontaire.
 */
function BatchResult({
  theme,
  t,
  lang,
  outcome,
  batchSeq,
  plan,
  routerName,
  quantity,
  pushed,
  total,
  failureMessage,
  warningMessage,
  uncertain,
  showTickets,
  onToggleTickets,
  onPrintPdf,
  onPrintDirect,
  onShare,
  onNewBatch,
  onOpenFiles,
  onUnblock,
  printBusy,
  printDirectBusy,
}: {
  theme: ThemeColors;
  t: TFn;
  lang: string;
  outcome: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED';
  batchSeq: number | null;
  plan: Plan | null;
  routerName: string;
  quantity: number;
  pushed: number;
  total: number;
  failureMessage: string | null;
  warningMessage: string | null;
  uncertain: boolean;
  showTickets: boolean;
  onOpenFiles: () => void;
  onToggleTickets: () => void;
  onPrintPdf: () => void;
  onPrintDirect: () => void;
  onShare: () => void;
  onNewBatch: () => void;
  onUnblock?: () => void;
  printBusy: boolean;
  printDirectBusy: boolean;
}) {
  const failed = outcome === 'FAILED';
  const partial = outcome === 'PARTIAL_SUCCESS';
  const tone = failed ? theme.danger : partial ? theme.warning : theme.success;
  const title = uncertain
    ? t('tickets.generateTimeout')
    : failed
      ? t('tickets.failedTitle')
      : partial
        ? t('tickets.partialTitle', { pushed, total, failed: total - pushed })
        : t('tickets.completedTitle', { count: quantity });
  const sub = [plan?.name, routerName].filter(Boolean).join(' · ');

  return (
    <View style={{ gap: 16 }}>
      <View
        accessibilityLiveRegion="polite"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
          padding: 16,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: tone,
          backgroundColor: withAlpha(tone, 0.12),
        }}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: tone,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Ionicons name={failed ? 'close' : partial ? 'alert' : 'checkmark'} size={26} color={theme.bg} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: theme.text, fontSize: 17, fontWeight: '700' }}>{title}</Text>
          {!failed && sub ? <Text style={{ color: theme.textMuted, fontSize: 14 }}>{sub}</Text> : null}
        </View>
      </View>

      {failed && !uncertain && failureMessage ? (
        <Text style={{ color: theme.textMuted, fontSize: 14, lineHeight: 20 }}>{failureMessage}</Text>
      ) : null}
      {failed && !uncertain && total > 0 ? (
        <Text style={{ color: theme.textMuted, fontSize: 14 }}>
          {t('tickets.availableOfTotal', { available: pushed, total })}
        </Text>
      ) : null}

      {!failed ? (
        <View
          style={{
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.border,
            backgroundColor: theme.surface,
            padding: 16,
            gap: 10,
          }}
        >
          {batchSeq != null ? <Row label={t('tickets.batchLabel', { seq: batchSeq })} value="" theme={theme} /> : null}
          <Row
            label={t('tickets.batchValue')}
            value={`${formatNumber((plan?.priceXof ?? 0) * quantity, lang)} FCFA`}
            theme={theme}
            emphasis
          />
        </View>
      ) : null}

      {!failed && warningMessage ? <Banner tone="warning">{warningMessage}</Banner> : null}

      {failed ? (
        <View style={{ gap: 8 }}>
          <Button title={t('tickets.viewFiles')} onPress={onOpenFiles} />
          <Button title={t('common.close')} variant="ghost" onPress={onNewBatch} />
          {onUnblock ? <Button title={t('tickets.unblockAfterCheck')} variant="ghost" onPress={onUnblock} /> : null}
        </View>
      ) : (
        <>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Button title={t('common.share')} variant="ghost" onPress={onShare} />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                title={t('tickets.printDirect')}
                variant="ghost"
                onPress={onPrintDirect}
                loading={printDirectBusy}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button title={t('tickets.formatPdf')} variant="ghost" onPress={onPrintPdf} loading={printBusy} />
            </View>
          </View>
          <Press
            accessibilityRole="button"
            onPress={onToggleTickets}
            style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ color: theme.primary, fontSize: 15, fontWeight: '600' }}>
              {showTickets ? t('tickets.hideCodes') : t('tickets.viewCodes', { count: quantity })}
            </Text>
          </Press>
        </>
      )}
    </View>
  );
}

export default function GenerateVouchersScreen() {
  const theme = useTheme();
  const { routerId } = useLocalSearchParams<{ routerId: string }>();
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const navHeight = useBottomNavHeight();

  const plansQuery = useQuery({
    queryKey: ['plans', routerId],
    queryFn: () => api.plans.list(routerId),
    enabled: Boolean(routerId),
  });
  const routerQuery = useQuery({
    queryKey: ['router', routerId],
    queryFn: () => api.routers.get(routerId),
    enabled: Boolean(routerId),
  });
  // Stock déjà prêt et meilleure vente : on crée des tickets justement quand
  // un forfait s'épuise, l'information doit être là au moment du choix.
  const batchesQuery = useQuery({
    queryKey: ['batches', routerId],
    queryFn: () => api.routers.listBatches(routerId),
    enabled: Boolean(routerId),
  });
  const salesQuery = useQuery({
    queryKey: ['analytics', 'overview', 'last30days', undefined, undefined, routerId],
    queryFn: () => api.analytics.overview({ period: 'last30days', routerId }),
    enabled: Boolean(routerId),
  });
  const [planId, setPlanId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [outputFormat, setOutputFormat] = useState<OutputFormat>('screen');
  const [busy, setBusy] = useState(false);
  const [justGenerated, setJustGenerated] = useState<VoucherItem[] | null>(null);
  const [lastBatchSeq, setLastBatchSeq] = useState<number | null>(null);
  const [printBusy, setPrintBusy] = useState(false);
  const [printDirectBusy, setPrintDirectBusy] = useState(false);
  const [showTickets, setShowTickets] = useState(false);
  type GenOutcome = 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED';
  const [lastOutcome, setLastOutcome] = useState<GenOutcome | null>(null);
  const [lastPushed, setLastPushed] = useState(0);
  const [lastTotal, setLastTotal] = useState(0);
  const [lastFailureMessage, setLastFailureMessage] = useState<string | null>(null);
  // Succès partiel du partage RADIUS : le lot est créé et distribuable ici,
  // mais d'autres routeurs du lien ne sont pas encore configurés. Non bloquant.
  const [lastWarningMessage, setLastWarningMessage] = useState<string | null>(null);
  // Délai dépassé côté client : le lot a peut-être été créé côté serveur, issue inconnue.
  const [lastUncertain, setLastUncertain] = useState(false);
  // État "reprise impossible" : le backend a signalé un lot bloqué
  // (VOUCHER_GENERATION_STALE) ou un snapshot invalide
  // (VOUCHER_REPLAY_SNAPSHOT_MISSING). Aucune nouvelle clé ne doit être
  // générée tant que l'utilisateur n'a pas explicitement acquitté l'état.
  const [replayBlocked, setReplayBlocked] = useState(false);
  // Ce qu'un acquittement explicite libérera (voir `confirmUnblock`).
  const blockAck = useRef<BlockAcknowledgement | null>(null);

  // Dépôt d'intention idempotence : construit une seule fois par montage de
  // l'écran. AsyncStorage pour persister l'intention entre fermetures d'app ;
  // le contenu stocké ne contient JAMAIS de code de ticket ou de secret, cf.
  // `voucherIdempotency.ts` et ses tests.
  const idempotencyRepo = useMemo(
    () => createVoucherIdempotencyRepo(AsyncStorage as unknown as KeyValueStorage, () => randomUUID()),
    [],
  );
  // Verrou synchrone : empêche deux appels concurrents au handler `generate()`
  // de poser deux clés distinctes. `busy` est utilisé pour l'affichage mais
  // n'est mis à jour qu'après un rendu React — insuffisant pour bloquer deux
  // taps rapprochés sans attendre un nouveau rendu.
  const generateLock = useRef(false);

  // « Refaire le dernier lot » : on reprend forfait, quantité et format du
  // dernier lot réussi sur CE routeur, tant que l'utilisateur n'a rien choisi.
  const plans = plansQuery.data;
  useEffect(() => {
    if (!plans?.length) return;
    let cancelled = false;
    AsyncStorage.getItem(LAST_BATCH_KEY)
      .then((raw) => {
        const last = parseLastBatch(raw);
        if (cancelled || !last || last.routerId !== routerId) return;
        if (!plans.some((p) => p.id === last.planId)) return;
        setPlanId((cur) => cur ?? last.planId);
        setQuantity(last.quantity);
        setOutputFormat(last.format);
      })
      .catch(swallow('generate-vouchers.last-batch-read'));
    return () => {
      cancelled = true;
    };
  }, [plans, routerId]);

  const readyByPlan = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of stockByPlan(batchesQuery.data)) map.set(s.planId, s.count);
    return map;
  }, [batchesQuery.data]);
  const bestPlanId = useMemo(
    () =>
      bestSellerId(
        (salesQuery.data?.topPlans ?? []).map((p) => ({ planId: p.planId, salesCount: p.salesCount })),
        (plansQuery.data ?? []).map((p) => p.id),
      ),
    [salesQuery.data, plansQuery.data],
  );

  const selectedPlan = plansQuery.data?.find((p) => p.id === planId) ?? null;
  const totalValueXof = (selectedPlan?.priceXof ?? 0) * quantity;

  async function printBatch(codes: VoucherItem[], plan: Plan) {
    setPrintBusy(true);
    try {
      const r = routerQuery.data;
      await printTickets({
        routerName: r?.alias || r?.identity || 'WiFi',
        planName: plan.name,
        durationMinutes: plan.durationMinutes,
        priceXof: plan.priceXof,
        tickets: codes.map((v) => ({ code: v.code })),
        template: r?.ticketTemplate,
        batchSeq: lastBatchSeq ?? undefined,
      });
    } catch (e) {
      reportSilent('generate-vouchers.print-batch', e, { routerId });
      toast.error(describeError(e).message);
    } finally {
      setPrintBusy(false);
    }
  }

  async function printDirect(codes: VoucherItem[], plan: Plan) {
    setPrintDirectBusy(true);
    try {
      const r = routerQuery.data;
      await printTicketsDirect({
        routerName: r?.alias || r?.identity || 'WiFi',
        planName: plan.name,
        durationMinutes: plan.durationMinutes,
        priceXof: plan.priceXof,
        tickets: codes.map((v) => ({ code: v.code })),
        template: r?.ticketTemplate,
        batchSeq: lastBatchSeq ?? undefined,
      });
    } catch (e) {
      reportSilent('generate-vouchers.print-direct', e, { routerId });
      toast.error(describeError(e).message);
    } finally {
      setPrintDirectBusy(false);
    }
  }

  async function generate() {
    // Verrou synchrone avant tout await : deux appels séquentiels dans la même
    // tick JS ne produisent qu'une seule exécution complète.
    if (generateLock.current) return;
    generateLock.current = true;
    try {
      await generateInner();
    } finally {
      generateLock.current = false;
    }
  }

  async function generateInner() {
    if (!planId) {
      toast.error(t('tickets.choosePlanFirst'));
      return;
    }
    if (quantity < 1 || quantity > MAX_QUANTITY) {
      toast.error(t('tickets.quantityRange', { max: MAX_QUANTITY }));
      return;
    }
    // Routeur LOCAL : on exige la preuve d'identité AVANT de créer un lot (sinon un lot serait créé côté
    // serveur puis poussé sur un autre MikroTik joignable à la même adresse LAN).
    if (routerQuery.data?.mode === 'LOCAL') {
      const route = await resolveVerifiedLanRoute(routerId);
      if (route.state !== 'VERIFIED') {
        const key =
          route.state === 'NO_CREDS'
            ? 'tickets.localCredsRequired'
            : route.state === 'MISMATCH' || route.state === 'NO_LAN'
              ? 'tickets.lanMismatchBlock'
              : (lanBlockMessageKey(route.state) ?? 'tickets.lanMismatchBlock');
        toast.error(t(key));
        return;
      }
    }
    setBusy(true);
    setLastOutcome(null);
    setLastFailureMessage(null);
    setLastWarningMessage(null);
    setLastUncertain(false);
    setShowTickets(false);
    setReplayBlocked(false);
    // Clé d'idempotence stable : même intention (routerId+planId+quantity) →
    // même clé. Persistée AVANT l'appel réseau pour survivre à une fermeture
    // brutale et permettre au backend de dédoublonner après timeout/202/retry.
    // La log du keyHash reste interne au backend ; on ne logue JAMAIS la clé
    // brute ici (sentryScrub/report filtres standards suffisent — pas de
    // console.log spécifique ajouté).
    let idempotencyKey: string;
    try {
      let ensured = await idempotencyRepo.ensureKeyFor({ routerId, planId, quantity });
      // Limite atteinte : des intentions locales peuvent être « fantômes » — leur
      // lot a abouti côté serveur (COMPLETED) mais l'app a vu un timeout et ne les
      // a jamais purgées. On réconcilie avec l'état serveur, puis on retente UNE
      // fois. Best-effort : une panne réseau ici laisse le blocage inchangé.
      if (ensured.kind === 'LIMIT_REACHED') {
        try {
          // MAX_INTENTIONS est GLOBAL (un seul bundle pour tous les routeurs).
          // Des intentions fantômes posées sur d'AUTRES routeurs saturent donc
          // aussi le routeur courant. On réconcilie tous les routeurs présents
          // dans le bundle, pas seulement le courant, sinon un routeur sans
          // fantôme reste bloqué à vie.
          const snapshot = await idempotencyRepo.inspect();
          const routerIds =
            snapshot.kind === 'LOADED'
              ? [...new Set(Object.values(snapshot.intentions).map((i) => i.routerId))]
              : [routerId];
          let cleared = 0;
          for (const rid of routerIds) {
            const batches = await api.routers.listBatches(rid).catch(() => null);
            if (batches) cleared += await reconcileIntentions(idempotencyRepo, rid, batches);
          }
          if (cleared > 0) {
            ensured = await idempotencyRepo.ensureKeyFor({ routerId, planId, quantity });
          }
        } catch (e) {
          reportSilent('generate-vouchers.idempotency.reconcile', e, { routerId });
        }
      }
      if (ensured.kind === 'EXPIRED') {
        // Intention locale expirée : on NE rotate PAS. L'utilisateur doit
        // vérifier le lot précédent dans Fichiers ou acquitter.
        setReplayBlocked(true);
        blockAck.current = { kind: 'KEY', key: ensured.intention.key };
        setLastOutcome('FAILED');
        setLastTotal(0);
        setLastPushed(0);
        setLastFailureMessage(t('tickets.replayBlocked'));
        setBusy(false);
        return;
      }
      if (ensured.kind === 'CORRUPTED' || ensured.kind === 'UNSUPPORTED_VERSION') {
        setReplayBlocked(true);
        blockAck.current = { kind: 'CORRUPTED' };
        setLastOutcome('FAILED');
        setLastTotal(0);
        setLastPushed(0);
        setLastFailureMessage(t('tickets.idempotencyIncoherent'));
        setBusy(false);
        return;
      }
      if (ensured.kind === 'LIMIT_REACHED') {
        setReplayBlocked(true);
        blockAck.current = { kind: 'LIMIT' };
        setLastOutcome('FAILED');
        setLastTotal(0);
        setLastPushed(0);
        setLastFailureMessage(t('tickets.idempotencyLimitReached'));
        setBusy(false);
        return;
      }
      idempotencyKey = ensured.intention.key;
    } catch (e) {
      // Panne storage locale : on refuse de continuer plutôt que de perdre la
      // protection anti-doublons. On ne logue PAS le contenu brut.
      reportSilent('generate-vouchers.idempotency.storage', e, { routerId, planId, quantity });
      setLastOutcome('FAILED');
      setLastTotal(0);
      setLastPushed(0);
      setLastFailureMessage(t('tickets.idempotencyUnavailable'));
      setBusy(false);
      return;
    }
    let res: GenerateResult | null = null;
    let httpStatus = 200;
    let retryAfterHeader: string | null = null;
    try {
      const envelope = await api.routers.generateVouchers(routerId, { planId, quantity }, { idempotencyKey });
      res = envelope.data;
      httpStatus = envelope.status;
      retryAfterHeader = envelope.retryAfter;
    } catch (e) {
      reportSilent('generate-vouchers.generate', e, { routerId, planId, quantity });
      const described = describeError(e);
      const timedOut = described.errorCode === 'TIMEOUT';
      // Erreurs backend "reprise impossible" : on garde la clé persistée (pour
      // ne pas remplacer l'intention) mais on n'autorise plus de retry auto
      // tant que l'utilisateur n'a pas changé d'intention OU acquitté.
      if (isBlockingServerError(described.errorCode)) {
        setReplayBlocked(true);
        blockAck.current = { kind: 'KEY', key: idempotencyKey };
        setLastOutcome('FAILED');
        setLastUncertain(false);
        setLastTotal(0);
        setLastPushed(0);
        setLastFailureMessage(t('tickets.replayBlocked'));
        setBusy(false);
        return;
      }
      setLastOutcome('FAILED');
      setLastUncertain(timedOut);
      setLastTotal(0);
      setLastPushed(0);
      setLastFailureMessage(timedOut ? t('tickets.generateTimeout') : described.message);
      setJustGenerated(null);
      setBusy(false);
      return;
    }
    // Replay 202 : le serveur signale un batch GENERATING récent. On NE
    // supprime PAS la clé, l'utilisateur peut relancer pour réessayer.
    // Retry-After parsé et borné ; aucun polling automatique côté mobile.
    if (httpStatus === 202 || (res.batchStatus === 'GENERATING' && !res.vouchers)) {
      const retryAfterSec = parseRetryAfterSeconds(retryAfterHeader);
      setLastOutcome('FAILED'); // affichage neutre "en cours", géré par uncertain
      setLastUncertain(true);
      setLastTotal(0);
      setLastPushed(0);
      setLastFailureMessage(t('tickets.generateInProgress', { seconds: retryAfterSec }));
      setJustGenerated(null);
      setBusy(false);
      return;
    }
    // On attache le batchId à l'intention persistée (utile pour un futur
    // confirmPush en reprise, cf. règle LAN).
    await idempotencyRepo.attachBatchId(idempotencyKey, res.batchId).catch(() => undefined);

    setLastBatchSeq(res.batchSeq);

    let pushedCount = res.pushedCount;
    let failureMessage: string | null = null;
    // LAN : seuls les tickets que le routeur a confirmés sont distribuables.
    const confirmedIds = new Set<string>();

    const lanPush = shouldPushViaLan(res) ? res.push : undefined;
    let observedIdentity: string | undefined;
    if (lanPush) {
      const reportFailure = (reason: string, code: string, pushed: number) =>
        api.routers
          .reportPushFailure(routerId, {
            batchId: res.batchId,
            reason,
            errorCode: code,
            pushedCount: pushed,
          })
          .catch(swallow('generate.report-push-failure'));
      try {
        // Jamais de push LAN sans identité VERIFIED pour CE routerId.
        const route = await resolveVerifiedLanRoute(routerId);
        const creds = route.creds;
        observedIdentity = route.observedIdentity ?? undefined;
        if (!creds) {
          failureMessage = route.state === 'NO_CREDS' ? t('tickets.localCredsRequired') : t('tickets.lanMismatchBlock');
          pushedCount = 0;
          await reportFailure(
            failureMessage,
            route.state === 'NO_CREDS' ? 'ROUTER_CREDS_MISSING' : 'LAN_IDENTITY_NOT_VERIFIED',
            0,
          );
        } else {
          const items = await pushVouchersLan(creds, res.vouchers, lanPush);
          pushedCount = items.length;
          await api.routers.confirmVouchers(routerId, {
            batchId: res.batchId,
            items,
            observedRouterIdentity: observedIdentity,
          });
          // Un succès LAN n'est acquis qu'une fois confirmPush passé (mikrotikId écrit côté
          // backend) : seulement alors le ticket est provisionné et distribuable.
          for (const it of items) confirmedIds.add(it.id);
        }
      } catch (e) {
        const described = describeError(e);
        failureMessage = axios.isAxiosError(e) ? described.message : t('tickets.lanPushFailed');
        if (e instanceof PartialPushError) {
          const pushed = e.pushed;
          pushedCount = pushed.length;
          await api.routers
            .confirmVouchers(routerId, {
              batchId: res.batchId,
              items: pushed,
              observedRouterIdentity: observedIdentity,
            })
            .then(() => {
              for (const it of pushed) confirmedIds.add(it.id);
            })
            .catch(swallow('generate.confirm-partial'));
        } else {
          pushedCount = 0;
          await reportFailure(
            described.message,
            described.errorCode ?? (e instanceof Error ? e.name : 'LAN_PUSH_FAILED'),
            0,
          );
        }
      }
    }

    // Règle métier : un ticket n'est distribuable que s'il est confirmé côté RouterOS.
    // Push serveur : le backend ne renvoie comme `provisioned` que les confirmés.
    const usable = res.pushedByServer
      ? res.vouchers.filter((v) => v.provisioned === true)
      : res.vouchers.filter((v) => confirmedIds.has(v.id));
    const outcome: GenOutcome = finalGenerationOutcome(res.totalCount, usable.length);
    pushedCount = usable.length;

    setLastOutcome(outcome);
    setLastPushed(pushedCount);
    setLastTotal(res.totalCount);
    // RADIUS partagé : un routeur du groupe est hors ligne → message grand public
    // nommant le(s) routeur(s) à rallumer, au lieu du générique « pas enregistré ».
    const radiusBlock =
      outcome === 'FAILED' && res.distributionBlock?.reason === 'RADIUS_LINK_INCOMPLETE'
        ? res.distributionBlock.routers
        : null;
    const radiusBlockMessage = radiusBlock
      ? radiusBlock.length === 1
        ? t('tickets.radiusLinkIncompleteOne', { router: radiusBlock[0] })
        : radiusBlock.length > 1
          ? t('tickets.radiusLinkIncompleteMany', { routers: radiusBlock.join(', ') })
          : t('tickets.radiusLinkIncompleteGeneric')
      : null;
    setLastFailureMessage(
      outcome === 'FAILED' ? (radiusBlockMessage ?? failureMessage ?? t('tickets.provisionFailed')) : failureMessage,
    );
    // Avertissement non bloquant : le lot EST créé et distribuable ici, mais
    // certains routeurs du lien ne sont pas encore configurés pour le partage.
    const partialRouters =
      outcome !== 'FAILED' && res.distributionWarning?.reason === 'RADIUS_LINK_PARTIAL'
        ? res.distributionWarning.routers
        : null;
    setLastWarningMessage(
      partialRouters && partialRouters.length === 1
        ? t('tickets.radiusLinkPartialWarningOne', { router: partialRouters[0] })
        : partialRouters && partialRouters.length > 1
          ? t('tickets.radiusLinkPartialWarningMany', { routers: partialRouters.join(', ') })
          : null,
    );
    // Jamais de ticket non provisionné dans les actions de distribution (partage, PDF, impression).
    setJustGenerated(usable);
    if (outcome !== 'FAILED' && planId) {
      AsyncStorage.setItem(
        LAST_BATCH_KEY,
        serializeLastBatch({ routerId, planId, quantity, format: outputFormat }),
      ).catch(swallow('generate-vouchers.last-batch'));
    }
    await qc.invalidateQueries({ queryKey: ['vouchers', routerId] });
    await qc.invalidateQueries({ queryKey: ['batches', routerId] });

    if (outputFormat === 'pdf' && selectedPlan && usable.length) {
      await printBatch(usable, selectedPlan);
    }
    // Clear de la clé :
    //  - REMOTE (serveur a poussé) : toute issue terminale est définitive →
    //    `clearIfTerminal` supprime l'entrée.
    //  - LAN : on persiste la progression (expectedCount/confirmedCount) puis
    //    `clearIfTerminal` ne supprime QUE si confirmedCount === expectedCount.
    //    Un succès partiel conserve la clé, le batchId et les compteurs pour
    //    permettre une reprise ou une résolution humaine via "Vérifier dans
    //    Fichiers". Aucun code de ticket n'est persisté.
    if (res.pushedByServer) {
      await idempotencyRepo.clearIfTerminal(idempotencyKey).catch(() => undefined);
    } else {
      await idempotencyRepo
        .updateLanProgress(idempotencyKey, { expectedCount: res.totalCount, confirmedCount: usable.length })
        .catch(() => undefined);
      await idempotencyRepo.clearIfTerminal(idempotencyKey).catch(() => undefined);
    }
    setBusy(false);
  }

  function newBatch() {
    setJustGenerated(null);
    setLastOutcome(null);
    setLastFailureMessage(null);
    setLastWarningMessage(null);
    setLastUncertain(false);
    setShowTickets(false);
    setReplayBlocked(false);
    blockAck.current = null;
  }

  // Seule sortie d'un blocage anti-doublons : l'utilisateur confirme avoir
  // vérifié ses lots dans Fichiers. Jamais automatique (risque de lot en double).
  function confirmUnblock() {
    const ack = blockAck.current;
    if (!ack) return;
    Alert.alert(t('tickets.unblockTitle'), t('tickets.unblockMessage'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.confirm'),
        style: 'destructive',
        onPress: () => {
          idempotencyRepo
            .acknowledgeBlock(ack)
            .then(() => {
              blockAck.current = null;
              newBatch();
            })
            .catch((e) => reportSilent('generate-vouchers.idempotency.ack', e, { routerId }));
        },
      },
    ]);
  }

  async function shareCodes(codes: VoucherItem[]) {
    try {
      const text = codes.map((v) => v.code).join('\n');
      await Share.share({ message: `${t('tickets.wifiCodes')}\n${text}` });
    } catch (e) {
      reportSilent('generate-vouchers.share', e, { routerId });
      toast.error(describeError(e).message);
    }
  }

  const r = routerQuery.data;
  const routerName = r ? r.alias || r.identity : '';
  const quickQuantities = [10, 20, 50, 100];
  const customQuantity = !quickQuantities.includes(quantity);
  const showResult = lastOutcome != null;

  function choice(selected: boolean) {
    return {
      minHeight: 48,
      borderRadius: 10,
      borderWidth: selected ? 1.5 : 1,
      borderColor: selected ? theme.primary : theme.border,
      backgroundColor: selected ? withAlpha(theme.primary, 0.14) : theme.surface,
      paddingHorizontal: 12,
      paddingVertical: 8,
      justifyContent: 'center' as const,
    };
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('bottomNav.sell')} back />
      <ScrollView
        contentContainerStyle={{
          gap: 20,
          padding: 16,
          paddingBottom: navHeight + (showResult ? 120 : 170),
        }}
        keyboardShouldPersistTaps="handled"
      >
        {showResult && lastOutcome ? (
          <>
            <BatchResult
              theme={theme}
              t={t}
              lang={i18n.language}
              outcome={lastOutcome}
              batchSeq={lastBatchSeq}
              plan={selectedPlan}
              routerName={routerName}
              quantity={lastOutcome === 'PARTIAL_SUCCESS' ? lastPushed : (justGenerated?.length ?? quantity)}
              pushed={lastPushed}
              total={lastTotal}
              failureMessage={lastFailureMessage}
              warningMessage={lastWarningMessage}
              uncertain={lastUncertain}
              onOpenFiles={() => router.push({ pathname: '/fichiers', params: { routerId } })}
              showTickets={showTickets}
              onToggleTickets={() => setShowTickets((v) => !v)}
              onPrintPdf={() => justGenerated && selectedPlan && printBatch(justGenerated, selectedPlan)}
              onPrintDirect={() => justGenerated && selectedPlan && printDirect(justGenerated, selectedPlan)}
              onShare={() => justGenerated && shareCodes(justGenerated)}
              onNewBatch={newBatch}
              onUnblock={replayBlocked ? confirmUnblock : undefined}
              printBusy={printBusy}
              printDirectBusy={printDirectBusy}
            />
            {showTickets && justGenerated?.length ? (
              <View style={{ gap: 12 }}>
                {justGenerated.map((v, i) => (
                  <TicketCard
                    key={v.id}
                    code={v.code}
                    planName={selectedPlan?.name ?? ''}
                    priceXof={selectedPlan?.priceXof ?? 0}
                    durationLabel={selectedPlan ? fmtDuration(selectedPlan.durationMinutes) : ''}
                    ticketNumber={i + 1}
                    createdAt={new Date(v.createdAt)}
                  />
                ))}
              </View>
            ) : null}
          </>
        ) : (
          <>
            {/* Routeur : visible et changeable, au lieu d'un champ figé. */}
            <Press
              accessibilityRole="button"
              accessibilityLabel={`${t('tickets.routerLabel')} : ${routerName}. ${t('tickets.changeRouter')}`}
              onPress={() => router.navigate('/(tabs)/tickets')}
              style={{
                minHeight: 56,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.border,
                backgroundColor: theme.surface,
                paddingHorizontal: 14,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
              }}
            >
              <Ionicons name="git-network-outline" size={20} color={theme.textMuted} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.textMuted, fontSize: 12 }}>{t('tickets.routerLabel')}</Text>
                <Text style={{ color: theme.text, fontSize: 16, fontWeight: '600' }}>{routerName || '…'}</Text>
              </View>
              <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '600' }}>{t('tickets.changeRouter')}</Text>
            </Press>

            {/* Forfait */}
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <FieldLabel>{t('tickets.planLabel')}</FieldLabel>
                <Press
                  accessibilityRole="button"
                  onPress={() => router.push({ pathname: '/plans', params: { routerId } })}
                >
                  <View style={{ minHeight: 44, justifyContent: 'center' }}>
                    <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '600' }}>
                      {t('tickets.managePlans')}
                    </Text>
                  </View>
                </Press>
              </View>
              {plansQuery.isLoading ? (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Skeleton height={56} radius={10} style={{ flex: 1 }} />
                  <Skeleton height={56} radius={10} style={{ flex: 1 }} />
                </View>
              ) : plansQuery.isError ? (
                <ErrorState
                  compact
                  message={describeError(plansQuery.error).message}
                  onRetry={() => plansQuery.refetch()}
                  retrying={plansQuery.isFetching}
                />
              ) : !plansQuery.data?.length ? (
                <Press
                  accessibilityLabel={t('tickets.createPlan')}
                  onPress={() => router.push({ pathname: '/plans', params: { routerId } })}
                  style={{ ...choice(false), flexDirection: 'row', alignItems: 'center', gap: 10 }}
                >
                  <Ionicons name="add-circle-outline" size={18} color={theme.primary} />
                  <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '600' }}>{t('tickets.noPlan')}</Text>
                </Press>
              ) : (
                <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {plansQuery.data.map((p: Plan) => {
                    const selected = p.id === planId;
                    return (
                      <View key={p.id} style={{ width: '48.5%' }}>
                        <Press
                          accessibilityRole="radio"
                          selected={selected}
                          accessibilityLabel={`${p.name}, ${p.priceXof} FCFA`}
                          onPress={() => setPlanId(p.id)}
                          style={choice(selected)}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text
                              numberOfLines={1}
                              style={{
                                flexShrink: 1,
                                color: theme.text,
                                fontSize: type.bodyLg,
                                fontWeight: weight.semibold,
                              }}
                            >
                              {p.name}
                            </Text>
                            {p.id === bestPlanId ? <Ionicons name="star" size={12} color={theme.gold} /> : null}
                          </View>
                          <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                            {formatNumber(p.priceXof, i18n.language)} FCFA · {fmtDuration(p.durationMinutes)}
                          </Text>
                          <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                            {readyByPlan.has(p.id)
                              ? t('tickets.readyCount', {
                                  count: readyByPlan.get(p.id) ?? 0,
                                  n: formatNumber(readyByPlan.get(p.id) ?? 0, i18n.language),
                                })
                              : t('tickets.readyNone')}
                          </Text>
                        </Press>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>

            {/* Quantité : raccourcis, saisie libre seulement sur demande. */}
            <View style={{ gap: 8 }}>
              <FieldLabel>{t('tickets.quantityLabel')}</FieldLabel>
              <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 8 }}>
                {quickQuantities.map((n) => (
                  <View key={n} style={{ flex: 1 }}>
                    <Press
                      accessibilityRole="radio"
                      selected={quantity === n}
                      accessibilityLabel={`${n} tickets`}
                      onPress={() => setQuantity(n)}
                      style={{ ...choice(quantity === n), alignItems: 'center' }}
                    >
                      <Text style={{ color: theme.text, fontSize: 16, fontWeight: '600' }}>{n}</Text>
                    </Press>
                  </View>
                ))}
              </View>
              <View style={{ ...choice(customQuantity), flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Press
                  accessibilityLabel={t('tickets.qtyDecreaseA11y')}
                  onPress={() => setQuantity((q) => Math.max(1, q - 1))}
                  disabled={quantity <= 1}
                >
                  <View style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="remove" size={20} color={theme.text} />
                  </View>
                </Press>
                <TextInput
                  accessibilityLabel={t('tickets.qtyInputA11y')}
                  value={String(quantity)}
                  onChangeText={(v) => {
                    const digits = v.replace(/[^0-9]/g, '').slice(0, 3);
                    setQuantity(digits === '' ? 0 : Math.min(MAX_QUANTITY, Number.parseInt(digits, 10)));
                  }}
                  onBlur={() => setQuantity((q) => Math.max(1, q))}
                  keyboardType="number-pad"
                  inputMode="numeric"
                  selectTextOnFocus
                  style={{
                    flex: 1,
                    color: theme.text,
                    fontSize: 18,
                    fontWeight: '700',
                    textAlign: 'center',
                    paddingVertical: 4,
                  }}
                />
                <Press
                  accessibilityLabel={t('tickets.qtyIncreaseA11y')}
                  onPress={() => setQuantity((q) => Math.min(MAX_QUANTITY, q + 1))}
                  disabled={quantity >= MAX_QUANTITY}
                >
                  <View style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="add" size={20} color={theme.text} />
                  </View>
                </Press>
              </View>
              {customQuantity ? (
                <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                  {t('tickets.quantityHint', { max: MAX_QUANTITY })}
                </Text>
              ) : null}
            </View>

            {/* Format, avec le modèle d'impression juste à côté. */}
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <FieldLabel>{t('tickets.formatLabel')}</FieldLabel>
                <Press
                  accessibilityRole="button"
                  onPress={() => router.push({ pathname: '/ticket-settings', params: { routerId } })}
                >
                  <View style={{ minHeight: 44, justifyContent: 'center' }}>
                    <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '600' }}>
                      {t('tickets.printTemplate')}
                    </Text>
                  </View>
                </Press>
              </View>
              <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 8 }}>
                {(['pdf', 'screen'] as const).map((f) => (
                  <View key={f} style={{ flex: 1 }}>
                    <Press
                      accessibilityRole="radio"
                      selected={outputFormat === f}
                      onPress={() => setOutputFormat(f)}
                      style={{ ...choice(outputFormat === f), alignItems: 'center' }}
                    >
                      <Text style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>
                        {f === 'pdf' ? t('tickets.formatPdf') : t('tickets.formatScreen')}
                      </Text>
                    </Press>
                  </View>
                ))}
              </View>
              <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                {outputFormat === 'pdf' ? t('tickets.pdfFileDesc') : t('tickets.screenTicketDesc')}
              </Text>
            </View>
          </>
        )}
      </ScrollView>

      {/* Action principale fixée au-dessus de la barre, avec son total. */}
      <View
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: navHeight - 16,
          paddingHorizontal: 16,
          paddingTop: 12,
          // Laisse la place au bouton Vendre surélevé de la barre.
          paddingBottom: 36,
          gap: 8,
          backgroundColor: theme.bg,
          borderTopWidth: 1,
          borderTopColor: theme.border,
        }}
      >
        {showResult ? (
          <Button title={t('tickets.anotherBatch')} onPress={newBatch} />
        ) : (
          <>
            {selectedPlan ? (
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ color: theme.textMuted, fontSize: 14 }}>
                  {t('tickets.summaryLine', { count: quantity, plan: selectedPlan.name })}
                </Text>
                <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>
                  {formatNumber(totalValueXof, i18n.language)} FCFA
                </Text>
              </View>
            ) : null}
            <Button
              title={t('tickets.createButton', { count: quantity })}
              onPress={generate}
              loading={busy}
              disabled={!selectedPlan || quantity < 1}
            />
          </>
        )}
      </View>
      <BottomNav active="tickets" />
    </View>
  );
}
