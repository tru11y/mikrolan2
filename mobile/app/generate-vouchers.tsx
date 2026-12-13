export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import axios from 'axios';
import { useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { randomUUID } from 'expo-crypto';
import {
  createVoucherIdempotencyRepo,
  isBlockingServerError,
  parseRetryAfterSeconds,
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
import { lanBlockMessageKey, resolveVerifiedLanRoute } from '@/src/lib/lanRouting';
import { PartialPushError, pushVouchersLan } from '@/src/services/mikrotik-lan/hotspotLan';
import { confirmWithRetry, finalGenerationOutcome, shouldPushViaLan } from '@/src/lib/voucherGeneration';
import { reportSilent, swallow } from '@/src/lib/report';
import { TicketCard } from '@/src/components/TicketCard';
import { printTickets, printTicketsDirect } from '@/src/lib/ticketsPdf';
import {
  Banner,
  Button,
  ErrorState,
  FadeIn,
  Press,
  Skeleton,
  useToast,
  withAlpha,
} from '@/src/components/ui';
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
        fontWeight: '500',
        marginBottom: 4,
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
 * Résumé compact post-génération : pas de dizaines/centaines de TicketCard
 * affichées d'office (ça surcharge l'écran pour un lot de 100) — juste le
 * verdict, la valeur du lot, et les actions immédiates. Le détail des tickets
 * reste un tap volontaire ("Voir").
 */
function BatchResult({
  theme,
  t,
  outcome,
  batchSeq,
  plan,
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
  outcome: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED';
  batchSeq: number | null;
  plan: Plan | null;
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
  /** Présent seulement quand la génération est bloquée par l'anti-doublons. */
  onUnblock?: () => void;
  printBusy: boolean;
  printDirectBusy: boolean;
}) {
  const failed = outcome === 'FAILED';
  const partial = outcome === 'PARTIAL_SUCCESS';
  const tone = failed ? 'danger' : partial ? 'warning' : 'success';
  const title = uncertain
    ? t('tickets.generateTimeout')
    : failed
    ? t('tickets.failedTitle')
    : partial
      ? t('tickets.partialTitle', { pushed, total, failed: total - pushed })
      : t('tickets.completedTitle', { count: quantity });

  return (
    <Banner tone={tone}>
      <View style={{ gap: 10 }}>
        <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>{title}</Text>
        {failed && !uncertain && failureMessage ? (
          <Text style={{ color: theme.textMuted, fontSize: 12 }}>{failureMessage}</Text>
        ) : null}
        {failed && !uncertain && total > 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: 12 }}>
            {t('tickets.availableOfTotal', { available: pushed, total })}
          </Text>
        ) : null}
        {!failed ? (
          <View style={{ gap: 4 }}>
            {batchSeq != null ? (
              <Row label={t('tickets.batchLabel', { seq: batchSeq })} value="" theme={theme} />
            ) : null}
            <Row label={t('tickets.wifiPlan')} value={plan?.name ?? ''} theme={theme} />
            <Row label={t('tickets.quantity')} value={String(quantity)} theme={theme} />
            <Row
              label={t('tickets.totalValue')}
              value={`${((plan?.priceXof ?? 0) * quantity).toLocaleString('fr-FR')} FCFA`}
              theme={theme}
              emphasis
            />
          </View>
        ) : null}
        {!failed && warningMessage ? (
          <View
            style={{
              backgroundColor: theme.surfaceAlt,
              borderLeftWidth: 3,
              borderLeftColor: theme.warning,
              borderRadius: 8,
              padding: 10,
            }}
          >
            <Text style={{ color: theme.textMuted, fontSize: 12 }}>{warningMessage}</Text>
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {failed ? (
            <>
              <View style={{ flex: 1 }}>
                <Button title={t('tickets.viewFiles')} onPress={onOpenFiles} />
              </View>
              <View style={{ flex: 1 }}>
                <Button title={t('common.close')} variant="ghost" onPress={onNewBatch} />
              </View>
              {onUnblock ? (
                <View style={{ flexBasis: '100%' }}>
                  <Button title={t('tickets.unblockAfterCheck')} variant="ghost" onPress={onUnblock} />
                </View>
              ) : null}
            </>
          ) : (
            <>
              <View style={{ flex: 1, minWidth: '30%' }}>
                <Button
                  title={showTickets ? t('tickets.hideTickets') : t('tickets.viewTickets')}
                  variant="ghost"
                  onPress={onToggleTickets}
                />
              </View>
              <View style={{ flex: 1, minWidth: '30%' }}>
                <Button title={t('tickets.pdfFile')} variant="ghost" onPress={onPrintPdf} loading={printBusy} />
              </View>
              <View style={{ flex: 1, minWidth: '30%' }}>
                <Button title={t('common.share')} variant="ghost" onPress={onShare} />
              </View>
              <View style={{ flex: 1, minWidth: '30%' }}>
                <Button
                  title={t('tickets.printDirect')}
                  variant="ghost"
                  onPress={onPrintDirect}
                  loading={printDirectBusy}
                />
              </View>
              <View style={{ flex: 1, minWidth: '30%' }}>
                <Button title={t('tickets.newBatch')} onPress={onNewBatch} />
              </View>
            </>
          )}
        </View>
      </View>
    </Banner>
  );
}

export default function GenerateVouchersScreen() {
  const theme = useTheme();
  const { routerId } = useLocalSearchParams<{ routerId: string }>();
  const router = useRouter();
  const { t } = useTranslation();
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
  const [planId, setPlanId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [outputFormat, setOutputFormat] = useState<OutputFormat>('screen');
  const [formatOpen, setFormatOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [justGenerated, setJustGenerated] = useState<VoucherItem[] | null>(null);
  // Forfait FIGÉ au moment de la génération : le sélecteur reste actif ensuite,
  // PDF/impression/affichage du lot ne doivent jamais utiliser un autre forfait.
  const [lastPlan, setLastPlan] = useState<Plan | null>(null);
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
  // Ce qu'un acquittement explicite libérera (voir `acknowledgeBlock`).
  const blockAck = useRef<BlockAcknowledgement | null>(null);

  // Dépôt d'intention idempotence : construit une seule fois par montage de
  // l'écran. AsyncStorage pour persister l'intention entre fermetures d'app ;
  // le contenu stocké ne contient JAMAIS de code de ticket ou de secret, cf.
  // `voucherIdempotency.ts` et ses tests.
  const idempotencyRepo = useMemo(
    () =>
      createVoucherIdempotencyRepo(
        AsyncStorage as unknown as KeyValueStorage,
        () => randomUUID(),
      ),
    [],
  );
  // Verrou synchrone : empêche deux appels concurrents au handler `generate()`
  // de poser deux clés distinctes. `busy` est utilisé pour l'affichage mais
  // n'est mis à jour qu'après un rendu React — insuffisant pour bloquer deux
  // taps rapprochés sans attendre un nouveau rendu.
  const generateLock = useRef(false);

  const selectedPlan = plansQuery.data?.find((p) => p.id === planId) ?? null;
  const totalValueXof = (selectedPlan?.priceXof ?? 0) * quantity;

  async function printBatch(codes: VoucherItem[], plan: Plan, seqOverride?: number | null) {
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
        // seqOverride : le PDF automatique part AVANT que setLastBatchSeq ne soit
        // appliqué (state async) → sans ça, le n° de lot était décalé d'un cran.
        batchSeq: (seqOverride ?? lastBatchSeq) ?? undefined,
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
      const ensured = await idempotencyRepo.ensureKeyFor({ routerId, planId, quantity });
      if (ensured.kind === 'EXPIRED') {
        // Intention locale expirée : on NE rotate PAS. L'utilisateur doit
        // vérifier le lot précédent dans Fichiers ou acquitter.
        blockAck.current = { kind: 'KEY', key: ensured.intention.key };
        setReplayBlocked(true);
        setLastOutcome('FAILED');
        setLastTotal(0);
        setLastPushed(0);
        setLastFailureMessage(t('tickets.replayBlocked'));
        setBusy(false);
        return;
      }
      if (ensured.kind === 'CORRUPTED' || ensured.kind === 'UNSUPPORTED_VERSION') {
        blockAck.current = { kind: 'CORRUPTED' };
        setReplayBlocked(true);
        setLastOutcome('FAILED');
        setLastTotal(0);
        setLastPushed(0);
        setLastFailureMessage(t('tickets.idempotencyIncoherent'));
        setBusy(false);
        return;
      }
      if (ensured.kind === 'LIMIT_REACHED') {
        blockAck.current = { kind: 'LIMIT' };
        setReplayBlocked(true);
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
      const envelope = await api.routers.generateVouchers(
        routerId,
        { planId, quantity },
        { idempotencyKey },
      );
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
        blockAck.current = { kind: 'KEY', key: idempotencyKey };
        setReplayBlocked(true);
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
      // Les tickets sont déjà sur le routeur : une coupure passagère ne doit pas
      // faire déclarer le lot en échec. Réseau / 5xx uniquement, un 4xx est définitif.
      const confirmPushed = (items: { id: string; mikrotikId: string }[]) =>
        confirmWithRetry(
          () =>
            api.routers.confirmVouchers(routerId, {
              batchId: res.batchId,
              items,
              observedRouterIdentity: observedIdentity,
            }),
          {
            attempts: 3,
            delayMs: 1500,
            isRetryable: (e) => axios.isAxiosError(e) && (!e.response || e.response.status >= 500),
          },
        );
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
          failureMessage =
            route.state === 'NO_CREDS' ? t('tickets.localCredsRequired') : t('tickets.lanMismatchBlock');
          pushedCount = 0;
          await reportFailure(failureMessage, route.state === 'NO_CREDS' ? 'ROUTER_CREDS_MISSING' : 'LAN_IDENTITY_NOT_VERIFIED', 0);
        } else {
          const items = await pushVouchersLan(creds, res.vouchers, lanPush);
          pushedCount = items.length;
          await confirmPushed(items);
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
          await confirmPushed(pushed)
            .then(() => {
              for (const it of pushed) confirmedIds.add(it.id);
            })
            .catch(swallow('generate.confirm-partial'));
        } else {
          pushedCount = 0;
          await reportFailure(described.message, described.errorCode ?? (e instanceof Error ? e.name : 'LAN_PUSH_FAILED'), 0);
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
      outcome === 'FAILED'
        ? (radiusBlockMessage ?? failureMessage ?? t('tickets.provisionFailed'))
        : failureMessage,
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
    setLastPlan(selectedPlan);
    await qc.invalidateQueries({ queryKey: ['vouchers', routerId] });
    await qc.invalidateQueries({ queryKey: ['batches', routerId] });

    if (outputFormat === 'pdf' && selectedPlan && usable.length) {
      await printBatch(usable, selectedPlan, res.batchSeq);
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

  // Seule sortie d'un blocage anti-doublons : l'utilisateur confirme avoir vérifié
  // ses lots dans Fichiers. Jamais automatique (risque de lot en double).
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

  function newBatch() {
    setJustGenerated(null);
    setLastPlan(null);
    setLastOutcome(null);
    setLastFailureMessage(null);
    setLastWarningMessage(null);
    setLastUncertain(false);
    setShowTickets(false);
    setReplayBlocked(false);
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

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('bottomNav.tickets')} back />
      <ScrollView contentContainerStyle={{ gap: 16, padding: 16, paddingBottom: navHeight }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
          }}
        >
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.text, fontSize: 20, fontWeight: '700' }}>
              {t('tickets.createTickets')}
            </Text>
            <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }}>
              {t('tickets.generateSubtitle')}
            </Text>
          </View>
          <Press
            accessibilityLabel={t('tickets.ticketSettings')}
            onPress={() =>
              router.push({ pathname: '/ticket-settings', params: { routerId } })
            }
            style={{
              width: 40,
              height: 40,
              borderRadius: 12,
              backgroundColor: theme.surfaceAlt,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name="settings-outline" size={20} color={theme.textMuted} />
          </Press>
        </View>

        <Press
          accessibilityRole="button"
          accessibilityLabel={t('tickets.verifyTicket')}
          onPress={() => router.push({ pathname: '/verify-ticket', params: { routerId } })}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            backgroundColor: theme.surface,
            borderRadius: 12,
            padding: 14,
          }}
        >
          <View
            style={{
              width: 40,
              height: 40,
              borderRadius: 12,
              backgroundColor: withAlpha(theme.primary, 0.13),
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name="shield-checkmark-outline" size={20} color={theme.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.text, fontWeight: '700' }}>{t('tickets.verifyTicket')}</Text>
            <Text style={{ color: theme.textMuted, fontSize: 12 }}>
              {t('tickets.verifySubtitle')}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
        </Press>

        <View style={{ gap: 16 }}>
          {/* Serveur Hotspot (routeur déjà sélectionné) */}
          <View>
            <FieldLabel>{t('tickets.hotspotServer')}</FieldLabel>
            <View
              style={{
                backgroundColor: theme.surfaceAlt,
                borderRadius: 12,
                paddingHorizontal: 14,
                paddingVertical: 12,
              }}
            >
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>
                {r ? r.alias || r.identity : '…'}
              </Text>
            </View>
          </View>

          {/* Forfait / Plan WiFi */}
          <View>
            <FieldLabel>{t('tickets.wifiPlan')}</FieldLabel>
            {plansQuery.isLoading ? (
              <View style={{ gap: 8 }}>
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} height={46} radius={12} />
                ))}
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
                style={{
                  backgroundColor: withAlpha(theme.primary, 0.08),
                  borderRadius: 12,
                  padding: 14,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <Ionicons name="add-circle-outline" size={18} color={theme.primary} />
                <Text style={{ color: theme.primary, fontSize: 13, fontWeight: '600' }}>
                  {t('tickets.noPlan')}
                </Text>
              </Press>
            ) : (
              <View style={{ gap: 8 }}>
                {plansQuery.data.map((p: Plan, i: number) => {
                  const selected = p.id === planId;
                  return (
                    <FadeIn key={p.id} delay={i * 45}>
                    <Press
                      accessibilityRole="radio"
                      accessibilityLabel={p.name}
                      onPress={() => setPlanId(p.id)}
                      style={{
                        borderWidth: 1,
                        borderColor: selected ? theme.primary : theme.border,
                        backgroundColor: selected ? theme.surfaceAlt : 'transparent',
                        borderRadius: 12,
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                        flexDirection: 'row',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <Text style={{ color: theme.text, fontSize: 14, fontWeight: '500' }}>
                        {p.name}
                      </Text>
                      <Text
                        style={{ color: theme.success, fontSize: 12, fontWeight: '700' }}
                      >
                        {p.priceXof.toLocaleString('fr-FR')} FCFA
                      </Text>
                    </Press>
                    </FadeIn>
                  );
                })}
              </View>
            )}
          </View>

          {/* Résumé du forfait sélectionné */}
          {selectedPlan ? (
            <View
              style={{
                backgroundColor: theme.surfaceAlt,
                borderRadius: 12,
                padding: 12,
                gap: 2,
              }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <Text style={{ color: theme.text, fontSize: 12, fontWeight: '700' }}>
                  {selectedPlan.name}
                </Text>
                <Text style={{ color: theme.success, fontSize: 12, fontWeight: '700' }}>
                  {selectedPlan.priceXof.toLocaleString('fr-FR')} FCFA
                </Text>
              </View>
              <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                {t('tickets.duration', { duration: fmtDuration(selectedPlan.durationMinutes) })}
              </Text>
            </View>
          ) : null}

          {/* Format de sortie */}
          <View>
            <FieldLabel>{t('tickets.outputFormat')}</FieldLabel>
            <Press
              onPress={() => setFormatOpen((v) => !v)}
              style={{
                backgroundColor: theme.surfaceAlt,
                borderRadius: 12,
                paddingHorizontal: 14,
                paddingVertical: 12,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Ionicons
                  name={outputFormat === 'screen' ? 'phone-portrait-outline' : 'document-text-outline'}
                  size={18}
                  color={outputFormat === 'screen' ? theme.primaryMuted : theme.primary}
                />
                <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>
                  {outputFormat === 'screen' ? t('tickets.screenTicket') : t('tickets.pdfFile')}
                </Text>
              </View>
              <Ionicons name="chevron-down" size={16} color={theme.textMuted} />
            </Press>

            {formatOpen ? (
              <View style={{ gap: 8, marginTop: 8 }}>
                {(
                  [
                    {
                      value: 'screen' as const,
                      icon: 'phone-portrait-outline' as const,
                      color: theme.primaryMuted,
                      title: t('tickets.screenTicket'),
                      desc: t('tickets.screenTicketDesc'),
                    },
                    {
                      value: 'pdf' as const,
                      icon: 'document-text-outline' as const,
                      color: theme.primary,
                      title: t('tickets.pdfFile'),
                      desc: t('tickets.pdfFileDesc'),
                    },
                  ]
                ).map((opt) => {
                  const active = outputFormat === opt.value;
                  return (
                    <Press
                      key={opt.value}
                      onPress={() => {
                        setOutputFormat(opt.value);
                        setFormatOpen(false);
                      }}
                      style={{
                        borderWidth: 1,
                        borderColor: active ? theme.primary : theme.border,
                        backgroundColor: active ? withAlpha(theme.primary, 0.09) : theme.surfaceAlt,
                        borderRadius: 14,
                        padding: 12,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <View
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}
                      >
                        <Ionicons name={opt.icon} size={18} color={opt.color} />
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: theme.text, fontSize: 13, fontWeight: '700' }}>
                            {opt.title}
                          </Text>
                          <Text style={{ color: theme.textMuted, fontSize: 11 }}>
                            {opt.desc}
                          </Text>
                        </View>
                      </View>
                      {active ? (
                        <Ionicons name="checkmark" size={18} color={theme.primary} />
                      ) : null}
                    </Press>
                  );
                })}
              </View>
            ) : null}
          </View>

          <View>
            <FieldLabel>{t('tickets.quantity')}</FieldLabel>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                backgroundColor: theme.surfaceAlt,
                borderRadius: 12,
                padding: 6,
              }}
            >
              <Press
                accessibilityLabel={t('tickets.qtyDecreaseA11y')}
                onPress={() => setQuantity((q) => Math.max(1, q - 1))}
                disabled={quantity <= 1}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 10,
                  backgroundColor: theme.surface,
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: quantity <= 1 ? 0.4 : 1,
                }}
              >
                <Ionicons name="remove" size={20} color={theme.text} />
              </Press>
              {/* Saisie directe : générer 200 tickets ne peut pas passer par
                  200 appuis sur « + ». */}
              <TextInput
                accessibilityLabel={t('tickets.qtyInputA11y')}
                value={String(quantity)}
                onChangeText={(v) => {
                  const digits = v.replace(/[^0-9]/g, '').slice(0, 3);
                  setQuantity(
                    digits === ''
                      ? 0
                      : Math.min(MAX_QUANTITY, Number.parseInt(digits, 10)),
                  );
                }}
                onBlur={() => setQuantity((q) => Math.max(1, q))}
                keyboardType="number-pad"
                inputMode="numeric"
                selectTextOnFocus
                style={{
                  color: theme.text,
                  fontSize: 20,
                  fontWeight: '800',
                  minWidth: 70,
                  textAlign: 'center',
                  paddingVertical: 4,
                }}
              />
              <Press
                accessibilityLabel={t('tickets.qtyIncreaseA11y')}
                onPress={() => setQuantity((q) => Math.min(MAX_QUANTITY, q + 1))}
                disabled={quantity >= MAX_QUANTITY}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 10,
                  backgroundColor: theme.surface,
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: quantity >= MAX_QUANTITY ? 0.4 : 1,
                }}
              >
                <Ionicons name="add" size={20} color={theme.text} />
              </Press>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
              {[1, 5, 10, 20, 50, 100].map((n) => (
                <Press
                  key={n}
                  accessibilityLabel={`${n} tickets`}
                  onPress={() => setQuantity(n)}
                  style={{
                    flexBasis: '30%',
                    flexGrow: 1,
                    borderWidth: 1,
                    borderColor: quantity === n ? theme.primary : theme.border,
                    backgroundColor:
                      quantity === n ? withAlpha(theme.primary, 0.1) : 'transparent',
                    borderRadius: 10,
                    paddingVertical: 8,
                    alignItems: 'center',
                  }}
                >
                  <Text
                    style={{
                      color: quantity === n ? theme.primary : theme.textMuted,
                      fontSize: 13,
                      fontWeight: '700',
                    }}
                  >
                    {n}
                  </Text>
                </Press>
              ))}
            </View>
          </View>

          {selectedPlan ? (
            <View
              style={{
                backgroundColor: theme.surfaceAlt,
                borderRadius: 12,
                padding: 14,
                gap: 8,
              }}
            >
              <Text style={{ color: theme.textMuted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase' }}>
                {t('tickets.summaryTitle')}
              </Text>
              <Row label={t('tickets.hotspotServer')} value={r ? r.alias || r.identity : '—'} theme={theme} />
              <Row label={t('tickets.wifiPlan')} value={selectedPlan.name} theme={theme} />
              <Row
                label={t('tickets.unitPrice')}
                value={`${selectedPlan.priceXof.toLocaleString('fr-FR')} FCFA`}
                theme={theme}
              />
              <Row label={t('tickets.quantity')} value={String(quantity)} theme={theme} />
              <View
                style={{
                  height: 1,
                  backgroundColor: theme.border,
                  marginVertical: 2,
                }}
              />
              <Row
                label={t('tickets.totalValue')}
                value={`${totalValueXof.toLocaleString('fr-FR')} FCFA`}
                theme={theme}
                emphasis
              />
            </View>
          ) : null}

          <Button
            title={t('tickets.createButton', { count: quantity })}
            onPress={generate}
            loading={busy}
            disabled={!selectedPlan}
          />
        </View>

        {lastOutcome ? (
          <BatchResult
            theme={theme}
            t={t}
            outcome={lastOutcome}
            batchSeq={lastBatchSeq}
            plan={lastPlan}
            quantity={lastOutcome === 'PARTIAL_SUCCESS' ? lastPushed : (justGenerated?.length ?? quantity)}
            pushed={lastPushed}
            total={lastTotal}
            failureMessage={lastFailureMessage}
            warningMessage={lastWarningMessage}
            uncertain={lastUncertain}
            onOpenFiles={() => router.push({ pathname: '/fichiers', params: { routerId } })}
            showTickets={showTickets}
            onToggleTickets={() => setShowTickets((v) => !v)}
            onPrintPdf={() => justGenerated && lastPlan && printBatch(justGenerated, lastPlan)}
            onPrintDirect={() => justGenerated && lastPlan && printDirect(justGenerated, lastPlan)}
            onShare={() => justGenerated && shareCodes(justGenerated)}
            onNewBatch={newBatch}
            onUnblock={replayBlocked ? confirmUnblock : undefined}
            printBusy={printBusy}
            printDirectBusy={printDirectBusy}
          />
        ) : null}

        {showTickets && justGenerated?.length ? (
          <View style={{ gap: 12 }}>
            {justGenerated.map((v, i) => (
              <TicketCard
                key={v.id}
                code={v.code}
                planName={selectedPlan?.name ?? ''}
                priceXof={selectedPlan?.priceXof ?? 0}
                durationLabel={
                  selectedPlan ? fmtDuration(selectedPlan.durationMinutes) : ''
                }
                ticketNumber={i + 1}
                createdAt={new Date(v.createdAt)}
              />
            ))}
          </View>
        ) : null}
      </ScrollView>
      <BottomNav active="tickets" />
    </View>
  );
}
