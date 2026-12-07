import { reportSilent, swallow } from '@/src/lib/report';
import {
  createContext,
  PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, AppStateStatus, Vibration } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { api, getApiBaseUrl, getAuthTokens } from '@/src/lib/api';
import { openSse, type SseConnection } from '@/src/lib/sse';
import { useAuth } from '@/src/providers/auth-provider';
import { markSeen } from '@/src/providers/push-notifications-provider';
import { useToast } from '@/src/components/ui';
import { isHeartbeat } from '@/src/lib/liveEvents';

/**
 * Fil des évènements de l'exploitation, en direct.
 *
 * L'application sondait `/notifications` en boucle et se contentait de changer
 * un badge : personne ne le voyait, et l'opérateur apprenait qu'un ticket avait
 * été activé en ouvrant l'écran des notifications.
 *
 * Le serveur pousse désormais ses évènements (`GET /api/events/stream`, SSE).
 * Ce provider les remonte à l'écran quel que soit l'écran affiché, et
 * rafraîchit les chiffres qui en dépendent. Le sondage subsiste comme filet :
 * un proxy ou un pare-feu qui casse les connexions longues ne doit pas rendre
 * l'application aveugle.
 */

type LiveEventType =
  | 'VOUCHER_ACTIVATED'
  | 'SESSION_ENDED'
  | 'SUBSCRIPTION_ACTIVATED'
  | 'UPGRADE_REQUESTED'
  | 'ROUTER_OFFLINE'
  | 'ROUTER_ONLINE'
  | 'HEARTBEAT';

interface LiveEvent {
  id: number;
  type: LiveEventType;
  at: string;
  title: string;
  body: string;
  data: Record<string, string | number | null>;
}

/** Nombre d'échecs consécutifs à partir duquel on repasse au sondage. */
const FALLBACK_AFTER_ATTEMPTS = 3;
const FALLBACK_POLL_MS = 15_000;

type LiveEventsValue = {
  /** Date du dernier évènement reçu, pour un indicateur d'activité. */
  lastEventAt: Date | null;
  /** Le flux est ouvert (par opposition au repli par sondage). */
  live: boolean;
};

const LiveEventsContext = createContext<LiveEventsValue>({
  lastEventAt: null,
  live: false,
});

/** Les évènements qui méritent d'interrompre l'utilisateur. */
const ANNOUNCED: Partial<Record<LiveEventType, 'success' | 'danger' | 'info'>> = {
  VOUCHER_ACTIVATED: 'success',
  SUBSCRIPTION_ACTIVATED: 'success',
  ROUTER_OFFLINE: 'danger',
  UPGRADE_REQUESTED: 'info',
};

export function LiveEventsProvider({ children }: PropsWithChildren) {
  const { isAuthenticated, me, entitlement, refreshProfile } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();

  const [lastEventAt, setLastEventAt] = useState<Date | null>(null);
  const [live, setLive] = useState(false);
  const [degraded, setDegraded] = useState(false);

  const lastEventId = useRef<string | null>(null);
  const previousTier = useRef<typeof entitlement.tier | null>(null);
  const isSuperAdmin = me?.user.role === 'SUPER_ADMIN';
  // Le vendeur de vérification n'a accès qu'à la vérification de tickets : le serveur lui refuse
  // le flux d'évènements (403) ; on ne l'ouvre pas, et on ne bascule pas non plus en sondage.
  const eventsEnabled = isAuthenticated && me?.user.role !== 'TICKET_VERIFIER';

  const handleEvent = useCallback(
    (event: LiveEvent) => {
      if (isHeartbeat(event.type)) return;
      setLastEventAt(new Date());

      const tone = ANNOUNCED[event.type];
      if (tone) {
        Vibration.vibrate(event.type === 'ROUTER_OFFLINE' ? 80 : 40);
        const text = event.body ? `${event.title} — ${event.body}` : event.title;
        toast.show(text.length > 120 ? `${text.slice(0, 119)}…` : text, tone);

        markSeen(event.data as Record<string, unknown>);
        Notifications.scheduleNotificationAsync({
          content: {
            title: event.title,
            body: event.body,
            sound: 'default',
            data: { ...event.data, type: event.type, fromSse: true },
          },
          trigger: null,
        }).catch(swallow('sse.local-notification'));
      }

      // Un ticket qui s'active change le CA, les sessions et l'état du lot ;
      // une demande d'activation change la file du back-office.
      const keys: string[][] = [['notifications']];
      if (event.type === 'VOUCHER_ACTIVATED' || event.type === 'SESSION_ENDED') {
        keys.push(['metrics'], ['sessions'], ['vouchers']);
      }
      if (event.type === 'SUBSCRIPTION_ACTIVATED') {
        keys.push(['subscription']);
        void refreshProfile().catch(swallow('sse.refresh-profile'));
      }
      if (event.type === 'UPGRADE_REQUESTED') keys.push(['admin']);
      if (event.type === 'ROUTER_OFFLINE' || event.type === 'ROUTER_ONLINE') {
        keys.push(['routers'], ['router']);
      }
      for (const queryKey of keys) void qc.invalidateQueries({ queryKey });
    },
    [qc, refreshProfile, toast],
  );

  /**
   * Le traitement des évènements est lu à travers une référence, jamais placé
   * dans les dépendances de l'effet ci-dessous.
   *
   * `handleEvent` change d'identité dès que le contexte d'authentification est
   * recalculé (il capture `refreshProfile`). Le mettre en dépendance faisait
   * fermer puis rouvrir la connexion à chaque re-rendu : sur le téléphone,
   * OkHttp annulait la requête ~2 ms après l'avoir ouverte
   * (« reading: context canceled » côté Caddy), le flux ne tenait jamais et
   * l'application basculait sur le sondage de secours sans le dire.
   *
   * Une connexion réseau longue ne doit dépendre que de ce qui la rend
   * réellement caduque : l'identité de l'utilisateur.
   */
  const handleEventRef = useRef(handleEvent);
  useEffect(() => {
    handleEventRef.current = handleEvent;
  }, [handleEvent]);

  // ── Flux serveur ────────────────────────────────────────
  useEffect(() => {
    if (!eventsEnabled) {
      setLive(false);
      lastEventId.current = null;
      return;
    }

    let connections: SseConnection[] = [];
    const authHeaders = (): Record<string, string> => {
      const tokens = getAuthTokens();
      return tokens ? { Authorization: `Bearer ${tokens.accessToken}` } : {};
    };

    function closeAll() {
      for (const c of connections) c.close();
      connections = [];
      setLive(false);
    }

    function connect() {
      closeAll();

      connections.push(
        openSse({
          url: `${getApiBaseUrl()}/events/stream`,
          headers: authHeaders,
          lastEventId: () => lastEventId.current,
          onOpen: () => {
            setLive(true);
            setDegraded(false);
          },
          onMessage: (message) => {
            try {
              const event = JSON.parse(message.data) as LiveEvent;
              if (typeof event.id === 'number' && event.id >= 0) {
                lastEventId.current = String(event.id);
              }
              handleEventRef.current(event);
            } catch (e) {
              reportSilent('sse.parse-event', e);
            }
          },
          onError: (attempt) => {
            setLive(false);
            if (attempt >= FALLBACK_AFTER_ATTEMPTS) setDegraded(true);
          },
        }),
      );

      if (isSuperAdmin) {
        connections.push(
          openSse({
            url: `${getApiBaseUrl()}/events/platform`,
            headers: authHeaders,
            onMessage: (message) => {
              try {
                handleEventRef.current(JSON.parse(message.data) as LiveEvent);
              } catch (e) {
                reportSilent('sse.parse-platform-event', e);
              }
            },
          }),
        );
      }
    }

    connect();

    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') {
        if (connections.length === 0) connect();
      } else {
        closeAll();
      }
    });

    return () => {
      sub.remove();
      closeAll();
    };
  }, [eventsEnabled, isSuperAdmin]);

  // ── Filet de sécurité ───────────────────────────────────
  // N'entre en jeu que si le flux ne tient pas.
  const fallbackSeen = useRef(new Map<string, number>());
  const fallbackPrimed = useRef(false);

  useEffect(() => {
    if (!eventsEnabled || !degraded) {
      fallbackSeen.current.clear();
      fallbackPrimed.current = false;
      return;
    }
    const SEEN_MAX = 200;
    const SEEN_TTL_MS = 10 * 60_000;

    async function tick() {
      if (AppState.currentState !== 'active') return;
      try {
        const list = await api.notifications.list(false, 20);
        const seen = fallbackSeen.current;
        const now = Date.now();
        if (!fallbackPrimed.current) {
          for (const n of list) seen.set(n.id, now);
          fallbackPrimed.current = true;
          return;
        }
        const fresh = list.filter((n) => !seen.has(n.id));
        for (const n of list) seen.set(n.id, now);
        for (const [k, ts] of seen) {
          if (now - ts > SEEN_TTL_MS) seen.delete(k);
        }
        if (seen.size > SEEN_MAX) {
          const sorted = [...seen.entries()].sort((a, b) => a[1] - b[1]);
          for (let i = 0; i < sorted.length - SEEN_MAX; i++) {
            seen.delete(sorted[i][0]);
          }
        }
        if (!fresh.length) return;
        setLastEventAt(new Date());
        Vibration.vibrate(40);
        toast.show(
          fresh.length === 1
            ? `${fresh[0].title} — ${fresh[0].body}`
            : `${fresh.length} nouvelles connexions clients.`,
          'success',
        );
        await qc.invalidateQueries({ queryKey: ['notifications'] });
        await qc.invalidateQueries({ queryKey: ['metrics'] });
      } catch (e) {
        // Réseau coupé : on retentera au prochain tour.
        reportSilent('sse.fallback-poll', e);
      }
    }

    void tick();
    const id = setInterval(tick, FALLBACK_POLL_MS);
    return () => clearInterval(id);
  }, [degraded, eventsEnabled, qc, toast]);

  // Le basculement de l'abonnement est le seul évènement de paiement
  // observable côté client : c'est lui qui confirme que le versement est passé.
  // Ne PAS déclencher au premier render : previousTier est null tant que
  // l'entitlement n'a pas été chargé une première fois, sinon un simple
  // rechargement de session (async: FREE → PRO) affiche "Paiement validé".
  useEffect(() => {
    const now = me?.entitlement?.tier;
    if (!now) return;
    const before = previousTier.current;
    previousTier.current = now;
    if (before === null || before === now) return;

    if (now === 'PRO') {
      Vibration.vibrate([0, 60, 80, 60]);
      toast.success('Paiement validé — votre abonnement PRO est actif.');
      setLastEventAt(new Date());
    } else if (before === 'TRIAL') {
      toast.show('Essai terminé : la gestion à distance est suspendue, la gestion locale reste gratuite.', 'danger');
    }
  }, [me?.entitlement?.tier, toast]);

  const value = useMemo(() => ({ lastEventAt, live }), [lastEventAt, live]);

  return (
    <LiveEventsContext.Provider value={value}>
      {children}
    </LiveEventsContext.Provider>
  );
}

export function useLiveEvents(): LiveEventsValue {
  return useContext(LiveEventsContext);
}

/** True quand le flux SSE est actif — les écrans peuvent couper leur polling. */
export function useSseLive(): boolean {
  return useContext(LiveEventsContext).live;
}
