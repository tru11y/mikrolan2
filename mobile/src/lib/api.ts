import axios, {
  AxiosError,
  AxiosHeaders,
  type AxiosInstance,
  type AxiosRequestConfig,
} from 'axios';
import { classifyRefreshError, interceptorRefreshOutcome, isReauthChallenge } from './authRestore';
import { parseStoredTokens, serializeTokens } from './authTokens';
import {
  deleteStoredValue,
  getStoredValue,
  setStoredValue,
} from '@/src/lib/storage';
import { errorMessage } from '@/src/lib/errors';
import { swallow } from '@/src/lib/report';
import type { WgPeerState } from '@/src/lib/wgDisplay';

// Legacy : deux clés distinctes écrites séparément (non atomique). Conservées en
// lecture seule pour migrer les installations existantes, puis supprimées.
const ACCESS_TOKEN_KEY = 'mikrolan_access_token';
const REFRESH_TOKEN_KEY = 'mikrolan_refresh_token';
// Paire de jetons stockée en une seule valeur JSON : écriture atomique (anti
// déconnexion après un crash Android entre deux écritures SecureStore).
const AUTH_TOKENS_KEY = 'mikrolan_auth_tokens';
const API_BASE_URL_KEY = 'mikrolan_api_base_url';

// Backend envelope: { success, data, message, error }
type ApiEnvelope<T> = {
  success: boolean;
  data: T;
  message: string | null;
  error: unknown;
};

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
};

export type UserRole =
  | 'SUPER_ADMIN'
  | 'OWNER'
  | 'ADMIN'
  | 'MEMBER'
  | 'TICKET_VERIFIER';
export type SubscriptionPlan = 'FREE' | 'PRO';
export type ManagementMode = 'LOCAL' | 'REMOTE';
export type RouterHealth = 'UNKNOWN' | 'ONLINE' | 'OFFLINE' | 'ERROR';

export type Me = {
  user: {
    id: string;
    email: string;
    name: string | null;
    country: string | null;
    role: UserRole;
    status: string;
    notificationsEnabled: boolean;
    hasPassword: boolean;
    googleId: string | null;
    termsVersion: string | null;
    privacyVersion: string | null;
    regulatoryAttestationVersion: string | null;
    emailVerified: boolean;
  };
  tenant: {
    id: string;
    name: string;
    slug: string;
    status: string;
    country: string | null;
    lastCountryReminderAt: string | null;
    remoteAccessAcceptedAt: string | null;
    remoteAccessVersion: string | null;
  };
  subscription: {
    plan: SubscriptionPlan;
    status: string;
    currentPeriodEnd: string | null;
  } | null;
  entitlement: Entitlement;
  /** Versions courantes des textes légaux — comparées à ce que l'utilisateur a accepté. */
  legal: LegalVersions;
};

export type LegalVersions = {
  terms: string;
  privacy: string;
  remoteAccess: string;
};

export type RemoteAccessAuthorization = {
  accepted: boolean;
  acceptedAt: string | null;
  acceptedVersion: string | null;
  currentVersion: string;
};

/**
 * Ce que le compte a le droit de faire, tel que le serveur le décide. L'app
 * dessine ses cadenas à partir d'ici — elle ne les invente pas.
 */
export type Entitlement = {
  tier: 'FREE' | 'TRIAL' | 'PRO' | 'LOCKED';
  localAllowed: boolean;
  remoteAllowed: boolean;
  endsAt: string | null;
  daysLeft: number;
  /** Clé de la formule souscrite ; `null` en essai ou après retour au gratuit. */
  tierKey: string | null;
  /** Routeurs autorisés par la formule ; `null` = illimité. */
  routerLimit: number | null;
  userLimit: number | null;
  cloudBackup: boolean;
  a4Printing: boolean;
  prioritySupport: boolean;
  /** Option payante : mutualiser 2+ routeurs sur un seul hotspot (quota partagé). */
  routerLinking: boolean;
  /** Option payante : vendre des tickets en ligne, payés en Mobile Money. Absent d'un serveur antérieur. */
  onlineTicketSales?: boolean;
};

/** Compte marchand de l'opérateur : le serveur ne renvoie jamais les clés. */
export type MerchantAccount = {
  provider: 'JEKO';
  storeId: string;
  /** Chemin du webhook à déclarer chez le fournisseur, relatif à l'origine de l'API. */
  webhookPath: string;
  updatedAt: string;
};
export type MerchantAccountPayload = {
  provider: 'JEKO';
  storeId: string;
  apiKeyId: string;
  apiKey: string;
  webhookSecret: string;
};
export type PortalStatus = { enabled: boolean; portalUrl: string | null };
/** Page de connexion du hotspot : modèles proposés et ce qui est en service sur le routeur. */
export type LoginPageStatus = {
  templates: { id: string; label: string; customizable?: boolean }[];
  current: {
    template: string;
    title: string;
    deployedAt: string;
    options?: LoginPageOptions;
  } | null;
  autoTitle?: string;
  /** Le bouton « Payer ici » sera présent à la prochaine publication. */
  payButton: boolean;
  /** La page en service ne reflète plus l'état du portail : à republier. */
  outdated: boolean;
};
/** Réglages des modèles personnalisables ; absents = automatique. */
export type LoginPageOptions = {
  message?: string;
  phone?: string;
  color?: string;
  showPlans?: boolean;
  showAccount?: boolean;
};
export type LoginPagePayload = LoginPageOptions & { template: string; title?: string };

export type TicketTemplate = {
  showCompanyName: boolean;
  companyName?: string;
  showWifiName: boolean;
  showPrice: boolean;
  currency: string;
  showTicketNumber: boolean;
  showQrCode: boolean;
  showPlanName: boolean;
  showCreatedAt: boolean;
  showPoweredBy: boolean;
  showNote: boolean;
  note?: string;
  showHeader: boolean;
  header?: string;
  showFooter: boolean;
  footer?: string;
  showPageNumber: boolean;
  showLogo: boolean;
  logoDataUri?: string;
  wifiName?: string;
  showDuration?: boolean;
  durationFormat?: 'hours' | 'auto';
  currencyPosition?: 'prefix' | 'suffix';
  dateFormat?: 'iso' | 'fr';
  boxedCode?: boolean;
  showCodeIcon?: boolean;
  columns?: number;
  cellHeightMm?: number;
  /** Durée et prix sur une seule ligne, séparés par un trait (gagne de la hauteur). */
  priceDurationInline?: boolean;
  /** Ordre + style des lignes ; absent = ancien modèle (voir resolveTicketTemplate). */
  blocks?: TicketBlock[];
};

export type TicketBlockId =
  | 'header'
  | 'logo'
  | 'companyName'
  | 'number'
  | 'code'
  | 'plan'
  | 'duration'
  | 'price'
  | 'contact'
  | 'createdAt'
  | 'qr'
  | 'note'
  | 'footer'
  | 'poweredBy';

export type TicketBlock = {
  id: TicketBlockId;
  size: number;
  bold: boolean;
  align: 'left' | 'center' | 'right';
};

export { DEFAULT_TICKET_TEMPLATE } from './ticketTemplate';

export type RouterItem = {
  id: string;
  identity: string;
  alias: string | null;
  model: string | null;
  localAddress: string | null;
  mode: ManagementMode;
  health: RouterHealth;
  lastHeartbeat: string | null;
  ticketTemplate: TicketTemplate | null;
  pushNotifications: boolean;
  /** Le serveur détient des identifiants RouterOS chiffrés (jamais le secret). */
  hasCredentials?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type RouterCredentials = { username: string; password: string };

export type ServicePorts = {
  webfigPort: number;
  sshPort: number;
  winboxPort: number;
};

export type ProvisionBundle = {
  routerId: string;
  wgIp: string;
  allocatedPort: number;
  serverPublicKey: string;
  endpoint: string;
  peerPublicKey: string;
  routerPrivateKey: string;
  webfigPort: number;
  sshPort: number;
  winboxPort: number;
};

export type RemoteAccessUrls = {
  webfig: { url: string; port: number };
  ssh: { host: string; port: number; command: string };
  winbox: { host: string; port: number; address: string };
};

/** Mode d'accès distant : ports hauts directs (desktop) vs tunnel WSS 443 (mobile WiFi filtrant). */
export type AccessMode = 'DIRECT' | 'TUNNEL';

export type TunnelService = { name: 'webfig' | 'ssh' | 'winbox'; id: 1 | 2 | 3 };

/** Autorisation d'ouverture de tunnel renvoyée par open-access en mode TUNNEL. */
export type RemoteTunnelGrant = {
  url: string;
  ticket: string;
  ticketExpiresInSec: number;
  services: TunnelService[];
};

export type RemoteStatus = {
  status: 'ACTIVE' | 'REVOKED' | 'PENDING' | 'ERROR' | 'NONE';
  wgIp?: string;
  allocatedPort?: number;
  endpoint?: string;
  provisionedAt?: string | null;
  revokedAt?: string | null;
  accessUrls?: RemoteAccessUrls | null;
  accessMode?: AccessMode;
  accessOpenUntil?: string | null;
};

export type OpenAccessResult = {
  expiresAt: string;
  accessMode: AccessMode;
  accessUrls: RemoteAccessUrls | null;
  tunnel?: RemoteTunnelGrant | null;
};

export type PlanStatus = 'ACTIVE' | 'ARCHIVED';
export type PlanCodeFormat = 'ALPHANUMERIC' | 'NUMERIC';
export type Plan = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  durationMinutes: number;
  priceXof: number;
  downloadKbps: number | null;
  uploadKbps: number | null;
  dataLimitMb: number | null;
  sharedUsers: number;
  expirationMode: PlanExpiration;
  userProfile: string;
  codePrefix: string | null;
  codeLength: number;
  codeFormat: PlanCodeFormat;
  status: PlanStatus;
  displayOrder: number;
  /** Proposé sur le portail de vente en ligne. Absent d'un serveur antérieur. */
  publicSaleEnabled?: boolean;
};
export type PlanExpiration = 'ELAPSED' | 'RADIO_PAUSE';

export type MetricsPeriod = 'today' | '7d' | '30d';
// Liste fermée backend (revenue.service.ts) — audit/55 étape 6. Optionnel
// côté mobile : un backend pas encore mis à jour ne les envoie pas encore
// (transition de version, audit/55 étape 7), traité comme absence d'info.
export type RevenueDataQuality = 'EXACT' | 'ESTIMATED' | 'MIXED' | 'INCOMPLETE' | 'NO_DATA';
export type PlanBreakdown = {
  planId: string;
  planName: string;
  priceXof: number;
  sold: number;
  revenueXof: number;
  exactRevenueXof?: number;
  estimatedRevenueXof?: number;
  unknownSalesCount?: number;
  invalidSourceCount?: number;
  dataQuality?: RevenueDataQuality;
};
export type MetricsSummary = {
  period: MetricsPeriod;
  revenueXof: number;
  ticketsGenerated: number;
  ticketsUsed: number;
  activeSessions: number;
  previousRevenueXof: number;
  trendPct: number | null;
  byPlan: PlanBreakdown[];
  // Champs additifs (audit/55) — absents si le backend appelé est plus
  // ancien que cette version mobile ; toujours lus avec un repli défensif.
  exactRevenueXof?: number;
  estimatedRevenueXof?: number;
  unknownSalesCount?: number;
  invalidSourceCount?: number;
  dataQuality?: RevenueDataQuality;
};

export type RecentClient = {
  voucherId: string;
  code: string;
  status: VoucherStatus;
  planName: string;
  priceXof: number;
  routerName: string;
  redeemedAt: string | null;
  macAddress: string | null;
  ipAddress: string | null;
  online: boolean;
};

export type AppNotification = {
  id: string;
  type: string;
  title: string;
  body: string;
  voucherId: string | null;
  routerId: string | null;
  read: boolean;
  createdAt: string;
};

export type CreatePlanPayload = {
  name: string;
  durationMinutes: number;
  priceXof: number;
  downloadKbps?: number | null;
  uploadKbps?: number | null;
  dataLimitMb?: number | null;
  sharedUsers?: number;
  expirationMode?: PlanExpiration;
  description?: string;
  codePrefix?: string | null;
  codeLength?: number;
  codeFormat?: PlanCodeFormat;
};

export type UpdatePlanPayload = Partial<CreatePlanPayload> & { publicSaleEnabled?: boolean };

export type VoucherStatus =
  | 'GENERATED'
  | 'ACTIVE'
  | 'USED'
  | 'EXPIRED'
  | 'REVOKED';
export type VoucherSearchItem = {
  id: string;
  code: string;
  status: VoucherStatus;
  batchId: string | null;
  planId: string;
  plan: { name: string; priceXof: number; durationMinutes: number };
  createdAt: string;
  usedAt: string | null;
  expiresAt: string | null;
};
export type VoucherSearchPage = { items: VoucherSearchItem[]; nextCursor: string | null };
export type VoucherReprint = {
  id: string;
  code: string;
  password: string;
  status: VoucherStatus;
  plan: { name: string; priceXof: number; durationMinutes: number };
};
export type VoucherItem = {
  id: string;
  code: string;
  password: string;
  status: VoucherStatus;
  planId: string;
  routerId: string;
  batchId: string | null;
  expiresAt: string | null;
  usedAt: string | null;
  createdAt: string;
  /**
   * Décidé par le backend : le ticket est confirmé côté RouterOS (seul un ticket
   * provisionné peut être distribué). Un voucher présent en base ou GENERATED ne
   * prouve rien.
   */
  provisioned: boolean;
};

export type VoucherLookupResult = VoucherItem & {
  plan: {
    id: string;
    name: string;
    priceXof: number;
    durationMinutes: number;
  } | null;
};

export type RevenueByPeriodItem = {
  month: string;
  year: number;
  monthNum: number;
  totalXof: number;
  transactionCount: number;
  exactXof?: number;
  estimatedXof?: number;
  unknownSalesCount?: number;
  invalidSourceCount?: number;
  dataQuality?: RevenueDataQuality;
};

export type RevenueByRouterItem = {
  routerId: string;
  routerName: string;
  totalXof: number;
  transactionCount: number;
  exactXof?: number;
  estimatedXof?: number;
  unknownSalesCount?: number;
  invalidSourceCount?: number;
  dataQuality?: RevenueDataQuality;
};

// Module Analytics/BI — audit/67. Périodes nommées identiques au backend
// (analytics/dto/analytics.schemas.ts) ; jamais de tenantId côté client.
export type AnalyticsPeriod =
  | 'today'
  | 'yesterday'
  | 'last7days'
  | 'last30days'
  | 'currentWeek'
  | 'currentMonth'
  | 'custom';

export type AnalyticsFilters = {
  period: AnalyticsPeriod;
  from?: string;
  to?: string;
  routerId?: string;
  planId?: string;
};

export type AnalyticsRouterSummary = {
  routerId: string;
  routerName: string;
  revenueXof: number;
  exactRevenueXof: number;
  estimatedRevenueXof: number;
  salesCount: number;
  averageSaleXof: number;
  contributionPercent: number;
  growthPercent: number | null;
  dataQuality: RevenueDataQuality;
};

export type AnalyticsPlanPerformance = {
  planId: string;
  name: string;
  salesCount: number;
  revenueXof: number;
  exactRevenueXof: number;
  estimatedRevenueXof: number;
  revenueContributionPercent: number;
  salesContributionPercent: number;
  averageSaleXof: number;
  routerCount: number;
  growthPercent: number | null;
  dataQuality: RevenueDataQuality;
};

export type AnalyticsHeatmapCell = {
  dayOfWeek: number; // 0=lundi..6=dimanche
  hour: number; // 0-23
  count: number;
  revenueXof?: number; // uniquement salesHeatmap
};

export type AnalyticsOverview = {
  period: { from: string; to: string };
  timezone: string;
  revenueXof: number;
  exactRevenueXof: number;
  estimatedRevenueXof: number;
  salesCount: number;
  averageSaleXof: number;
  unknownSalesCount: number;
  invalidSourceCount: number;
  dataQuality: RevenueDataQuality;
  previousPeriod: { from: string; to: string };
  revenueGrowthPercent: number | null;
  salesGrowthPercent: number | null;
  routersSummary: AnalyticsRouterSummary[];
  topPlans: AnalyticsPlanPerformance[];
  timeSeries: { date: string; revenueXof: number; salesCount: number }[];
  /** `revenueXof` et `comparison` absents des serveurs antérieurs à la 1.2.4. */
  peakHours: { hour: number; sessions: number; sales: number; revenueXof?: number }[];
  comparison?: 'to_date' | 'full';
  lastCalculatedAt: string;
};

export type AnalyticsRouterDetail = {
  routerId: string;
  routerName: string;
  health: string | null;
  period: { from: string; to: string };
  timezone: string;
  revenueXof: number;
  exactRevenueXof: number;
  estimatedRevenueXof: number;
  salesCount: number;
  averageSaleXof: number;
  unknownSalesCount: number;
  invalidSourceCount: number;
  dataQuality: RevenueDataQuality;
  contributionPercent: number;
  growthPercent: number | null;
  plans: {
    planId: string;
    name: string;
    salesCount: number;
    revenueXof: number;
    exactRevenueXof: number;
    estimatedRevenueXof: number;
    dataQuality: RevenueDataQuality;
  }[];
  timeSeries: { date: string; revenueXof: number; salesCount: number }[];
  salesHeatmap: AnalyticsHeatmapCell[];
  sessionsHeatmap: AnalyticsHeatmapCell[];
  sessionsCount: number;
  comparisonToTenantAverage: { averageRouterRevenueXof: number; deltaPercent: number | null };
  lastCalculatedAt: string;
};

export type AnalyticsTraffic = {
  period: { from: string; to: string };
  timezone: string;
  salesHeatmap: AnalyticsHeatmapCell[];
  sessionsHeatmap: AnalyticsHeatmapCell[];
};

export type SessionStats = {
  totalSessions: number;
  activeSessions: number;
  terminatedSessions: number;
  averageDurationMinutes: number | null;
  totalBytesIn: string;
  totalBytesOut: string;
  totalBytes: string;
  byRouter: {
    routerId: string;
    routerName: string;
    sessionCount: number;
    activeSessions: number;
    averageDurationMinutes: number | null;
    bytesIn: string;
    bytesOut: string;
  }[];
  byPlan: {
    planId: string;
    planName: string;
    sessionCount: number;
    averageDurationMinutes: number | null;
    bytesIn: string;
    bytesOut: string;
  }[];
};

// Prévisions BI explicables — audit/73. Liste fermée backend
// (forecast.types.ts) : jamais HIGH par intuition, INSUFFICIENT_DATA
// systématique sous les seuils.
export type ForecastConfidence = 'HIGH' | 'MEDIUM' | 'LOW' | 'INSUFFICIENT_DATA' | 'UNAVAILABLE';
export type ForecastModelName =
  | 'NAIVE'
  | 'MOVING_AVERAGE_7'
  | 'MOVING_AVERAGE_14'
  | 'MOVING_AVERAGE_28'
  | 'WEEKDAY_SEASONAL'
  | 'LINEAR_TREND';

export type ForecastPoint = {
  date: string;
  predicted: number;
  lowerBound: number;
  upperBound: number;
};

export type ForecastResult = {
  metric: 'revenueXof' | 'salesCount';
  points: ForecastPoint[];
  model: ForecastModelName;
  confidence: ForecastConfidence;
  historyStart: string | null;
  historyEnd: string | null;
  trainingPoints: number;
  validationMetric: { mae: number; wape: number | null; bias: number } | null;
  modelComparison: { model: ForecastModelName; mae: number; wape: number | null; bias: number }[];
  calculatedAt: string;
  isForecast: true;
  warnings: string[];
};

export type ForecastOverview = {
  revenueForecast: ForecastResult;
  salesForecast: ForecastResult;
  warnings: string[];
};

export type ForecastTraffic = {
  salesPeakDays: { dayOfWeek: number; averageCount: number }[];
  salesPeakHours: { hour: number; averageCount: number }[];
  sessionsPeakDays: { dayOfWeek: number; averageCount: number }[];
  sessionsPeakHours: { hour: number; averageCount: number }[];
  confidence: ForecastConfidence;
  historyCoverageDays: number;
  insufficientDataReason: string | null;
  calculatedAt: string;
};

export type RouterForecastItem = {
  routerId: string;
  routerName: string;
  currentTrend: 'UP' | 'DOWN' | 'STABLE' | 'UNKNOWN';
  expectedDirection: 'UP' | 'DOWN' | 'STABLE' | 'UNKNOWN';
  forecastRevenueXof: number | null;
  forecastSalesCount: number | null;
  confidence: ForecastConfidence;
  warning: string | null;
};

export type PlanForecastItem = {
  planId: string;
  name: string;
  salesTrend: 'UP' | 'DOWN' | 'STABLE' | 'UNKNOWN';
  revenueTrend: 'UP' | 'DOWN' | 'STABLE' | 'UNKNOWN';
  expectedDemand: number | null;
  confidence: ForecastConfidence;
  warning: string | null;
};

export type BusinessInsight = {
  type: string;
  title: string;
  observation: string;
  evidence: string;
  period: { from: string; to: string };
  confidence: ForecastConfidence;
  recommendedAction: string | null;
  limitations: string;
};

export type InvoiceItem = {
  id: string;
  number: string;
  status: 'DRAFT' | 'SENT' | 'PAID' | 'OVERDUE';
  subtotalXof: number;
  taxXof: number;
  totalXof: number;
  periodStart: string;
  periodEnd: string;
  dueDate: string | null;
  createdAt: string;
};

export type VoucherSessionInfo = {
  status: 'ACTIVE' | 'TERMINATED' | 'EXPIRED';
  startedAt: string;
  lastSeenAt: string | null;
  terminatedAt: string | null;
  bytesIn: string;
  bytesOut: string;
  macAddress: string | null;
  ipAddress: string | null;
};

import type { TicketState } from './ticketVerification';

export type VoucherVerificationResult = {
  source: 'SAAS' | 'LEGACY';
  voucherId: string | null;
  routerId: string | null;
  code: string;
  status: VoucherStatus;
  canLogin: boolean;
  planName: string;
  durationMinutes: number;
  /** Durée technique du forfait (Plan.durationMinutes × 60), la même que `limit-uptime` envoyé au routeur. */
  durationSeconds: number;
  priceXof: number;
  routerName: string | null;
  /** Date de création du ticket. */
  createdAt: string;
  /** Première connexion réelle (écrite une seule fois par la synchronisation), null = jamais utilisé. */
  usedAt: string | null;
  /** Première connexion + durée du forfait (calculée par le backend). Null tant que le ticket n'a jamais servi. */
  expiresAt: string | null;
  /** Heure du serveur au moment de la réponse (correction d'écart d'horloge pour le compteur local). */
  serverNow: string;
  /** Confirmé côté RouterOS (décidé par le backend). */
  provisioned: boolean;
  /** État métier calculé par le backend (voir ticketVerification.ts). */
  state: TicketState;
  session: VoucherSessionInfo | null;
  message: string;
};

export type UserProfile = {
  id: string;
  name: string;
  sharedUsers: number;
  rateLimit: string | null;
};

export type RouterInterface = { name: string; type: string; running?: boolean };
export type HotspotServer = { id: string; name: string; interface: string };
export type HotspotSettings = {
  idleTimeoutMinutes: number | null;
  dnsName: string | null;
};

export type IpBindingType = 'bypassed' | 'blocked' | 'regular';
export type IpBinding = {
  id: string;
  macAddress: string;
  ipAddress?: string;
  server?: string;
  type: IpBindingType;
  comment?: string;
};
export type CreateIpBindingPayload = {
  macAddress: string;
  ipAddress?: string;
  server?: string;
  type: IpBindingType;
  comment?: string;
};

export type VaultEntry = {
  id: string;
  fileName: string;
  sizeByte: number;
  createdAt: string;
};

export type VoucherBatchStatus =
  | 'PENDING'
  | 'GENERATING'
  | 'COMPLETED'
  | 'PARTIAL_SUCCESS'
  | 'FAILED';
export type VoucherBatch = {
  id: string;
  seq: number;
  planId: string;
  routerId: string;
  /** Demandés. */
  quantity: number;
  /** Compteur de workflow historique : NE PAS l'afficher comme nombre de tickets. */
  generated: number;
  /** Tickets réellement présents en base. */
  voucherCount: number;
  /** Tickets confirmés côté RouterOS = réellement disponibles. */
  provisionedCount: number;
  /** Tickets confirmés et jamais utilisés : il en reste à vendre. Absent sur un serveur plus ancien. */
  sellableCount?: number;
  status: VoucherBatchStatus;
  createdAt: string;
  completedAt: string | null;
  plan: { name: string; priceXof: number };
};

export interface RouterImportPreview {
  totalOnRouter: number;
  importable: number;
  alreadyInMikrolan: number;
  alreadyUsed: number;
  disabled: number;
  invalid: number;
  byPlan: { planId: string; planName: string; profile: string; count: number }[];
  unmatchedProfiles: { profile: string; count: number; reason: 'NO_PLAN' | 'SEVERAL_PLANS' }[];
}

/** Ticket lu sur le routeur par le mobile (LAN), candidat à l'import. */
export interface RouterImportLanItem {
  mikrotikId: string;
  name: string;
  password: string;
  profile: string;
}

export interface RouterImportResult extends RouterImportPreview {
  imported: number;
  batchIds: string[];
}

export type BatchDeletionPreview = {
  batchId: string | null;
  total: number;
  /** Jamais utilisés ou déjà annulés — seront supprimés. */
  eligible: number;
  /** Déjà vendus (revenu compté) mais sans client connecté — conservés. */
  keptForHistory: number;
  /** Déjà vendus ET un client est connecté maintenant — conservés. */
  connectedNow: number;
};

export type BulkDeletionResult = {
  analyzed: number;
  deleted: number;
  protectedActive: number;
  keptForHistory: number;
  connectedNow: number;
  routerCleanupFailed: number;
};

export type LiveSession = {
  id: string; // RouterOS .id
  user: string;
  ipAddress: string | null;
  macAddress: string | null;
  bytesIn: string;
  bytesOut: string;
  uptime: string | null;
};

/**
 * Snapshot mutualisé servi par RouterGateway (`GET /routers/:id/remote/live`,
 * P0 Realtime Router Phase 1 — backend figé). `sessions` n'est présent que si
 * cet appel (ou un appel concurrent réchauffant le même cache) a demandé
 * `want=sessions`/`both` ; sinon `null`, jamais un tableau vide trompeur.
 */
export type RouterLiveData = {
  routerId: string;
  lastSuccessAt: number;
  health: 'ONLINE' | 'OFFLINE' | 'UNKNOWN';
  routerOsState?: 'RESPONSIVE' | 'SLOW' | 'UNREACHABLE' | 'UNKNOWN';
  tunnelState?: 'ACTIVE' | 'DOWN' | 'UNKNOWN';
  sessionsUpdatedAt?: number | null;
  statsUpdatedAt?: number | null;
  sessionsAgeMs?: number | null;
  statsAgeMs?: number | null;
  cpuPercent: number | null;
  memoryUsedMb: number | null;
  memoryTotalMb: number | null;
  uptime: string | null;
  rosVersion: string | null;
  boardName: string | null;
  sessionCount: number | null;
  sessions: LiveSession[] | null;
  ageMs: number;
  stale: boolean;
  refreshing: boolean;
  lastError: string | null;
};

// RouterOS push params returned for LOCAL routers so the app pushes over the LAN.
export type VoucherPushParams = {
  userProfile: string;
  rateLimit?: string;
  sharedUsers?: number;
  limitUptime: string;
  limitBytesTotal?: number;
  comment: string;
};

export type GenerateResult = {
  batchId: string;
  batchSeq: number;
  // Reflète exactement le backend : routeur LOCAL => `GENERATING` (le mobile doit pousser en LAN).
  batchStatus: 'GENERATING' | 'COMPLETED' | 'PARTIAL_SUCCESS' | 'FAILED';
  pushedByServer: boolean;
  pushedCount: number;
  totalCount: number;
  push?: VoucherPushParams;
  vouchers: VoucherItem[];
  // RADIUS partagé non entièrement provisionné : lot créé mais aucun ticket
  // distribuable. `routers` = identités des routeurs à rallumer.
  distributionBlock?: { reason: 'RADIUS_LINK_INCOMPLETE'; routers: string[] };
  // RADIUS partagé partiellement provisionné : le lot EST créé et distribuable
  // ici, mais d'autres routeurs du lien ne sont pas encore configurés pour le
  // partage (roaming pas encore possible sur eux). Non bloquant.
  distributionWarning?: { reason: 'RADIUS_LINK_PARTIAL'; routers: string[] };
};

export type CreateRouterPayload = {
  identity: string;
  alias?: string;
  model?: string;
  localAddress?: string;
  mode?: ManagementMode;
  credentials?: RouterCredentials;
};

export type UpdateRouterPayload = {
  alias?: string | null;
  model?: string | null;
  localAddress?: string | null;
  mode?: ManagementMode;
  credentials?: RouterCredentials | null;
  pushNotifications?: boolean;
};

const DEFAULT_API_BASE_URL =
  process.env.EXPO_PUBLIC_API_BASE_URL?.trim() ||
  (__DEV__ ? 'http://10.0.2.2:3001/api' : 'https://api.mikrolan.net/api');

let apiBaseUrl = normalizeApiBaseUrl(DEFAULT_API_BASE_URL);
let accessToken: string | null = null;
let refreshToken: string | null = null;

type ApiEvents = {
  onUnauthorized?: () => void;
  onTokensChanged?: (tokens: AuthTokens | null) => void;
};
const apiEvents: ApiEvents = {};
let refreshInFlight: Promise<AuthTokens | null | 'transient'> | null = null;

function looksLikeIpOrLocalhost(value: string): boolean {
  return /^(localhost|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(?:\/|$)/i.test(value);
}

export function normalizeApiBaseUrl(input: string): string {
  const raw = input.trim();
  if (!raw) return normalizeApiBaseUrl(DEFAULT_API_BASE_URL);

  const withProtocol = /^https?:\/\//i.test(raw)
    ? raw
    : __DEV__ && looksLikeIpOrLocalhost(raw)
      ? `http://${raw}`
      : `https://${raw}`;

  const parsed = new URL(withProtocol);
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (!pathname) pathname = '/api';
  parsed.pathname = pathname;
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString().replace(/\/$/, '');
}

async function persistTokens(tokens: AuthTokens | null): Promise<void> {
  if (!tokens) {
    await deleteStoredValue(AUTH_TOKENS_KEY);
    await deleteStoredValue(ACCESS_TOKEN_KEY);
    await deleteStoredValue(REFRESH_TOKEN_KEY);
    return;
  }
  // Écriture atomique : une seule valeur. Un crash ne peut plus laisser un ancien
  // refresh orphelin qui serait rejoué au démarrage (→ révocation de famille).
  await setStoredValue(AUTH_TOKENS_KEY, serializeTokens(tokens));
  // Purge des clés héritées : plus aucune lecture ne doit retomber sur un ancien jeton.
  await deleteStoredValue(ACCESS_TOKEN_KEY);
  await deleteStoredValue(REFRESH_TOKEN_KEY);
}

export async function bootstrapApiState(): Promise<void> {
  const [storedBaseUrl, storedTokens, legacyAccess, legacyRefresh] = await Promise.all([
    getStoredValue(API_BASE_URL_KEY),
    getStoredValue(AUTH_TOKENS_KEY),
    getStoredValue(ACCESS_TOKEN_KEY),
    getStoredValue(REFRESH_TOKEN_KEY),
  ]);
  if (storedBaseUrl) {
    const normalized = normalizeApiBaseUrl(storedBaseUrl);
    // A stored URL surviving an overwrite install (SecureStore isn't cleared
    // unless the app is fully uninstalled) can point at a retired VPS/port
    // from a previous migration. In production there is only one valid host,
    // so anything else is stale by definition — no need to enumerate every
    // past bad value. __DEV__ keeps its stored value untouched since the
    // debug URL field intentionally targets emulator/LAN hosts.
    const stale =
      !__DEV__ &&
      new URL(normalized).host !== new URL(normalizeApiBaseUrl(DEFAULT_API_BASE_URL)).host;
    apiBaseUrl = stale ? normalizeApiBaseUrl(DEFAULT_API_BASE_URL) : normalized;
    if (stale) await deleteStoredValue(API_BASE_URL_KEY);
  }
  const current = parseStoredTokens(storedTokens);
  if (current) {
    accessToken = current.accessToken;
    refreshToken = current.refreshToken;
  } else if (legacyAccess && legacyRefresh) {
    // Migration depuis l'ancien format à deux clés : réécriture atomique.
    accessToken = legacyAccess;
    refreshToken = legacyRefresh;
    await persistTokens({ accessToken: legacyAccess, refreshToken: legacyRefresh, expiresIn: 0 });
  } else {
    accessToken = null;
    refreshToken = null;
  }
}

export function setApiEventHandlers(handlers: ApiEvents): void {
  apiEvents.onUnauthorized = handlers.onUnauthorized;
  apiEvents.onTokensChanged = handlers.onTokensChanged;
}

export function getApiBaseUrl(): string {
  return apiBaseUrl;
}

export async function setApiBaseUrl(nextBaseUrl: string): Promise<string> {
  const normalized = normalizeApiBaseUrl(nextBaseUrl);
  apiBaseUrl = normalized;
  await setStoredValue(API_BASE_URL_KEY, normalized);
  return normalized;
}

export function getAuthTokens(): AuthTokens | null {
  if (!accessToken || !refreshToken) return null;
  return { accessToken, refreshToken, expiresIn: 0 };
}

export async function setAuthTokens(tokens: AuthTokens): Promise<void> {
  accessToken = tokens.accessToken;
  refreshToken = tokens.refreshToken;
  await persistTokens(tokens);
  apiEvents.onTokensChanged?.(tokens);
}

export async function clearAuthTokens(triggerUnauthorized = false): Promise<void> {
  accessToken = null;
  refreshToken = null;
  await persistTokens(null);
  apiEvents.onTokensChanged?.(null);
  if (triggerUnauthorized) apiEvents.onUnauthorized?.();
}

function unwrap<T>(response: { data: ApiEnvelope<T> }): T {
  return response.data.data;
}

async function refreshTokens(): Promise<AuthTokens | null | 'transient'> {
  if (!refreshToken) return null;
  try {
    const response = await axios.post<ApiEnvelope<AuthTokens>>(
      `${apiBaseUrl}/auth/refresh`,
      { refreshToken },
      { timeout: 15000, headers: { 'Content-Type': 'application/json' } },
    );
    const next = unwrap(response);
    await setAuthTokens(next);
    return next;
  } catch (err) {
    // Réseau coupé, délai dépassé ou panne serveur : la session reste valable, on ne déconnecte pas.
    const action = classifyRefreshError(err);
    if (action === 'transient') return 'transient';
    if (action === 'purge') await clearAuthTokens(true);
    return null;
  }
}

type RetryableConfig = AxiosRequestConfig & { _retry?: boolean };

const apiClient: AxiosInstance = axios.create({
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
});

apiClient.interceptors.request.use((config) => {
  config.baseURL = apiBaseUrl;
  if (!config.headers) config.headers = new AxiosHeaders();
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`;
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const errorCode = (error.response?.data as { errorCode?: unknown } | undefined)?.errorCode;
    if (isReauthChallenge(error.response?.status, errorCode)) return Promise.reject(error);
    const original = error.config as RetryableConfig | undefined;
    if (
      error.response?.status === 401 &&
      original &&
      !original._retry &&
      refreshToken
    ) {
      original._retry = true;
      const isInitiator = !refreshInFlight;
      refreshInFlight ??= refreshTokens().finally(() => {
        refreshInFlight = null;
      });
      const refreshed = await refreshInFlight;
      const outcome = interceptorRefreshOutcome(refreshed, isInitiator);
      if (outcome !== 'retry' || !refreshed || refreshed === 'transient') {
        if (outcome === 'purge-and-reject') await clearAuthTokens(true);
        if (refreshed === 'transient') {
          // Refresh TRANSITOIRE (serveur injoignable / 5xx, ex. redéploiement) :
          // ne PAS propager le 401 brut, sinon le bootstrap le prend pour un rejet
          // d'auth → faux logout. On rejette une erreur marquée transitoire pour
          // que la session soit conservée + écran Réessayer.
          return Promise.reject(
            Object.assign(new Error('refresh_transient'), {
              isTransient: true as const,
              cause: error,
            }),
          );
        }
        return Promise.reject(error);
      }
      original.headers = original.headers ?? {};
      (original.headers as Record<string, string>).Authorization =
        `Bearer ${refreshed.accessToken}`;
      return apiClient(original);
    }
    if (error.response?.status === 401) await clearAuthTokens(true);
    return Promise.reject(error);
  },
);

export type RouterLinkAuthMode = 'DIRECT' | 'RADIUS';
export type RouterLinkStatus = 'ACTIVE' | 'ARCHIVED';

/** Membre d'un lien : un routeur rattaché, avec son état de provisioning RADIUS. */
export type RouterLinkMemberView = {
  routerId: string;
  /** Date de confirmation RADIUS (null tant que le routeur n'est pas provisionné). */
  radiusReadyAt: string | null;
  router: { identity: string; alias: string | null; mode: 'LOCAL' | 'REMOTE' };
};

/** Lien de routeurs (hotspot mutualisé, quota partagé). Aucun secret exposé. */
export type RouterLinkView = {
  id: string;
  name: string;
  slug: string;
  status: RouterLinkStatus;
  authMode: RouterLinkAuthMode;
  /** Quota DATA partagé du lien, en Mo. Null = illimité. */
  linkQuotaMb: number | null;
  createdAt: string;
  updatedAt: string;
  routers: RouterLinkMemberView[];
};

/** Conso partagée d'un lien. BigInt sérialisés en string par l'API. */
export type RouterLinkUsage = {
  usedBytes: string;
  quotaBytes: string | null;
  activeSessions: number;
};

export const api = {
  legal: {
    async versions(): Promise<LegalVersions> {
      const res = await apiClient.get<ApiEnvelope<LegalVersions>>('/legal/versions');
      return unwrap(res);
    },
  },
  remoteAccess: {
    async authorization(): Promise<RemoteAccessAuthorization> {
      const res = await apiClient.get<ApiEnvelope<RemoteAccessAuthorization>>(
        '/remote-access/authorization',
      );
      return unwrap(res);
    },
    async accept(version: string): Promise<RemoteAccessAuthorization> {
      const res = await apiClient.post<ApiEnvelope<RemoteAccessAuthorization>>(
        '/remote-access/authorization/accept',
        { version },
      );
      return unwrap(res);
    },
    async revoke(): Promise<{ revoked: boolean; revokedPeers: number }> {
      const res = await apiClient.post<ApiEnvelope<{ revoked: boolean; revokedPeers: number }>>(
        '/remote-access/authorization/revoke',
      );
      return unwrap(res);
    },
  },
  auth: {
    async signup(
      tenantName: string,
      email: string,
      password: string,
      legal: { termsVersion: string; privacyVersion: string; regulatoryAttestation: boolean },
      country?: string,
    ): Promise<AuthTokens> {
      const res = await apiClient.post<ApiEnvelope<AuthTokens>>('/auth/signup', {
        tenantName,
        email,
        password,
        ...legal,
        ...(country && { country }),
      });
      return unwrap(res);
    },
    async acceptLegal(legal: {
      termsVersion: string;
      privacyVersion: string;
      regulatoryAttestation: boolean;
    }): Promise<{ accepted: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ accepted: boolean }>>('/auth/legal-consent', legal);
      return unwrap(res);
    },
    async login(email: string, password: string): Promise<AuthTokens> {
      const res = await apiClient.post<ApiEnvelope<AuthTokens>>('/auth/login', {
        email,
        password,
      });
      return unwrap(res);
    },
    async googleLogin(idToken: string, nonce?: string): Promise<AuthTokens> {
      const res = await apiClient.post<ApiEnvelope<AuthTokens>>('/auth/google', {
        idToken,
        ...(nonce ? { nonce } : {}),
      });
      return unwrap(res);
    },
    async appleLogin(
      identityToken: string,
      nonce?: string,
      fullName?: string,
    ): Promise<AuthTokens> {
      const res = await apiClient.post<ApiEnvelope<AuthTokens>>('/auth/apple', {
        identityToken,
        ...(nonce ? { nonce } : {}),
        ...(fullName ? { fullName } : {}),
      });
      return unwrap(res);
    },
    async me(): Promise<Me> {
      const res = await apiClient.get<ApiEnvelope<Me>>('/auth/me');
      return unwrap(res);
    },
    // Variante dédiée au bootstrap : accepte un AbortSignal (échéance dure).
    // Séparée de `me` pour ne pas altérer sa signature utilisée comme queryFn
    // React Query (qui reçoit un QueryFunctionContext, pas un AbortSignal).
    async meWithSignal(signal: AbortSignal): Promise<Me> {
      const res = await apiClient.get<ApiEnvelope<Me>>('/auth/me', { signal });
      return unwrap(res);
    },
    async updateProfile(payload: {
      name?: string | null;
      country?: string | null;
    }): Promise<Me['user']> {
      const res = await apiClient.patch<ApiEnvelope<Me['user']>>(
        '/auth/me',
        payload,
      );
      return unwrap(res);
    },
    async dismissCountryReminder(): Promise<{ dismissed: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ dismissed: boolean }>>('/auth/dismiss-country-reminder');
      return unwrap(res);
    },
    async changePassword(
      currentPassword: string,
      newPassword: string,
    ): Promise<void> {
      await apiClient.post('/auth/change-password', {
        currentPassword,
        newPassword,
      });
    },
    async logout(): Promise<void> {
      await apiClient.delete('/auth/push-token').catch(swallow('logout.push-token'));
      if (!refreshToken) return;
      await apiClient.post('/auth/logout', { refreshToken });
    },
    async updateNotifications(enabled: boolean): Promise<void> {
      await apiClient.patch('/auth/me/notifications', { enabled });
    },
    async logoutAllSessions(): Promise<void> {
      await apiClient.post('/auth/logout-all');
    },
    async setPassword(password: string): Promise<void> {
      await apiClient.post('/auth/set-password', { password });
    },
    async deleteAccount(opts: {
      password?: string;
      googleIdToken?: string;
      appleIdentityToken?: string;
      appleNonce?: string;
      totpCode?: string;
    }): Promise<void> {
      await apiClient.delete('/auth/me', { data: opts });
    },
    async registerPushToken(token: string): Promise<void> {
      await apiClient.post('/auth/push-token', { token });
    },
    async requestPasswordReset(email: string): Promise<void> {
      await apiClient.post('/auth/password-reset/request', { email });
    },
    async confirmPasswordReset(
      email: string,
      code: string,
      newPassword: string,
    ): Promise<void> {
      await apiClient.post('/auth/password-reset/confirm', {
        email,
        code,
        newPassword,
      });
    },
    async verifyEmail(email: string, code: string): Promise<void> {
      await apiClient.post('/auth/verify-email', { email, code });
    },
    /** Demande de changement d'e-mail : code envoyé à la nouvelle adresse. */
    async requestEmailChange(
      newEmail: string,
      password: string,
      totpCode?: string,
    ): Promise<void> {
      await apiClient.post('/auth/change-email/request', {
        newEmail,
        password,
        ...(totpCode ? { totpCode } : {}),
      });
    },
    async confirmEmailChange(code: string): Promise<{ changed: boolean; email: string }> {
      const res = await apiClient.post<ApiEnvelope<{ changed: boolean; email: string }>>(
        '/auth/change-email/confirm',
        { code },
      );
      return unwrap(res);
    },
    async resendVerification(email: string): Promise<void> {
      await apiClient.post('/auth/resend-verification', { email });
    },
  },

  routerLinks: {
    async list(): Promise<RouterLinkView[]> {
      const res = await apiClient.get<ApiEnvelope<RouterLinkView[]>>('/router-links');
      return unwrap(res);
    },
    async get(id: string): Promise<RouterLinkView> {
      const res = await apiClient.get<ApiEnvelope<RouterLinkView>>(`/router-links/${id}`);
      return unwrap(res);
    },
    async create(payload: {
      name: string;
      authMode: RouterLinkAuthMode;
      routerIds: string[];
      linkQuotaMb?: number | null;
    }): Promise<RouterLinkView> {
      const res = await apiClient.post<ApiEnvelope<RouterLinkView>>(
        '/router-links',
        payload,
      );
      return unwrap(res);
    },
    async usage(id: string): Promise<RouterLinkUsage> {
      const res = await apiClient.get<ApiEnvelope<RouterLinkUsage>>(
        `/router-links/${id}/usage`,
      );
      return unwrap(res);
    },
    async setQuota(id: string, linkQuotaMb: number | null): Promise<RouterLinkView> {
      const res = await apiClient.patch<ApiEnvelope<RouterLinkView>>(
        `/router-links/${id}/quota`,
        { linkQuotaMb },
      );
      return unwrap(res);
    },
    async rename(id: string, name: string): Promise<RouterLinkView> {
      const res = await apiClient.patch<ApiEnvelope<RouterLinkView>>(
        `/router-links/${id}`,
        { name },
      );
      return unwrap(res);
    },
    async addMembers(id: string, routerIds: string[]): Promise<RouterLinkView> {
      const res = await apiClient.post<ApiEnvelope<RouterLinkView>>(
        `/router-links/${id}/members`,
        { routerIds },
      );
      return unwrap(res);
    },
    async removeMember(id: string, routerId: string): Promise<RouterLinkView> {
      const res = await apiClient.delete<ApiEnvelope<RouterLinkView>>(
        `/router-links/${id}/members/${routerId}`,
      );
      return unwrap(res);
    },
    async remove(id: string): Promise<void> {
      await apiClient.delete(`/router-links/${id}`);
    },
    async activate(id: string): Promise<{ total: number; ready: number }> {
      const res = await apiClient.post<ApiEnvelope<{ total: number; ready: number }>>(
        `/router-links/${id}/activate`,
      );
      return unwrap(res);
    },
    async deactivate(id: string): Promise<void> {
      await apiClient.post(`/router-links/${id}/deactivate`);
    },
  },

  routers: {
    async list(): Promise<RouterItem[]> {
      const res = await apiClient.get<ApiEnvelope<RouterItem[]>>('/routers');
      return unwrap(res);
    },
    async get(id: string): Promise<RouterItem> {
      const res = await apiClient.get<ApiEnvelope<RouterItem>>(`/routers/${id}`);
      return unwrap(res);
    },
    async create(payload: CreateRouterPayload): Promise<RouterItem> {
      const res = await apiClient.post<ApiEnvelope<RouterItem>>(
        '/routers',
        payload,
      );
      return unwrap(res);
    },
    async update(id: string, payload: UpdateRouterPayload): Promise<RouterItem> {
      const res = await apiClient.patch<ApiEnvelope<RouterItem>>(
        `/routers/${id}`,
        payload,
      );
      return unwrap(res);
    },
    async remove(id: string): Promise<{ deleted: boolean }> {
      const res = await apiClient.delete<ApiEnvelope<{ deleted: boolean }>>(
        `/routers/${id}`,
      );
      return unwrap(res);
    },
    async updateTicketTemplate(
      id: string,
      template: TicketTemplate,
    ): Promise<RouterItem> {
      const res = await apiClient.patch<ApiEnvelope<RouterItem>>(
        `/routers/${id}/ticket-template`,
        template,
      );
      return unwrap(res);
    },
    async remoteStatus(id: string): Promise<RemoteStatus> {
      const res = await apiClient.get<ApiEnvelope<RemoteStatus>>(
        `/routers/${id}/remote`,
      );
      return unwrap(res);
    },
    /**
     * Source unique pour un routeur REMOTE (CPU/RAM/uptime/sessionCount, et la
     * liste des sessions si `want` la demande) : mutualisée côté serveur
     * (RouterGateway), jamais une connexion RouterOS indépendante par écran.
     */
    async remoteLive(id: string, want?: 'stats' | 'sessions' | 'both'): Promise<RouterLiveData> {
      const res = await apiClient.get<ApiEnvelope<RouterLiveData>>(
        `/routers/${id}/remote/live${want ? `?want=${want}` : ''}`,
      );
      return unwrap(res);
    },
    async provisionRemote(
      id: string,
      servicePorts?: Partial<ServicePorts>,
    ): Promise<ProvisionBundle> {
      const res = await apiClient.post<ApiEnvelope<ProvisionBundle>>(
        `/routers/${id}/remote/provision`,
        servicePorts ?? {},
      );
      return unwrap(res);
    },
    /** Ouvre une fenêtre temporaire (IP de l'appelant) pour WebFig/SSH/Winbox. */
    async openRemoteAccess(
      id: string,
    ): Promise<{ expiresAt: string; accessUrls: RemoteAccessUrls | null }> {
      const res = await apiClient.post<
        ApiEnvelope<{ expiresAt: string; accessUrls: RemoteAccessUrls | null }>
      >(`/routers/${id}/remote/open-access`);
      return unwrap(res);
    },
    /**
     * Ouvre une fenêtre d'accès distant en mode explicite.
     * - DIRECT : ports hauts VPS (anciens APK, desktop) → `accessUrls`.
     * - TUNNEL : accès uniquement par le 443 (WiFi filtrant) → `tunnel` (ticket).
     */
    async openAccess(
      id: string,
      durationMinutes: number,
      mode: AccessMode,
    ): Promise<OpenAccessResult> {
      const res = await apiClient.post<ApiEnvelope<OpenAccessResult>>(
        `/routers/${id}/remote/open-access`,
        { durationMinutes, mode },
      );
      return unwrap(res);
    },
    /** Ferme la fenêtre d'accès distant (et la session tunnel côté backend). */
    async closeAccess(id: string): Promise<void> {
      await apiClient.post<ApiEnvelope<unknown>>(`/routers/${id}/remote/close-access`);
    },
    async activateRemote(id: string): Promise<{ activated: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ activated: boolean }>>(
        `/routers/${id}/remote/activate`,
      );
      return unwrap(res);
    },
    async cancelProvision(id: string): Promise<{ cancelled: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ cancelled: boolean }>>(
        `/routers/${id}/remote/cancel`,
      );
      return unwrap(res);
    },
    async rebootRemote(id: string): Promise<{ rebooted: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ rebooted: boolean }>>(
        `/routers/${id}/remote/reboot`,
      );
      return unwrap(res);
    },
    async configureHotspot(
      id: string,
      payload: { interface: string; network?: string; dns?: string },
    ): Promise<{ configured: boolean; gateway: string; network: string }> {
      const res = await apiClient.post<
        ApiEnvelope<{ configured: boolean; gateway: string; network: string }>
      >(`/routers/${id}/hotspot/configure`, payload);
      return unwrap(res);
    },
    async listUserProfiles(id: string): Promise<UserProfile[]> {
      const res = await apiClient.get<ApiEnvelope<UserProfile[]>>(
        `/routers/${id}/hotspot/user-profiles`,
      );
      return unwrap(res);
    },
    async updateUserProfile(
      id: string,
      profileId: string,
      patch: { name?: string; sharedUsers?: number; rateLimit?: string | null },
    ): Promise<{ updated: boolean }> {
      const res = await apiClient.patch<ApiEnvelope<{ updated: boolean }>>(
        `/routers/${id}/hotspot/user-profiles/${encodeURIComponent(profileId)}`,
        patch,
      );
      return unwrap(res);
    },
    async deleteUserProfile(
      id: string,
      profileId: string,
    ): Promise<{ deleted: boolean }> {
      const res = await apiClient.delete<ApiEnvelope<{ deleted: boolean }>>(
        `/routers/${id}/hotspot/user-profiles/${encodeURIComponent(profileId)}`,
      );
      return unwrap(res);
    },
    async listInterfaces(id: string): Promise<RouterInterface[]> {
      const res = await apiClient.get<ApiEnvelope<RouterInterface[]>>(
        `/routers/${id}/hotspot/interfaces`,
      );
      return unwrap(res);
    },
    async listIpBindings(id: string): Promise<IpBinding[]> {
      const res = await apiClient.get<ApiEnvelope<IpBinding[]>>(
        `/routers/${id}/hotspot/ip-bindings`,
      );
      return unwrap(res);
    },
    async addIpBinding(
      id: string,
      payload: CreateIpBindingPayload,
    ): Promise<IpBinding> {
      const res = await apiClient.post<ApiEnvelope<IpBinding>>(
        `/routers/${id}/hotspot/ip-bindings`,
        payload,
      );
      return unwrap(res);
    },
    async updateIpBinding(
      id: string,
      bindingId: string,
      payload: Partial<CreateIpBindingPayload>,
    ): Promise<IpBinding> {
      const res = await apiClient.patch<ApiEnvelope<IpBinding>>(
        `/routers/${id}/hotspot/ip-bindings/${bindingId}`,
        payload,
      );
      return unwrap(res);
    },
    async removeIpBinding(
      id: string,
      bindingId: string,
    ): Promise<{ removed: boolean }> {
      const res = await apiClient.delete<ApiEnvelope<{ removed: boolean }>>(
        `/routers/${id}/hotspot/ip-bindings/${bindingId}`,
      );
      return unwrap(res);
    },
    async getInternetSharing(id: string): Promise<{ blocked: boolean }> {
      const res = await apiClient.get<ApiEnvelope<{ blocked: boolean }>>(
        `/routers/${id}/hotspot/internet-sharing`,
      );
      return unwrap(res);
    },
    async setInternetSharing(
      id: string,
      blocked: boolean,
    ): Promise<{ blocked: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ blocked: boolean }>>(
        `/routers/${id}/hotspot/internet-sharing`,
        { blocked },
      );
      return unwrap(res);
    },
    async getHotspotSettings(
      id: string,
      server = 'hotspot1',
    ): Promise<HotspotSettings> {
      const res = await apiClient.get<ApiEnvelope<HotspotSettings>>(
        `/routers/${id}/hotspot/settings`,
        { params: { server } },
      );
      return unwrap(res);
    },
    async updateHotspotSettings(
      id: string,
      payload: {
        server?: string;
        idleTimeoutMinutes?: number | null;
        dnsName?: string | null;
      },
    ): Promise<HotspotSettings> {
      const res = await apiClient.patch<ApiEnvelope<HotspotSettings>>(
        `/routers/${id}/hotspot/settings`,
        payload,
      );
      return unwrap(res);
    },
    async generateVouchers(
      id: string,
      payload: { planId: string; quantity: number },
      options?: { idempotencyKey?: string },
    ): Promise<{ status: number; data: GenerateResult; retryAfter: string | null }> {
      const headers: Record<string, string> = {};
      // Header optionnel : si fourni, le backend dédoublonne par (tenant, clé).
      // Un retry après timeout/202 doit réutiliser la MÊME clé.
      if (options?.idempotencyKey) {
        headers['Idempotency-Key'] = options.idempotencyKey;
      }
      const res = await apiClient.post<ApiEnvelope<GenerateResult>>(
        `/routers/${id}/vouchers/generate`,
        payload,
        Object.keys(headers).length > 0 ? { headers } : undefined,
      );
      const retryAfterRaw = res.headers?.['retry-after'] ?? res.headers?.['Retry-After'];
      const retryAfter =
        typeof retryAfterRaw === 'string'
          ? retryAfterRaw
          : Array.isArray(retryAfterRaw) && retryAfterRaw.length > 0
            ? String(retryAfterRaw[0])
            : null;
      return { status: res.status, data: unwrap(res), retryAfter };
    },
    async confirmVouchers(
      id: string,
      payload: {
        batchId: string;
        items: { id: string; mikrotikId: string }[];
        /** Identité RouterOS réellement lue sur le MikroTik joint (le serveur la compare à celle du routeur). */
        observedRouterIdentity?: string;
      },
    ): Promise<{ confirmed: number }> {
      const res = await apiClient.post<ApiEnvelope<{ confirmed: number }>>(
        `/routers/${id}/vouchers/confirm`,
        payload,
      );
      return unwrap(res);
    },
    async reportPushFailure(
      id: string,
      payload: { batchId: string; reason: string; errorCode?: string; pushedCount?: number },
    ): Promise<{ recorded: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ recorded: boolean }>>(
        `/routers/${id}/vouchers/push-failure`,
        payload,
      );
      return unwrap(res);
    },
    async recordEvent(
      id: string,
      payload: { kind: ClientEventKind; outcome: EventOutcome; errorCode?: string; message?: string },
    ): Promise<{ recorded: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ recorded: boolean }>>(
        `/routers/${id}/events`,
        payload,
      );
      return unwrap(res);
    },
    async listVouchers(
      id: string,
      params?: { status?: VoucherStatus; batchId?: string; includeUnprovisioned?: boolean },
    ): Promise<VoucherItem[]> {
      const res = await apiClient.get<ApiEnvelope<VoucherItem[]>>(
        `/routers/${id}/vouchers`,
        { params },
      );
      return unwrap(res);
    },
    /** Recherche paginée (curseur) par préfixe de code ; ne renvoie jamais le mot de passe. */
    async searchVouchers(
      id: string,
      params: { q?: string; status?: VoucherStatus; batchId?: string; limit?: number; cursor?: string },
    ): Promise<VoucherSearchPage> {
      const res = await apiClient.get<ApiEnvelope<VoucherSearchPage>>(`/routers/${id}/vouchers/search`, { params });
      return unwrap(res);
    },
    /** Réimpression d'un ticket précis (journalisée côté serveur). 409 si révoqué ou déjà utilisé hors propriétaire. */
    async reprintVoucher(id: string, voucherId: string): Promise<VoucherReprint> {
      const res = await apiClient.post<ApiEnvelope<VoucherReprint>>(`/routers/${id}/vouchers/${voucherId}/reprint`);
      return unwrap(res);
    },
    async listBatches(id: string): Promise<VoucherBatch[]> {
      const res = await apiClient.get<ApiEnvelope<VoucherBatch[]>>(
        `/routers/${id}/vouchers/batches`,
      );
      return unwrap(res);
    },
    // Répartition par statut d'un lot, à afficher avant confirmation de
    // suppression — { total, eligible, keptForHistory, connectedNow }.
    async previewBatchDeletion(id: string, batchId: string): Promise<BatchDeletionPreview> {
      const res = await apiClient.get<ApiEnvelope<BatchDeletionPreview>>(
        `/routers/${id}/vouchers/batches/${batchId}/deletion-preview`,
      );
      return unwrap(res);
    },
    // Suppression définitive des tickets éligibles du lot (DB + hotspot
    // RouterOS si joignable). Les tickets ACTIVE (client connecté) sont
    // toujours conservés par le backend, quel que soit ce que la preview
    // annonçait — voir voucher.service.ts.
    async deleteBatch(id: string, batchId: string): Promise<BulkDeletionResult> {
      const res = await apiClient.delete<ApiEnvelope<BulkDeletionResult>>(
        `/routers/${id}/vouchers/batches/${batchId}`,
      );
      return unwrap(res);
    },
    // Même chose, mais pour "Nettoyer les tickets" à l'échelle du routeur.
    async previewCleanup(id: string): Promise<Omit<BatchDeletionPreview, 'batchId'>> {
      const res = await apiClient.get<ApiEnvelope<Omit<BatchDeletionPreview, 'batchId'>>>(
        `/routers/${id}/vouchers/cleanup-preview`,
      );
      return unwrap(res);
    },
    async cleanupVouchers(id: string): Promise<BulkDeletionResult> {
      const res = await apiClient.delete<ApiEnvelope<BulkDeletionResult>>(
        `/routers/${id}/vouchers/cleanup`,
      );
      return unwrap(res);
    },
    // Reprise des tickets déjà présents sur le routeur (lecture seule côté RouterOS).
    async previewRouterImport(id: string): Promise<RouterImportPreview> {
      const res = await apiClient.get<ApiEnvelope<RouterImportPreview>>(
        `/routers/${id}/vouchers/import-preview`,
      );
      return unwrap(res);
    },
    async importRouterTickets(id: string): Promise<RouterImportResult> {
      const res = await apiClient.post<ApiEnvelope<RouterImportResult>>(
        `/routers/${id}/vouchers/import`,
      );
      return unwrap(res);
    },
    async previewRouterImportLan(
      id: string,
      payload: { items: RouterImportLanItem[]; observedRouterIdentity?: string },
    ): Promise<RouterImportPreview> {
      const res = await apiClient.post<ApiEnvelope<RouterImportPreview>>(
        `/routers/${id}/vouchers/import-lan/preview`,
        payload,
      );
      return unwrap(res);
    },
    async importRouterTicketsLan(
      id: string,
      payload: { items: RouterImportLanItem[]; observedRouterIdentity?: string },
    ): Promise<RouterImportResult> {
      const res = await apiClient.post<ApiEnvelope<RouterImportResult>>(
        `/routers/${id}/vouchers/import-lan`,
        payload,
      );
      return unwrap(res);
    },
    async revokeVoucher(
      id: string,
      voucherId: string,
    ): Promise<{ revoked: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ revoked: boolean }>>(
        `/routers/${id}/vouchers/${voucherId}/revoke`,
      );
      return unwrap(res);
    },
    async deleteVoucher(
      id: string,
      voucherId: string,
    ): Promise<{ deleted: boolean }> {
      const res = await apiClient.delete<ApiEnvelope<{ deleted: boolean }>>(
        `/routers/${id}/vouchers/${voucherId}`,
      );
      return unwrap(res);
    },
    async listSessions(id: string): Promise<LiveSession[]> {
      const res = await apiClient.get<ApiEnvelope<LiveSession[]>>(
        `/routers/${id}/sessions`,
      );
      return unwrap(res);
    },
    async terminateSession(
      id: string,
      mikrotikId: string,
    ): Promise<{ terminated: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ terminated: boolean }>>(
        `/routers/${id}/sessions/terminate`,
        { mikrotikId },
      );
      return unwrap(res);
    },
    async getCredentials(id: string): Promise<{ username: string; password: string; host: string | null } | null> {
      const res = await apiClient.get<ApiEnvelope<{ username: string; password: string; host: string | null } | null>>(
        `/routers/${id}/credentials`,
      );
      return unwrap(res);
    },
    // LOCAL routers: the server can't reach a private LAN, so we report what we
    // read on the router ourselves. This is what turns a used ticket into
    // revenue — without it a free operator's reporting stays at zero.
    async syncSessions(
      id: string,
      active: LiveSession[],
      observedRouterIdentity?: string | null,
    ): Promise<{ synced: number }> {
      const res = await apiClient.post<ApiEnvelope<{ synced: number }>>(
        `/routers/${id}/sessions/sync`,
        observedRouterIdentity ? { active, observedRouterIdentity } : { active },
      );
      return unwrap(res);
    },
  },

  notifications: {
    async list(unreadOnly = false, limit = 30): Promise<AppNotification[]> {
      const res = await apiClient.get<ApiEnvelope<AppNotification[]>>(
        '/notifications',
        { params: { unreadOnly: String(unreadOnly), limit } },
      );
      return unwrap(res);
    },
    async unreadCount(): Promise<number> {
      const res = await apiClient.get<ApiEnvelope<{ count: number }>>(
        '/notifications/unread-count',
      );
      return unwrap(res).count;
    },
    async markRead(id: string): Promise<void> {
      await apiClient.patch(`/notifications/${id}/read`);
    },
    async markAllRead(): Promise<void> {
      await apiClient.patch('/notifications/read-all');
    },
  },

  metrics: {
    async summary(
      period: MetricsPeriod = '30d',
      routerId?: string,
    ): Promise<MetricsSummary> {
      const res = await apiClient.get<ApiEnvelope<MetricsSummary>>(
        '/metrics/summary',
        { params: { period, ...(routerId ? { routerId } : {}) } },
      );
      return unwrap(res);
    },
    async recentClients(
      limit = 30,
      routerId?: string,
    ): Promise<RecentClient[]> {
      const res = await apiClient.get<ApiEnvelope<RecentClient[]>>(
        '/metrics/clients',
        { params: { limit, ...(routerId ? { routerId } : {}) } },
      );
      return unwrap(res);
    },
  },

  plans: {
    async list(routerId: string): Promise<Plan[]> {
      const res = await apiClient.get<ApiEnvelope<Plan[]>>(
        `/routers/${routerId}/plans`,
      );
      return unwrap(res);
    },
    async create(routerId: string, payload: CreatePlanPayload): Promise<Plan> {
      const res = await apiClient.post<ApiEnvelope<Plan>>(
        `/routers/${routerId}/plans`,
        payload,
      );
      return unwrap(res);
    },
    async update(
      routerId: string,
      planId: string,
      payload: UpdatePlanPayload,
    ): Promise<Plan> {
      const res = await apiClient.patch<ApiEnvelope<Plan>>(
        `/routers/${routerId}/plans/${planId}`,
        payload,
      );
      return unwrap(res);
    },
    async remove(
      routerId: string,
      planId: string,
    ): Promise<{ deleted: boolean }> {
      const res = await apiClient.delete<ApiEnvelope<{ deleted: boolean }>>(
        `/routers/${routerId}/plans/${planId}`,
      );
      return unwrap(res);
    },
  },

  merchantAccount: {
    async get(): Promise<MerchantAccount | null> {
      const res = await apiClient.get<ApiEnvelope<MerchantAccount | null>>('/merchant-account');
      return unwrap(res);
    },
    async save(payload: MerchantAccountPayload): Promise<MerchantAccount> {
      const res = await apiClient.put<ApiEnvelope<MerchantAccount>>('/merchant-account', payload);
      return unwrap(res);
    },
    /** Interroge le fournisseur avec les clés enregistrées ; rejette si elles n'ouvrent pas le magasin. */
    async test(): Promise<void> {
      await apiClient.post('/merchant-account/test');
    },
    async remove(): Promise<void> {
      await apiClient.delete('/merchant-account');
    },
  },

  ticketPortal: {
    async status(routerId: string): Promise<PortalStatus> {
      const res = await apiClient.get<ApiEnvelope<PortalStatus>>(`/routers/${routerId}/portal`);
      return unwrap(res);
    },
    async enable(routerId: string): Promise<PortalStatus> {
      const res = await apiClient.post<ApiEnvelope<PortalStatus>>(`/routers/${routerId}/portal`);
      return unwrap(res);
    },
    async disable(routerId: string): Promise<void> {
      await apiClient.delete(`/routers/${routerId}/portal`);
    },
  },

  loginPage: {
    async status(routerId: string): Promise<LoginPageStatus> {
      const res = await apiClient.get<ApiEnvelope<LoginPageStatus>>(
        `/routers/${routerId}/hotspot/login-page`,
      );
      return unwrap(res);
    },
    async preview(routerId: string, params: LoginPagePayload): Promise<string> {
      const res = await apiClient.get<ApiEnvelope<{ html: string }>>(
        `/routers/${routerId}/hotspot/login-page/preview`,
        { params },
      );
      return unwrap(res).html;
    },
    /** Le routeur télécharge la page : compter quelques secondes de plus qu'un appel ordinaire. */
    async deploy(routerId: string, payload: LoginPagePayload): Promise<LoginPageStatus> {
      const res = await apiClient.put<ApiEnvelope<LoginPageStatus>>(
        `/routers/${routerId}/hotspot/login-page`,
        payload,
        { timeout: 60_000 },
      );
      return unwrap(res);
    },
    async restore(routerId: string): Promise<void> {
      await apiClient.delete(`/routers/${routerId}/hotspot/login-page`);
    },
  },

  releases: {
    /** Release active + URL signée de courte durée (à redemander à chaque téléchargement). */
    async latest(): Promise<LatestAppRelease> {
      const res = await apiClient.get<ApiEnvelope<LatestAppRelease>>('/releases/latest');
      return unwrap(res);
    },
    async history(): Promise<AppRelease[]> {
      const res = await apiClient.get<ApiEnvelope<AppRelease[]>>('/releases/history');
      return unwrap(res);
    },
    async logDownload(releaseId: string): Promise<{ id: string }> {
      const res = await apiClient.post<ApiEnvelope<{ id: string }>>(
        `/releases/${releaseId}/download-log`,
      );
      return unwrap(res);
    },
  },

  subscriptions: {
    /** Grille tarifaire publiée par le super admin. */
    async tiers(): Promise<Tier[]> {
      const res = await apiClient.get<ApiEnvelope<Tier[]>>('/subscriptions/tiers');
      return unwrap(res);
    },
    async requestUpgrade(payload: {
      note?: string;
      tierKey?: string;
      billingPeriod?: BillingPeriod;
    }): Promise<UpgradeRequestResult> {
      const res = await apiClient.post<ApiEnvelope<UpgradeRequestResult>>(
        '/subscriptions/request-upgrade',
        payload,
      );
      return unwrap(res);
    },

    async invoiceHistory(): Promise<InvoiceHistoryItem[]> {
      const res = await apiClient.get<ApiEnvelope<InvoiceHistoryItem[]>>(
        '/subscriptions/invoices',
      );
      return unwrap(res);
    },

    // ── Plateforme (SUPER_ADMIN) ────────────────────────────
    // Le serveur refuse ces deux routes à tout autre rôle ; l'app se contente
    // de ne pas les proposer, elle ne les autorise pas.
    async activate(
      tenantId: string,
      periodDays: number,
    ): Promise<TenantSubscription> {
      const res = await apiClient.post<ApiEnvelope<TenantSubscription>>(
        `/subscriptions/${tenantId}/activate`,
        { periodDays },
      );
      return unwrap(res);
    },
    async deactivate(tenantId: string): Promise<TenantSubscription> {
      const res = await apiClient.post<ApiEnvelope<TenantSubscription>>(
        `/subscriptions/${tenantId}/deactivate`,
        {},
      );
      return unwrap(res);
    },
  },

  // ── SasPay (Mobile Money gateway, phase pilote CI) ──────
  // Flux : createCheckout → ouvrir checkoutUrl dans navigateur externe
  // → au retour, polling de intentStatus jusqu'à SUCCESS/FAILED/timeout.
  // Le serveur recalcule le prix depuis le tier : jamais de montant côté client.
  saspay: {
    async createCheckout(payload: {
      tierKey: string;
      billingPeriod?: BillingPeriod;
    }): Promise<{
      intentId: string;
      checkoutUrl: string;
      invoiceId: string;
      amount: number;
    }> {
      const res = await apiClient.post<
        ApiEnvelope<{
          intentId: string;
          checkoutUrl: string;
          invoiceId: string;
          amount: number;
        }>
      >('/payments/saspay/checkout', payload);
      return unwrap(res);
    },
    async getIntent(intentId: string): Promise<{
      id: string;
      status: 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED' | 'EXPIRED';
      activatedAt: string | null;
      amountRequested: number;
      amountCharged: number | null;
      amountNet: number | null;
      currency: string;
      createdAt: string;
    }> {
      const res = await apiClient.get<
        ApiEnvelope<{
          id: string;
          status: 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED' | 'EXPIRED';
          activatedAt: string | null;
          amountRequested: number;
          amountCharged: number | null;
          amountNet: number | null;
          currency: string;
          createdAt: string;
        }>
      >(`/payments/saspay/intents/${intentId}`);
      return unwrap(res);
    },
  },

  // ── Back-office plateforme (SUPER_ADMIN) ────────────────
  // Le serveur ferme ces routes à tout autre rôle (403) ; l'application se
  // contente de ne pas les afficher.
  admin: {
    async metrics(): Promise<PlatformMetrics> {
      const res = await apiClient.get<ApiEnvelope<PlatformMetrics>>('/admin/metrics');
      return unwrap(res);
    },
    async tenants(
      params: { q?: string; cursor?: string; limit?: number } = {},
    ): Promise<Page<AdminTenant>> {
      const res = await apiClient.get<ApiEnvelope<Page<AdminTenant>>>(
        '/admin/tenants',
        { params },
      );
      return unwrap(res);
    },
    async tenant(id: string): Promise<AdminTenantDetail> {
      const res = await apiClient.get<ApiEnvelope<AdminTenantDetail>>(
        `/admin/tenants/${id}`,
      );
      return unwrap(res);
    },
    async setTenantStatus(
      id: string,
      status: 'ACTIVE' | 'SUSPENDED',
      reason?: string,
    ): Promise<{ id: string; name: string; status: TenantStatus }> {
      const res = await apiClient.patch<
        ApiEnvelope<{ id: string; name: string; status: TenantStatus }>
      >(`/admin/tenants/${id}/status`, { status, ...(reason ? { reason } : {}) });
      return unwrap(res);
    },
    async users(
      params: { q?: string; tenantId?: string; cursor?: string; limit?: number } = {},
    ): Promise<Page<AdminUser>> {
      const res = await apiClient.get<ApiEnvelope<Page<AdminUser>>>('/admin/users', {
        params,
      });
      return unwrap(res);
    },
    async setUserStatus(
      id: string,
      status: 'ACTIVE' | 'SUSPENDED',
      reason?: string,
    ): Promise<{ id: string; email: string; status: UserStatus }> {
      const res = await apiClient.patch<
        ApiEnvelope<{ id: string; email: string; status: UserStatus }>
      >(`/admin/users/${id}/status`, { status, ...(reason ? { reason } : {}) });
      return unwrap(res);
    },
    /** Changement d'e-mail forcé (support) — dernier recours, motif obligatoire. */
    async changeUserEmail(
      id: string,
      newEmail: string,
      reason: string,
    ): Promise<{ id: string; email: string; emailVerified: boolean }> {
      const res = await apiClient.post<
        ApiEnvelope<{ id: string; email: string; emailVerified: boolean }>
      >(`/admin/users/${id}/change-email`, { newEmail, reason });
      return unwrap(res);
    },
    async invoices(
      params: { status?: string; cursor?: string; limit?: number } = {},
    ): Promise<Page<AdminInvoice>> {
      const res = await apiClient.get<ApiEnvelope<Page<AdminInvoice>>>(
        '/admin/invoices',
        { params },
      );
      return unwrap(res);
    },
    async tiers(): Promise<Tier[]> {
      const res = await apiClient.get<ApiEnvelope<Tier[]>>('/admin/tiers');
      return unwrap(res);
    },
    async updateTier(id: string, patch: TierPatch): Promise<Tier> {
      const res = await apiClient.patch<ApiEnvelope<Tier>>(`/admin/tiers/${id}`, patch);
      return unwrap(res);
    },
    async tenantRouters(
      tenantId: string,
      params: { cursor?: string; limit?: number } = {},
    ): Promise<Page<AdminTenantRouter>> {
      const res = await apiClient.get<ApiEnvelope<Page<AdminTenantRouter>>>(
        `/admin/tenants/${tenantId}/routers`,
        { params },
      );
      return unwrap(res);
    },
    /** Suppression DÉFINITIVE d'un compte client et de toutes ses données. */
    async purgeTenant(id: string): Promise<{ purged: boolean }> {
      const res = await apiClient.delete<ApiEnvelope<{ purged: boolean }>>(
        `/admin/tenants/${id}`,
      );
      return unwrap(res);
    },
    /** Aperçu (dry-run) : lignes qui seraient supprimées par table, avant confirmation. */
    async previewPurge(
      id: string,
    ): Promise<{ counts: Record<string, number>; total: number }> {
      const res = await apiClient.get<
        ApiEnvelope<{ counts: Record<string, number>; total: number }>
      >(`/admin/tenants/${id}/purge-preview`);
      return unwrap(res);
    },
    /** Programme une suppression définitive réversible (grace period J+X). */
    async schedulePurge(
      id: string,
      days: number,
    ): Promise<{ id: string; name: string; status: TenantStatus; purgeScheduledAt: string | null }> {
      const res = await apiClient.post<
        ApiEnvelope<{ id: string; name: string; status: TenantStatus; purgeScheduledAt: string | null }>
      >(`/admin/tenants/${id}/schedule-purge`, { days });
      return unwrap(res);
    },
    /** Annule une suppression planifiée (réintégration du compte). */
    async cancelSchedulePurge(
      id: string,
    ): Promise<{ id: string; name: string; status: TenantStatus }> {
      const res = await apiClient.delete<
        ApiEnvelope<{ id: string; name: string; status: TenantStatus }>
      >(`/admin/tenants/${id}/schedule-purge`);
      return unwrap(res);
    },
    /** Suppression définitive d'un routeur d'un compte client. */
    async removeTenantRouter(
      tenantId: string,
      routerId: string,
    ): Promise<{ deleted: boolean }> {
      const res = await apiClient.delete<ApiEnvelope<{ deleted: boolean }>>(
        `/admin/tenants/${tenantId}/routers/${routerId}`,
      );
      return unwrap(res);
    },
    async revenueHistory(
      months = 6,
    ): Promise<{ month: string; total: number; count: number }[]> {
      const res = await apiClient.get<ApiEnvelope<{ month: string; total: number; count: number }[]>>(
        '/admin/revenue-history',
        { params: { months } },
      );
      return unwrap(res);
    },
    async routerDiagnostics(
      tenantId: string,
      routerId: string,
    ): Promise<Record<string, string>> {
      const res = await apiClient.get<ApiEnvelope<Record<string, string>>>(
        `/admin/tenants/${tenantId}/routers/${routerId}/diagnostics`,
      );
      return unwrap(res);
    },
    async patchSubscription(
      tenantId: string,
      patch: {
        plan?: 'FREE' | 'PRO';
        status?: 'ACTIVE' | 'PAST_DUE' | 'CANCELED';
        tierId?: string | null;
        billingPeriod?: 'MONTHLY' | 'ANNUAL';
        currentPeriodEnd?: string | null;
        routerLimitOverride?: number | null;
        userLimitOverride?: number | null;
      },
    ): Promise<void> {
      await apiClient.patch(`/admin/tenants/${tenantId}/subscription`, patch);
    },
    async invoiceProofs(invoiceId: string): Promise<PaymentProof[]> {
      const res = await apiClient.get<ApiEnvelope<PaymentProof[]>>(
        `/admin/invoices/${invoiceId}/proofs`,
      );
      return unwrap(res);
    },
    async listTickets(
      params: { status?: string; cursor?: string; limit?: number } = {},
    ): Promise<Page<AdminTicketSummary>> {
      const res = await apiClient.get<ApiEnvelope<Page<AdminTicketSummary>>>(
        '/admin/tickets',
        { params },
      );
      return unwrap(res);
    },
    async getTicket(id: string): Promise<SupportTicketDetail> {
      const res = await apiClient.get<ApiEnvelope<SupportTicketDetail>>(
        `/admin/tickets/${id}`,
      );
      return unwrap(res);
    },
    async replyToTicket(ticketId: string, body: string): Promise<TicketMessage> {
      const res = await apiClient.post<ApiEnvelope<TicketMessage>>(
        `/admin/tickets/${ticketId}/messages`,
        { body },
      );
      return unwrap(res);
    },
    async setTicketStatus(
      ticketId: string,
      status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED',
    ): Promise<void> {
      await apiClient.patch(`/admin/tickets/${ticketId}/status`, { status });
    },
    async getConfig(): Promise<Record<string, string>> {
      const res = await apiClient.get<ApiEnvelope<Record<string, string>>>(
        '/admin/config',
      );
      return unwrap(res);
    },
    async updateConfig(entries: Record<string, string>): Promise<void> {
      await apiClient.patch('/admin/config', entries);
    },
    async audit(
      params: {
        tenantId?: string;
        entityType?: string;
        category?: EventCategory;
        outcome?: EventOutcome;
        errorCode?: string;
        cursor?: string;
        limit?: number;
      } = {},
    ): Promise<Page<AuditEntry>> {
      const res = await apiClient.get<ApiEnvelope<Page<AuditEntry>>>('/admin/audit', {
        params,
      });
      return unwrap(res);
    },
    async fleet(
      params: { health?: string; q?: string; cursor?: string; limit?: number } = {},
    ): Promise<Page<FleetRouter>> {
      const res = await apiClient.get<ApiEnvelope<Page<FleetRouter>>>('/admin/fleet', {
        params,
      });
      return unwrap(res);
    },
    async wgPeers(
      params: { state?: WgPeerState; staleness?: 'STALE_24H' | 'NEVER_CONNECTED'; q?: string; tenantId?: string; limit?: number } = {},
    ): Promise<WgPeersResponse> {
      const res = await apiClient.get<ApiEnvelope<WgPeersResponse>>('/admin/wireguard/peers', {
        params,
      });
      return unwrap(res);
    },
    async wgResync(routerId: string): Promise<{ resynced: true }> {
      const res = await apiClient.post<ApiEnvelope<{ resynced: true }>>(
        `/admin/wireguard/peers/${routerId}/resync`,
      );
      return unwrap(res);
    },
    async wgRevoke(
      routerId: string,
      body: { reason: string; confirmName: string },
    ): Promise<{ revoked: true; wgRemoved: boolean }> {
      const res = await apiClient.post<ApiEnvelope<{ revoked: true; wgRemoved: boolean }>>(
        `/admin/wireguard/peers/${routerId}/revoke`,
        body,
      );
      return unwrap(res);
    },
    async enterDiagnostic(
      tenantId: string,
      routerId: string,
    ): Promise<{ confirmToken: string; expiresInSeconds: number }> {
      const res = await apiClient.post<ApiEnvelope<{ confirmToken: string; expiresInSeconds: number }>>(
        `/admin/tenants/${tenantId}/routers/${routerId}/enter-diagnostic`,
      );
      return unwrap(res);
    },
    async confirmedReboot(
      tenantId: string,
      routerId: string,
      confirmToken: string,
    ): Promise<{ rebooted: true }> {
      const res = await apiClient.post<ApiEnvelope<{ rebooted: true }>>(
        `/admin/tenants/${tenantId}/routers/${routerId}/reboot`,
        { confirmToken },
      );
      return unwrap(res);
    },
    async billingAudit(): Promise<unknown> {
      const res = await apiClient.get<ApiEnvelope<unknown>>('/admin/billing-audit');
      return unwrap(res);
    },
    /** Redémarre le process API (systemd relance). La requête est coupée par le restart. */
    async restartApi(): Promise<{ scheduled: true; delayMs: number }> {
      const res = await apiClient.post<ApiEnvelope<{ scheduled: true; delayMs: number }>>(
        '/admin/system/restart',
      );
      return unwrap(res);
    },
  },
  support: {
    async contact(): Promise<{ whatsapp: string | null }> {
      const res = await apiClient.get<ApiEnvelope<{ whatsapp: string | null }>>('/support/contact');
      return unwrap(res);
    },
    async createTicket(subject: string, body: string): Promise<SupportTicket> {
      const res = await apiClient.post<ApiEnvelope<SupportTicket>>(
        '/support/tickets',
        { subject, body },
      );
      return unwrap(res);
    },
    async listTickets(cursor?: string, limit = 20): Promise<Page<SupportTicketSummary>> {
      const res = await apiClient.get<ApiEnvelope<Page<SupportTicketSummary>>>(
        '/support/tickets',
        { params: { ...(cursor ? { cursor } : {}), limit } },
      );
      return unwrap(res);
    },
    async getTicket(id: string): Promise<SupportTicketDetail> {
      const res = await apiClient.get<ApiEnvelope<SupportTicketDetail>>(
        `/support/tickets/${id}`,
      );
      return unwrap(res);
    },
    async addMessage(ticketId: string, body: string): Promise<TicketMessage> {
      const res = await apiClient.post<ApiEnvelope<TicketMessage>>(
        `/support/tickets/${ticketId}/messages`,
        { body },
      );
      return unwrap(res);
    },
  },

  analytics: {
    async overview(filters: AnalyticsFilters): Promise<AnalyticsOverview> {
      const res = await apiClient.get<ApiEnvelope<AnalyticsOverview>>('/analytics/overview', {
        params: filters,
      });
      return unwrap(res);
    },
    async routers(filters: Omit<AnalyticsFilters, 'routerId' | 'planId'>): Promise<AnalyticsRouterSummary[]> {
      const res = await apiClient.get<ApiEnvelope<AnalyticsRouterSummary[]>>('/analytics/routers', {
        params: filters,
      });
      return unwrap(res);
    },
    async routerDetail(
      routerId: string,
      filters: Omit<AnalyticsFilters, 'routerId' | 'planId'>,
    ): Promise<AnalyticsRouterDetail> {
      const res = await apiClient.get<ApiEnvelope<AnalyticsRouterDetail>>(
        `/analytics/routers/${routerId}`,
        { params: filters },
      );
      return unwrap(res);
    },
    async plans(filters: Omit<AnalyticsFilters, 'planId'>): Promise<AnalyticsPlanPerformance[]> {
      const res = await apiClient.get<ApiEnvelope<AnalyticsPlanPerformance[]>>('/analytics/plans', {
        params: filters,
      });
      return unwrap(res);
    },
    async traffic(filters: Omit<AnalyticsFilters, 'planId'>): Promise<AnalyticsTraffic> {
      const res = await apiClient.get<ApiEnvelope<AnalyticsTraffic>>('/analytics/traffic', {
        params: filters,
      });
      return unwrap(res);
    },
    async sessionStats(filters: Omit<AnalyticsFilters, 'planId'>): Promise<SessionStats> {
      const res = await apiClient.get<ApiEnvelope<SessionStats>>('/analytics/sessions', {
        params: filters,
      });
      return unwrap(res);
    },
  },
  vouchers: {
    async verify(
      ticket: string,
      password?: string,
      routerId?: string,
    ): Promise<VoucherVerificationResult> {
      const res = await apiClient.post<ApiEnvelope<VoucherVerificationResult>>(
        '/vouchers/verify',
        { ticket, password, routerId },
      );
      return unwrap(res);
    },
  },
  ticketVerification: {
    // Scope strict : AUCUN routerId / tenantId / hotspotId n'est envoyé. Le
    // backend charge l'affectation depuis la session TICKET_VERIFIER.
    async verify(ticketCode: string): Promise<TicketVerificationResponse> {
      const res = await apiClient.post<
        ApiEnvelope<TicketVerificationResponse>
      >('/ticket-verification/verify', { ticketCode });
      return unwrap(res);
    },
  },
  // Gestion tenant des vendeurs (OWNER / ADMIN). Le serveur impose rôle, tenant et
  // statut ; le mobile n'envoie jamais ces champs.
  ticketVerifiers: {
    async list(): Promise<Page<VerifierItem>> {
      const res = await apiClient.get<ApiEnvelope<Page<VerifierItem>>>(
        '/ticket-verifiers',
        { params: { limit: 100 } },
      );
      return unwrap(res);
    },
    // `signal` : annulation par l'écran (échéance). Voir hardTimeout.ts.
    async create(body: CreateVerifierInput, signal?: AbortSignal): Promise<VerifierItem> {
      const res = await apiClient.post<ApiEnvelope<VerifierItem>>('/ticket-verifiers', body, { signal });
      return unwrap(res);
    },
    async assign(id: string, routerId: string, signal?: AbortSignal): Promise<VerifierItem> {
      const res = await apiClient.patch<ApiEnvelope<VerifierItem>>(
        `/ticket-verifiers/${id}/assignment`,
        { routerId },
        { signal },
      );
      return unwrap(res);
    },
    async setStatus(
      id: string,
      status: 'ACTIVE' | 'SUSPENDED',
      signal?: AbortSignal,
    ): Promise<VerifierItem> {
      const res = await apiClient.patch<ApiEnvelope<VerifierItem>>(
        `/ticket-verifiers/${id}/status`,
        { status },
        { signal },
      );
      return unwrap(res);
    },
    async resetPassword(id: string, newPassword: string, signal?: AbortSignal): Promise<void> {
      await apiClient.post(`/ticket-verifiers/${id}/reset-password`, { newPassword }, { signal });
    },
    async remove(id: string, signal?: AbortSignal): Promise<void> {
      await apiClient.delete(`/ticket-verifiers/${id}`, { signal });
    },
  },
  // Rapprochement de caisse vendeur — docs/CAISSE_RAPPROCHEMENT.md
  vendorCash: {
    async summary(): Promise<VendorCashSummary> {
      const res = await apiClient.get<ApiEnvelope<VendorCashSummary>>('/vendor-cash/summary');
      return unwrap(res);
    },
    async vendor(vendorId: string): Promise<VendorCashDetail> {
      const res = await apiClient.get<ApiEnvelope<VendorCashDetail>>(
        `/vendor-cash/vendors/${vendorId}`,
      );
      return unwrap(res);
    },
    async distribution(batchId: string): Promise<BatchDistribution> {
      const res = await apiClient.get<ApiEnvelope<BatchDistribution>>(
        `/vendor-cash/batches/${batchId}/handouts`,
      );
      return unwrap(res);
    },
    async handOut(
      batchId: string,
      body: { vendorId: string; quantity?: number },
      signal?: AbortSignal,
    ): Promise<HandoutReceipt> {
      const res = await apiClient.post<ApiEnvelope<HandoutReceipt>>(
        `/vendor-cash/batches/${batchId}/handouts`,
        body,
        { signal },
      );
      return unwrap(res);
    },
    async fixRange(
      handoutId: string,
      body: { codeFrom: string; codeTo: string },
      signal?: AbortSignal,
    ): Promise<HandoutReceipt> {
      const res = await apiClient.patch<ApiEnvelope<HandoutReceipt>>(
        `/vendor-cash/handouts/${handoutId}`,
        body,
        { signal },
      );
      return unwrap(res);
    },
    async returnUnsold(
      handoutId: string,
      signal?: AbortSignal,
    ): Promise<{ id: string; released: number; keptBecauseUsed: number }> {
      const res = await apiClient.post<
        ApiEnvelope<{ id: string; released: number; keptBecauseUsed: number }>
      >(`/vendor-cash/handouts/${handoutId}/return`, {}, { signal });
      return unwrap(res);
    },
    async recordRemittance(
      vendorId: string,
      body: {
        amountXof: number;
        adjustmentXof?: number;
        adjustmentNote?: string;
        note?: string;
      },
      signal?: AbortSignal,
    ): Promise<RemittanceReceipt> {
      const res = await apiClient.post<ApiEnvelope<RemittanceReceipt>>(
        `/vendor-cash/vendors/${vendorId}/remittances`,
        body,
        { signal },
      );
      return unwrap(res);
    },
    async cancelRemittance(remittanceId: string, signal?: AbortSignal): Promise<void> {
      await apiClient.post(`/vendor-cash/remittances/${remittanceId}/cancel`, {}, { signal });
    },
  },
};

// ─── Rapprochement de caisse vendeur ───
// L'écart n'est jamais stocké : il vaut expectedXof + adjustmentXof - amountXof.

export interface VendorCashSummaryItem {
  vendorId: string;
  name: string | null;
  email: string;
  routerId: string | null;
  /** Compte archivé encore présent ici parce qu'il reste de l'argent en jeu. */
  archived: boolean;
  /** Null tant qu'aucun ticket ne lui a été confié. */
  since: string | null;
  expectedXof: number;
  handedOverXof: number;
  gapCumulativeXof: number;
  /** Tickets confiés non encore consommés : explique les écarts négatifs. */
  stockRemaining: number;
  lastRemittanceAt: string | null;
}

export interface VendorCashSummary {
  vendors: VendorCashSummaryItem[];
  /** Tickets consommés qu'aucun vendeur n'avait en main. */
  unassigned: { ticketCount: number; valueXof: number };
}

export interface VendorHandoutLine {
  id: string;
  batchSeq: number;
  planName: string;
  quantity: number;
  seqFrom: number | null;
  seqTo: number | null;
  soldCount: number;
  remainingCount: number;
  handedAt: string;
}

export interface VendorRemittanceLine {
  id: string;
  periodStart: string;
  periodEnd: string;
  amountXof: number;
  expectedXof: number;
  adjustmentXof: number;
  adjustmentNote: string | null;
  note: string | null;
  ticketCount: number;
  estimatedCount: number;
  status: 'RECORDED' | 'CANCELLED';
  gapXof: number;
}

export interface VendorCashDetail {
  vendorId: string;
  name: string | null;
  email: string;
  routerId: string | null;
  period: { start: string | null; end: string | null };
  expectedXof: number;
  ticketCount: number;
  estimatedCount: number;
  unknownCount: number;
  activeCount: number;
  stockRemaining: number;
  gapCumulativeXof: number;
  handouts: VendorHandoutLine[];
  remittances: VendorRemittanceLine[];
}

export interface BatchDistributionHandout {
  id: string;
  vendorId: string;
  vendorName: string | null;
  vendorEmail: string;
  quantity: number;
  seqFrom: number | null;
  seqTo: number | null;
  soldCount: number;
  remainingCount: number;
  handedAt: string;
  returnedAt: string | null;
}

export interface BatchDistribution {
  batchId: string;
  totalTickets: number;
  unassignedCount: number;
  /** false = lot imprimé avant la mise à jour, ou importé : non découpable. */
  splittable: boolean;
  handouts: BatchDistributionHandout[];
}

export interface HandoutReceipt {
  id: string;
  vendorId?: string;
  vendorName?: string | null;
  quantity: number;
  seqFrom: number | null;
  seqTo: number | null;
  codeFrom: string | null;
  codeTo: string | null;
}

export interface RemittanceReceipt {
  id: string;
  periodStart: string;
  periodEnd: string;
  amountXof: number;
  expectedXof: number;
  adjustmentXof: number;
  gapXof: number;
}

export type VerifierStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETED';

export interface VerifierItem {
  id: string;
  email: string;
  name: string | null;
  status: VerifierStatus;
  lastLoginAt: string | null;
  createdAt: string;
  assignment: {
    routerId: string;
    routerIdentity: string;
    routerAlias: string | null;
  } | null;
}

export interface CreateVerifierInput {
  email: string;
  password: string;
  name?: string;
  routerId?: string;
}

export type TicketVerificationStatus =
  | 'VALID'
  | 'ALREADY_USED'
  | 'EXPIRED'
  | 'NOT_FOUND'
  | 'TEMPORARILY_UNAVAILABLE';

export type TicketVerificationAction =
  | 'ALLOW_CUSTOMER'
  | 'DO_NOT_REPLACE'
  | 'SELL_NEW_TICKET'
  | 'RETRY_LATER'
  | 'CHECK_ENTERED_CODE';

export interface TicketVerificationResponse {
  status: TicketVerificationStatus;
  message: string;
  recommendedAction: TicketVerificationAction;
  ticket?: {
    planName: string;
    durationMinutes: number;
    expiresAt: string | null;
    usedAt: string | null;
  };
}

// ── Types du back-office ──────────────────────────────────

export type BillingPeriod = 'MONTHLY' | 'ANNUAL';
export type TenantStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETED';
export type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETED';

export type Page<T> = { items: T[]; nextCursor: string | null };

export type AppRelease = {
  id: string;
  versionName: string;
  versionCode: number;
  /** Version minimale tolérée (= versionCode si la release est obligatoire). */
  minVersionCode: number;
  releaseNotes: string;
  fileSize: number;
  /** Empreinte SHA-256 de l'APK (hex minuscule), calculée serveur. `null` si non disponible. */
  sha256: string | null;
  publishedAt: string;
  isActive: boolean;
  isRequired: boolean;
};

export type LatestAppRelease = AppRelease & { downloadUrl: string | null };

export type TierFeature = { label: string; included: boolean };

export type Tier = {
  id: string;
  key: string;
  name: string;
  monthlyXof: number;
  /** Mensualité effective si le client règle l'année. */
  annualMonthlyXof: number;
  annualDiscount: number;
  routerLimit: number | null;
  remoteAccess: boolean;
  a4Printing: boolean;
  cloudBackup: boolean;
  prioritySupport: boolean;
  routerLinking: boolean;
  badge: string | null;
  tagline: string | null;
  features: TierFeature[];
  displayOrder: number;
  active: boolean;
};

export type TierPatch = Partial<
  Pick<
    Tier,
    | 'name'
    | 'monthlyXof'
    | 'annualDiscount'
    | 'routerLimit'
    | 'badge'
    | 'tagline'
    | 'displayOrder'
    | 'active'
  >
>;

export type UpgradeRequestResult = {
  invoice: {
    id: string;
    amount: number;
    currency: string;
    status: string;
    tierKey: string;
    tierName: string;
    billingPeriod: BillingPeriod;
  };
  instructions: string;
};

export type PlatformMetrics = {
  tenants: {
    total: number;
    pro: number;
    trialing: number;
    suspended: number;
    locked: number;
  };
  revenue: { mrrXof: number; currency: string; untieredActive: number };
  trialsExpiringIn7Days: number;
  pendingInvoices: number;
  routers: { total: number; online: number; offline: number; degraded: number };
  vouchers30d: { generated: number; activated: number };
  sessions: { active: number };
  support: { open: number; overdue: number };
  generatedAt: string;
};

export type FleetRouter = {
  id: string;
  identity: string;
  alias: string | null;
  model: string | null;
  mode: string;
  health: string;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  syncFailCount: number;
  createdAt: string;
  tenant: { id: string; name: string; slug: string };
  remotePeer: { status: string; wgIp: string } | null;
  telemetry: FleetTelemetry | null;
};

export type FleetTelemetry = {
  cpuPercent: number | null;
  ramUsedMb: number | null;
  ramTotalMb: number | null;
  uptime: string | null;
  rosVersion: string | null;
  boardName: string | null;
  hotspotActive: number | null;
  lastErrors: unknown;
  health: string;
  collectedAt: string;
};

export type WgPeerRow = {
  id: string;
  status: 'PENDING' | 'ACTIVE' | 'REVOKED' | 'ERROR';
  state: WgPeerState;
  tenant: { id: string; name: string };
  router: { id: string; alias: string | null; identity: string; health: string; mode: string };
  wgIp: string;
  allocatedPort: number;
  provisionedAt: string | null;
  revokedAt: string | null;
  lastHandshakeAt: string | null;
  staleness: 'OK' | 'STALE_24H' | 'NEVER_CONNECTED';
  inactiveSince: string | null;
  handshakeAgeS: number | null;
  rxBytes: number | null;
  txBytes: number | null;
  clientEndpoint: string | null;
  lastHeartbeat: string | null;
};

export type WgPeersResponse = {
  items: WgPeerRow[];
  total: number;
  summary: {
    total: number;
    stale24h: number;
    neverConnected: number;
    healthy: number;
    stale: number;
    never: number;
    unknown: number;
    pending: number;
    revoked: number;
    error: number;
    wgEnabled: boolean;
    liveAvailable: boolean;
    drift: { liveNotInDb: number; dbActiveNotLive: number };
  };
};

export type AdminTenant = {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  createdAt: string;
  plan: SubscriptionPlan;
  subscriptionStatus: string | null;
  tierKey: string | null;
  tierName: string | null;
  currentPeriodEnd: string | null;
  userCount: number;
  routerCount: number;
};

export type AdminTenantDetail = {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  createdAt: string;
  /** Échéance de suppression planifiée (grace period), null si aucune. */
  purgeScheduledAt: string | null;
  subscription: {
    plan: SubscriptionPlan;
    status: string;
    billingPeriod: BillingPeriod | null;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    tier: { key: string; name: string; monthlyXof: number } | null;
  } | null;
  users: {
    id: string;
    email: string;
    name: string | null;
    role: UserRole;
    status: UserStatus;
    lastLoginAt: string | null;
    createdAt: string;
  }[];
  // Count seulement — jamais la liste nominative (isolation : SUPER_ADMIN
  // voit "combien de routeurs", jamais "lesquels").
  _count: { routers: number };
  invoices: {
    id: string;
    amount: number;
    currency: string;
    status: string;
    billingPeriod: BillingPeriod;
    note: string | null;
    /** Non envoyé par le backend aujourd'hui (voir AdminInvoice.provider). */
    provider?: 'MANUAL' | 'SASPAY' | null;
    createdAt: string;
    paidAt: string | null;
    tier: { key: string; name: string } | null;
  }[];
};

export type AdminUser = {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  status: UserStatus;
  lastLoginAt: string | null;
  createdAt: string;
  tenantId: string;
  tenantName: string;
};

export type AdminInvoice = {
  id: string;
  tenantId: string;
  tenantName: string;
  amount: number;
  currency: string;
  status: string;
  billingPeriod: BillingPeriod;
  periodDays: number;
  /** Résumé laissé par le conseiller d'abonnement côté client. */
  note: string | null;
  /**
   * Prestataire de paiement. NON envoyé par le backend aujourd'hui (champ absent de GET /admin/invoices) :
   * l'app reste neutre et n'affirme « SasPay » que si ce champ est explicitement présent.
   */
  provider?: 'MANUAL' | 'SASPAY' | null;
  tierKey: string | null;
  tierName: string | null;
  createdAt: string;
  paidAt: string | null;
};

export type EventOutcome = 'SUCCESS' | 'WARNING' | 'PARTIAL_SUCCESS' | 'FAILED';
export type EventCategory =
  | 'TICKETS'
  | 'VAULT'
  | 'ROUTERS'
  | 'DIAGNOSTICS'
  | 'PAYMENTS'
  | 'SUPPORT'
  | 'ACCOUNT';
export type ClientEventKind = 'REBOOT' | 'HOTSPOT_RESET' | 'LAN_CONNECT';

export type AuditEntry = {
  id: string;
  tenantId: string;
  tenantName: string;
  userId: string | null;
  userName: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  category: EventCategory | null;
  outcome: EventOutcome;
  metadata: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
};

export type InvoiceHistoryItem = {
  id: string;
  amount: number;
  currency: string;
  billingPeriod: 'MONTHLY' | 'ANNUAL';
  status: 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED';
  paidAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  tier: { name: string; key: string } | null;
};

export type PaymentProof = {
  id: string;
  invoiceId: string;
  method: 'WAVE' | 'ORANGE_MONEY';
  imageUrl: string;
  note: string | null;
  createdAt: string;
};

export type SupportTicketSummary = {
  id: string;
  subject: string;
  status: string;
  priority: string;
  createdAt: string;
  updatedAt: string;
  _count: { messages: number };
};

export type SupportTicket = {
  id: string;
  subject: string;
  status: string;
  priority: string;
  createdAt: string;
  messages: TicketMessage[];
};

export type SupportTicketDetail = {
  id: string;
  subject: string;
  status: string;
  priority: string;
  createdAt: string;
  messages: TicketMessage[];
};

export type TicketMessage = {
  id: string;
  body: string;
  imageUrl: string | null;
  isAdmin: boolean;
  createdAt: string;
  user: { id: string; name: string | null };
};

export type AdminTenantRouter = {
  id: string;
  identity: string;
  alias: string | null;
  model: string | null;
  localAddress: string | null;
  mode: ManagementMode;
  health: RouterHealth;
  lastHeartbeat: string | null;
  createdAt: string;
};

export type AdminTicketSummary = {
  id: string;
  subject: string;
  status: string;
  priority: string;
  createdAt: string;
  updatedAt: string;
  tenantName: string;
  userName: string | null;
  _count: { messages: number };
};

export type TenantSubscription = {
  plan: SubscriptionPlan;
  status: string;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  updatedAt: string;
};

/**
 * Conservé pour les appelants existants. La logique vit dans
 * `src/lib/errors.ts` : ce fichier ne fait plus que déléguer, pour que tous
 * les écrans profitent de la même traduction sans être réécrits un par un.
 * Préférer `describeError()` quand on a besoin du retry ou des erreurs de champ.
 */
export function extractErrorMessage(error: unknown): string {
  return errorMessage(error);
}
