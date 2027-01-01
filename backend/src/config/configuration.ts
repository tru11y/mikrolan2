import { z } from 'zod';
import { EXPIRY_CUT_MODES } from '../common/routeros/expiry-cut-mode';

const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  // Prod : loopback seulement (Caddy en frontal). Surcharger HOST=0.0.0.0 pour Docker/dev LAN.
  HOST: z.string().optional(),

  DATABASE_URL: z.string().url(),

  REDIS_HOST: z.string().default('localhost'),
  REDIS_PORT: z.coerce.number().int().positive().default(6380),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.coerce.number().int().positive().default(900),
  JWT_REFRESH_TTL: z.coerce.number().int().positive().default(2592000),
  // Fenêtre de grâce (s) pour tolérer le rejeu d'un refresh déjà tourné (réponse
  // perdue, rotations concurrentes). 0 = désactive la grâce (comportement strict
  // d'origine : tout rejeu révoque la famille). Voir docs/auth-sessions-audit-and-design.md §4.
  AUTH_REFRESH_GRACE_SECONDS: z.coerce.number().int().nonnegative().default(120),

  // 32-byte AES-256-GCM key, hex-encoded (64 hex chars)
  ROUTER_CRED_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, {
    message: 'ROUTER_CRED_KEY must be 64 hex chars (32 bytes)',
  }),

  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),

  // ─── P0 Realtime Router — Phase 1 (mutualisation des lectures live) ──
  // OFF (défaut) : comportement actuel inchangé (chemins directs). syncActivations
  // n'est JAMAIS concerné par ce flag, dans les deux positions.
  ROUTER_GATEWAY_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // ─── Coupure des tickets échus ──────────────────────────────
  // off : rien. dry (défaut) : journalise ce qui serait coupé. on : coupe et acte l'échéance.
  VOUCHER_EXPIRY_CUT_MODE: z.enum(EXPIRY_CUT_MODES).default('dry'),

  // ─── WireGuard remote access (real on VPS, stubbed in dev) ──
  WG_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  WG_INTERFACE: z.string().default('wg-mgmt'),
  WG_SERVER_PUBLIC_KEY: z.string().default(''),
  WG_ENDPOINT: z.string().default('0.0.0.0:51821'),
  WG_SUBNET_BASE: z
    .string()
    .regex(/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/)
    .default('10.20.0.0/24'),
  WG_PORT_MIN: z.coerce.number().int().min(1024).max(65535).default(41000),
  WG_PORT_MAX: z.coerce.number().int().min(1024).max(65535).default(41999),

  // ─── Port forwarding (DNAT via iptables for WebFig/SSH/Winbox) ──
  VPS_PUBLIC_IP: z.string().default(''),

  // ─── Tunnel WSS 443 (accès distant via WiFi filtrant) ──
  // URL publique annoncée au client mobile pour la connexion WSS-mux.
  REMOTE_TUNNEL_URL: z.string().default('wss://vpn.mikrolan.net/remote-tunnel'),

  // ─── Export RGPD (snapshot chiffré d'un tenant avant purge) ──
  // Dossier durable, hors base, où RgpdExportService écrit les .json.enc (+ sidecar
  // .sha256), purgés par RgpdRetentionCron. En prod, pointer vers le volume dédié
  // via l'env (ex. /var/lib/mikrolan/exports) ; défaut relatif writable pour dev/test.
  TENANT_EXPORT_DIR: z.string().min(1).default('./exports'),

  // ─── Observability (optional — disabled if blank) ──
  SENTRY_DSN: z.string().default(''),

  // ─── Email (Brevo SMTP — disabled if blank) ──
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().int().default(587),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  SMTP_FROM: z.string().default('MikroLan <noreply@mikrolan.net>'),
  ALERT_EMAIL: z.string().email().or(z.literal('')).default(''),
  // Seuil d'alerte (horaire) sur le backlog de peers WireGuard orphelins
  // restants sur l'interface. Devrait rester à 0 (la boucle de réconciliation
  // les purge en continu) ; au-delà, une alerte est émise sur ALERT_EMAIL.
  WG_ORPHAN_ALERT_THRESHOLD: z.coerce.number().int().min(0).default(5),
  // Âge max (jours) de l'export RGPD le plus récent avant alerte. Détecte une
  // panne silencieuse du sous-système d'export (dossier présent mais plus aucun
  // export généré alors que des tenants actifs existent). Lecture seule : ne
  // purge rien (voir RgpdRetentionCron).
  RGPD_EXPORT_MAX_AGE_DAYS: z.coerce.number().int().positive().default(7),

  // ─── APK releases — S3 privé (désactivé si bucket ou région vide) ──
  // Credentials : chaîne par défaut AWS (AWS_ACCESS_KEY_ID/… ou profil).
  RELEASES_S3_BUCKET: z.string().default(''),
  RELEASES_S3_REGION: z.string().default(''),
  RELEASES_URL_TTL: z.coerce.number().int().min(30).max(3600).default(300),

  // ─── OAuth (optional — disabled if blank) ──
  GOOGLE_CLIENT_ID: z.string().default(''),

  // ─── Vente de tickets en ligne (compte marchand du tenant, cf. ticket-sales) ──
  JEKO_BASE_URL: z.string().default('https://api.jeko.africa'),
  // Origine HTTPS du portail public (page de paiement + retour après paiement).
  // Vide = vente en ligne indisponible.
  PORTAL_BASE_URL: z.string().default(''),
  // Hôtes de paiement à ouvrir aux clients non connectés d'un hotspot, en plus
  // du portail lui-même (séparés par des virgules).
  PORTAL_WALLED_GARDEN_HOSTS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),

  // ─── SasPay (mobile money gateway — disabled if SASPAY_ENABLED=false) ──
  // En prod : sk_live_... + webhook secret partagé avec SasPay (dashboard >
  // Webhooks). En sandbox : sk_test_... L'API key donne accès total au
  // compte marchand : backend uniquement, jamais mobile.
  SASPAY_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SASPAY_BASE_URL: z.string().default('https://api.saspay.me/api/v1'),
  SASPAY_API_KEY: z.string().default(''),
  SASPAY_WEBHOOK_SECRET: z.string().default(''),
  // Deep links mobiles vers lesquels SasPay redirige le client après paiement.
  SASPAY_CHECKOUT_SUCCESS_URL: z.string().default('mikrolan://payment/success'),
  SASPAY_CHECKOUT_CANCEL_URL: z.string().default('mikrolan://payment/cancel'),
  // Pays et réseaux autorisés sur le checkout (phase pilote : CI uniquement).
  SASPAY_COUNTRY: z.string().default('CI'),
  SASPAY_NETWORKS: z
    .string()
    .default('mtn_ci,moov_ci,orange_ci,wave_ci')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),

  // ─── RADIUS (module « dark » — NAS FreeRADIUS via rlm_rest) ──
  // Interrupteur global du module. Tant qu'il est à false (défaut), le module
  // reste dark et AUCUNE exigence de config prod n'est imposée (voir validateEnv).
  RADIUS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // Secret partagé exigé sur chaque requête interne (/internal/radius/*) via
  // l'en-tête X-Radius-Token, comparé en timingSafeEqual. Vide hors prod =
  // garde fail-closed (aucun token accepté). En prod avec RADIUS_ENABLED : obligatoire.
  RADIUS_INTERNAL_TOKEN: z.string().default(''),
  // Change of Authorization (RFC 5176) : déconnexion active d'un voucher sur
  // tous ses NAS. OFF par défaut : le CoA est INEFFICACE sur le hotspot MikroTik
  // (RouterOS répond Disconnect-NAK / Error-Cause 406 Unsupported-Extension,
  // testé 2× en prod) — la coupure réelle passe par l'API RouterOS
  // (RADIUS_ACTIVE_DISCONNECT_ENABLED). Le flag et le code CoA sont conservés en
  // best-effort pour du matériel futur compatible CoA.
  RADIUS_COA_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // Coupure active d'une session hotspot via l'API RouterOS
  // (/ip/hotspot/active/remove) quand le quota est épuisé. Mécanisme PRINCIPAL
  // (le CoA RADIUS est une impasse : RouterOS hotspot renvoie toujours
  // Disconnect-NAK / Error-Cause 406). Indépendant de RADIUS_COA_ENABLED :
  // fonctionne même CoA off. ON par défaut ; flag de désactivation d'urgence.
  RADIUS_ACTIVE_DISCONNECT_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  // Acct-Interim-Interval renvoyé au NAS (secondes) : cadence des comptes
  // intermédiaires qui alimentent le quota partagé.
  RADIUS_INTERIM_INTERVAL: z.coerce.number().int().positive().default(30),
  // Au-delà de ce délai sans Interim/Stop, le cron ferme une session ACTIVE
  // (NAS injoignable, Stop perdu). Aligné sur le seuil handshake WireGuard.
  RADIUS_SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(150),
  // Portée de la distribuabilité RADIUS. `member` (défaut) : un voucher est
  // distribuable si SON routeur émetteur est provisionné (un routeur hors ligne
  // n'affecte que ses propres tickets). `link` : ancien comportement tout-ou-rien
  // (tout le lien bloqué si un membre est PENDING) — kill-switch de secours.
  RADIUS_DISTRIBUTABLE_SCOPE: z.enum(['member', 'link']).default('member'),
  // Accusé d'application de clients.conf. false (défaut) : sync() retourne dès que
  // le spool est écrit (comportement historique, compatible avec un wrapper root
  // qui n'écrit pas encore d'ack). true : sync() attend que le wrapper root ait
  // écrit un ack (hash du contenu appliqué) APRÈS un reload FreeRADIUS réussi, avec
  // timeout borné — fail-closed si l'application échoue ou n'est pas confirmée.
  // Ne passer à true qu'une fois le nouveau wrapper déployé sur le VPS.
  RADIUS_SYNC_ACK: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export type AppConfig = z.infer<typeof envSchema>;

const PLACEHOLDER_JWT = /change-me|changeme|secret-?key|example/i;

// Entropie manifestement nulle : un seul caractère répété (« aaaa… », « 0000… »)
// ou un motif court répété (« abababab », « 0101… »). Ne rejette pas une vraie
// clé aléatoire, qui a de nombreux caractères distincts.
function isTrivialSecret(value: string): boolean {
  if (new Set(value).size <= 2) return true;
  return /^(.{1,4}?)\1+$/.test(value);
}

export function validateEnv(raw: Record<string, unknown>): AppConfig {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production') {
    const problems: string[] = [];
    if (PLACEHOLDER_JWT.test(parsed.data.JWT_ACCESS_SECRET)) {
      problems.push("JWT_ACCESS_SECRET est une valeur d'exemple");
    } else if (isTrivialSecret(parsed.data.JWT_ACCESS_SECRET)) {
      problems.push('JWT_ACCESS_SECRET est trivial (faible entropie : caractère ou motif répété)');
    }
    if (isTrivialSecret(parsed.data.ROUTER_CRED_KEY)) {
      problems.push('ROUTER_CRED_KEY est triviale (faible entropie : caractère ou motif répété)');
    }
    if (
      parsed.data.RADIUS_ENABLED &&
      parsed.data.RADIUS_INTERNAL_TOKEN.length === 0
    ) {
      problems.push('RADIUS_INTERNAL_TOKEN est vide (secret partagé requis quand RADIUS_ENABLED)');
    }
    // SasPay activé sans secret webhook : l'API démarre, les clients paient, mais
    // chaque webhook est rejeté (signature impossible) → aucun abonnement activé.
    // Fail-fast au démarrage plutôt qu'un échec d'encaissement silencieux.
    if (parsed.data.SASPAY_ENABLED) {
      if (parsed.data.SASPAY_API_KEY.length === 0) {
        problems.push('SASPAY_API_KEY est vide (requis quand SASPAY_ENABLED)');
      }
      if (parsed.data.SASPAY_WEBHOOK_SECRET.length === 0) {
        problems.push('SASPAY_WEBHOOK_SECRET est vide (webhooks rejetés, abonnements jamais activés quand SASPAY_ENABLED)');
      }
    }
    // WireGuard activé sans clé serveur / IP publique : le provisioning annonce
    // des accessUrls inopérantes aux routeurs.
    if (parsed.data.WG_ENABLED) {
      if (parsed.data.WG_SERVER_PUBLIC_KEY.length === 0) {
        problems.push('WG_SERVER_PUBLIC_KEY est vide (requis quand WG_ENABLED)');
      }
      if (parsed.data.VPS_PUBLIC_IP.length === 0) {
        problems.push('VPS_PUBLIC_IP est vide (requis quand WG_ENABLED)');
      }
    }
    if (parsed.data.SMTP_HOST.length === 0) {
      problems.push('SMTP_HOST est vide (mail désactivé silencieusement en prod)');
    }
    if (parsed.data.ALERT_EMAIL.length === 0) {
      problems.push('ALERT_EMAIL est vide (alertes droppées silencieusement en prod)');
    }
    if (problems.length) {
      throw new Error(`Invalid production configuration: ${problems.join('; ')}`);
    }
  }
  return parsed.data;
}
