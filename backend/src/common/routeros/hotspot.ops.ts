import { Logger } from '@nestjs/common';
import { attrs, type ApiRow, type RouterOsApiClient } from './routeros-api.client';

// Names mikrolan owns on the router — stable so setup/teardown stays idempotent.
export const HS_POOL = 'mikrolan-pool';
export const HS_DHCP = 'mikrolan-dhcp';
export const HS_PROFILE = 'mikrolan-hsprof';
export const HS_SERVER = 'mikrolan';

export interface PlanForProfile {
  userProfile: string;
  downloadKbps: number | null;
  uploadKbps: number | null;
  sharedUsers?: number; // logins simultanés (RouterOS shared-users)
}

export interface HotspotUserSpec {
  code: string;
  password: string;
  profile: string;
  limitUptime?: string; // RouterOS time, e.g. "60m"
  limitBytesTotal?: number;
  comment?: string;
}

export interface ConfigureHotspotOpts {
  iface: string;
  gateway: string; // e.g. 10.5.50.1
  prefix: number; // e.g. 24
  poolRange: string; // e.g. 10.5.50.10-10.5.50.254
  network: string; // e.g. 10.5.50.0/24
  dns: string; // e.g. 8.8.8.8
}

const idOf = (r?: ApiRow): string | undefined => r?.['.id'];

/**
 * Idempotently configures a hotspot on `iface` (address, pool, DHCP, profile,
 * server) — the API equivalent of `/ip/hotspot/setup`. EXPERIMENTAL: RouterOS
 * setup has subtle ordering/DNS/login nuances; validate end-to-end on a real
 * router and adjust before relying on it in production.
 */
export async function configureHotspot(
  c: RouterOsApiClient,
  o: ConfigureHotspotOpts,
): Promise<void> {
  const addresses = await c.command([
    '/ip/address/print',
    '=.proplist=.id,address,interface',
  ]);
  if (
    !addresses.some(
      (a) => a.interface === o.iface && a.address?.startsWith(`${o.gateway}/`),
    )
  ) {
    await c.command([
      '/ip/address/add',
      ...attrs({ address: `${o.gateway}/${o.prefix}`, interface: o.iface }),
    ]);
  }

  const pools = await c.command(['/ip/pool/print', '=.proplist=.id,name']);
  if (!pools.some((p) => p.name === HS_POOL)) {
    await c.command([
      '/ip/pool/add',
      ...attrs({ name: HS_POOL, ranges: o.poolRange }),
    ]);
  }

  const dhcp = await c.command([
    '/ip/dhcp-server/print',
    '=.proplist=.id,name',
  ]);
  if (!dhcp.some((d) => d.name === HS_DHCP)) {
    await c.command([
      '/ip/dhcp-server/add',
      ...attrs({
        name: HS_DHCP,
        interface: o.iface,
        'address-pool': HS_POOL,
        disabled: 'no',
        'lease-time': '1h',
      }),
    ]);
  }

  const nets = await c.command([
    '/ip/dhcp-server/network/print',
    '=.proplist=.id,address',
  ]);
  if (!nets.some((n) => n.address === o.network)) {
    await c.command([
      '/ip/dhcp-server/network/add',
      ...attrs({ address: o.network, gateway: o.gateway, 'dns-server': o.dns }),
    ]);
  }

  const profiles = await c.command([
    '/ip/hotspot/profile/print',
    '=.proplist=.id,name',
  ]);
  if (!profiles.some((p) => p.name === HS_PROFILE)) {
    await c.command([
      '/ip/hotspot/profile/add',
      ...attrs({
        name: HS_PROFILE,
        'hotspot-address': o.gateway,
        'login-by': 'http-chap,http-pap',
      }),
    ]);
  }

  const servers = await c.command(['/ip/hotspot/print', '=.proplist=.id,name']);
  if (!servers.some((s) => s.name === HS_SERVER)) {
    await c.command([
      '/ip/hotspot/add',
      ...attrs({
        name: HS_SERVER,
        interface: o.iface,
        'address-pool': HS_POOL,
        profile: HS_PROFILE,
        disabled: 'no',
      }),
    ]);
  }
}

/** Ensures a hotspot user-profile mirroring the Plan (rate-limit). Idempotent. */
export async function ensureUserProfile(
  c: RouterOsApiClient,
  plan: PlanForProfile,
): Promise<void> {
  // RouterOS rate-limit = "rx/tx" from the CLIENT's perspective: rx = client
  // upload, tx = client download. Only set when both are known.
  const rateLimit =
    plan.uploadKbps && plan.downloadKbps
      ? `${plan.uploadKbps}k/${plan.downloadKbps}k`
      : undefined;

  // `.proplist` is REQUIRED here: a bare print of hotspot user-profiles can
  // stall forever (0 bytes back) when another profile carries a large on-login/
  // on-logout script (e.g. left by MikroTicket). Fetching only .id+name avoids
  // serializing those fields.
  const rows = await c.command([
    '/ip/hotspot/user/profile/print',
    '=.proplist=.id,name',
  ]);
  const sharedUsers =
    plan.sharedUsers && plan.sharedUsers > 0 ? String(plan.sharedUsers) : undefined;
  const existing = rows.find((r) => r.name === plan.userProfile);
  const id = idOf(existing);
  if (id) {
    if (rateLimit || sharedUsers) {
      await c.command([
        '/ip/hotspot/user/profile/set',
        `=.id=${id}`,
        ...attrs({ 'rate-limit': rateLimit, 'shared-users': sharedUsers }),
      ]);
    }
    return;
  }
  await c.command([
    '/ip/hotspot/user/profile/add',
    ...attrs({
      name: plan.userProfile,
      'rate-limit': rateLimit,
      'shared-users': sharedUsers,
    }),
  ]);
}

export interface HotspotServer {
  id: string;
  name: string;
  interface: string;
}

export interface HotspotSettings {
  idleTimeoutMinutes: number | null;
  dnsName: string | null;
}

function parseTimeoutMinutes(value?: string): number | null {
  if (!value || value === 'none') return null;
  // RouterOS returns "00:10:00" (hh:mm:ss) or a short form like "10m".
  const hms = value.match(/^(\d+):(\d{2}):(\d{2})$/);
  if (hms) {
    return Number(hms[1]) * 60 + Number(hms[2]) + Math.round(Number(hms[3]) / 60);
  }
  const short = value.match(/^(\d+)m$/);
  return short ? Number(short[1]) : null;
}

/**
 * Picks which hotspot server to operate on. Prefers the one named exactly
 * `serverName` (mikrolan's own, created by `configureHotspot`). Routers
 * onboarded without that step expose their native server under another name —
 * MikroTik's default is `hotspot1` — so when the exact name is absent we fall
 * back to the router's real server: the sole one when there is only one,
 * otherwise the first by alphabetical name (deterministic and stable). Returns
 * `undefined` only when the router has no hotspot server at all.
 *
 * LIMITE CONNUE (routeur multi-serveurs sans serveur `mikrolan`) : le choix
 * alphabétique est déterministe mais arbitraire — il peut désigner un serveur
 * lié à une autre interface que celle visée, et donc scoper le firewall sur la
 * mauvaise interface. On ne force PAS ici un autre critère : aucun signal fiable
 * ne distingue « le bon » serveur côté API, et le cas mono-serveur (la quasi-
 * totalité du parc) doit rester inchangé. À traiter en amont le jour où un
 * routeur légitime expose plusieurs serveurs hotspot (p. ex. nom de serveur
 * stocké par routeur à l'onboarding).
 */
export function resolveHotspotServer(
  rows: ApiRow[],
  serverName: string,
): ApiRow | undefined {
  const exact = rows.find((s) => s.name === serverName);
  if (exact) return exact;
  const named = rows.filter((r) => r.name);
  if (named.length <= 1) return named[0];
  return [...named].sort((a, b) =>
    (a.name ?? '').localeCompare(b.name ?? ''),
  )[0];
}

/** Resolves the `/ip/hotspot/profile` name backing a given server. */
export async function profileNameForServer(
  c: RouterOsApiClient,
  serverName: string,
): Promise<string> {
  const servers = await c.command([
    '/ip/hotspot/print',
    '=.proplist=.id,name,profile',
  ]);
  const server = resolveHotspotServer(servers, serverName);
  if (!server?.profile) {
    throw new Error(`Hotspot server "${serverName}" not found`);
  }
  return server.profile;
}

/** Resolves the LAN interface a given hotspot server is bound to. */
async function hotspotInterface(
  c: RouterOsApiClient,
  serverName: string,
): Promise<string> {
  const servers = await c.command([
    '/ip/hotspot/print',
    '=.proplist=.id,name,interface',
  ]);
  const server = resolveHotspotServer(servers, serverName);
  if (!server?.interface) {
    throw new Error(`Hotspot server "${serverName}" not found`);
  }
  return server.interface;
}

/** Reads idle-timeout + dns-name from the profile behind a hotspot server. */
export async function getHotspotSettings(
  c: RouterOsApiClient,
  serverName: string,
): Promise<HotspotSettings> {
  const profileName = await profileNameForServer(c, serverName);
  const profiles = await c.command([
    '/ip/hotspot/profile/print',
    '=.proplist=.id,name,idle-timeout,dns-name',
  ]);
  const profile = profiles.find((p) => p.name === profileName);
  return {
    idleTimeoutMinutes: parseTimeoutMinutes(profile?.['idle-timeout']),
    dnsName: profile?.['dns-name'] || null,
  };
}

/** Updates idle-timeout + dns-name on the profile behind a hotspot server. */
export async function setHotspotSettings(
  c: RouterOsApiClient,
  serverName: string,
  settings: { idleTimeoutMinutes?: number | null; dnsName?: string | null },
): Promise<void> {
  const profileName = await profileNameForServer(c, serverName);
  const profiles = await c.command([
    '/ip/hotspot/profile/print',
    '=.proplist=.id,name',
  ]);
  const id = profiles.find((p) => p.name === profileName)?.['.id'];
  if (!id) throw new Error(`Hotspot profile "${profileName}" not found`);

  const data: Record<string, string | undefined> = {};
  if (settings.idleTimeoutMinutes !== undefined) {
    data['idle-timeout'] =
      settings.idleTimeoutMinutes === null
        ? 'none'
        : `${settings.idleTimeoutMinutes}m`;
  }
  if (settings.dnsName !== undefined) {
    data['dns-name'] = settings.dnsName ?? '';
  }
  await c.command(['/ip/hotspot/profile/set', `=.id=${id}`, ...attrs(data)]);
}

export interface UserProfile {
  id: string;
  name: string;
  sharedUsers: number;
  rateLimit: string | null;
}

/** Lists hotspot user-profiles on the router (plans configured on the device). */
export async function listUserProfiles(
  c: RouterOsApiClient,
): Promise<UserProfile[]> {
  const rows = await c.command([
    '/ip/hotspot/user/profile/print',
    '=.proplist=.id,name,shared-users,rate-limit',
  ]);
  return rows
    .filter((r) => r.name && r.name !== 'default')
    .map((r) => ({
      id: r['.id'] ?? '',
      name: r.name ?? '',
      sharedUsers: Number(r['shared-users']) || 1,
      rateLimit: r['rate-limit'] || null,
    }));
}

export interface UserProfilePatch {
  name?: string;
  sharedUsers?: number;
  /** `null` retire la limite de débit (illimité). */
  rateLimit?: string | null;
}

/** Met à jour un user-profile hotspot existant. */
export async function updateUserProfile(
  c: RouterOsApiClient,
  mikrotikId: string,
  patch: UserProfilePatch,
): Promise<void> {
  const words = ['/ip/hotspot/user/profile/set', `=.id=${mikrotikId}`];
  if (patch.name !== undefined) words.push(`=name=${patch.name}`);
  if (patch.sharedUsers !== undefined) {
    words.push(`=shared-users=${patch.sharedUsers}`);
  }
  // Chaîne vide : RouterOS efface la limite, ce qui vaut « illimité ».
  if (patch.rateLimit !== undefined) {
    words.push(`=rate-limit=${patch.rateLimit ?? ''}`);
  }
  await c.command(words);
}

/** Supprime un user-profile hotspot. */
export async function removeUserProfile(
  c: RouterOsApiClient,
  mikrotikId: string,
): Promise<void> {
  await c.command(['/ip/hotspot/user/profile/remove', `=.id=${mikrotikId}`]);
}

/** Lists the hotspot servers on the router (for the ticket « Serveur Hotspot »). */
export async function listHotspotServers(
  c: RouterOsApiClient,
): Promise<HotspotServer[]> {
  const rows = await c.command([
    '/ip/hotspot/print',
    '=.proplist=.id,name,interface',
  ]);
  return rows
    .filter((r) => r.name)
    .map((r) => ({
      id: r['.id'] ?? '',
      name: r.name ?? '',
      interface: r.interface ?? '',
    }));
}

export interface RouterInterface {
  name: string;
  type: string;
  running?: boolean;
}

/**
 * Lists the router's interfaces for the hotspot « Interface » dropdown.
 * Minimal projection only (name/type/running) — no MAC/address/infra detail.
 */
export async function listInterfaces(
  c: RouterOsApiClient,
): Promise<RouterInterface[]> {
  const rows = await c.command([
    '/interface/print',
    '=.proplist=name,type,running',
  ]);
  return rows
    .filter((r) => r.name)
    .map((r) => {
      const iface: RouterInterface = {
        name: r.name ?? '',
        type: r.type ?? '',
      };
      if (r.running !== undefined) iface.running = r.running === 'true';
      return iface;
    });
}

/** Adds a hotspot user (voucher). Returns the RouterOS `.id`. */
export async function addHotspotUser(
  c: RouterOsApiClient,
  u: HotspotUserSpec,
): Promise<string> {
  const rows = await c.command([
    '/ip/hotspot/user/add',
    ...attrs({
      name: u.code,
      password: u.password,
      profile: u.profile,
      'limit-uptime': u.limitUptime,
      'limit-bytes-total': u.limitBytesTotal,
      comment: u.comment,
    }),
  ]);
  return rows.find((r) => 'ret' in r)?.ret ?? '';
}

export interface RouterHotspotUser {
  id: string;
  name: string;
  password: string;
  profile: string;
  /** RouterOS time ("0s" tant que le ticket n'a jamais servi). */
  uptime: string;
  disabled: boolean;
}

/**
 * Lit les hotspot users déjà présents sur le routeur (lecture seule). Les entrées
 * système (`default=true`, ex. `default-trial`) ne sont pas des tickets.
 */
export async function listHotspotUsers(
  c: RouterOsApiClient,
): Promise<RouterHotspotUser[]> {
  const rows = await c.command([
    '/ip/hotspot/user/print',
    '=.proplist=.id,name,password,profile,uptime,disabled,default',
  ]);
  return rows
    .filter((r) => r['.id'] && r.name && r.default !== 'true')
    .map((r) => ({
      id: r['.id'],
      name: r.name,
      password: r.password ?? '',
      profile: r.profile || 'default',
      uptime: r.uptime || '0s',
      disabled: r.disabled === 'true',
    }));
}

export type IpBindingType = 'bypassed' | 'blocked' | 'regular';

export interface IpBinding {
  id: string;
  macAddress: string;
  ipAddress?: string;
  server?: string;
  type: IpBindingType;
  comment?: string;
}

export interface IpBindingSpec {
  macAddress: string;
  ipAddress?: string;
  server?: string;
  type: IpBindingType;
  comment?: string;
}

/** Lists /ip/hotspot/ip-binding entries (bypass/block MAC devices). */
export async function listIpBindings(
  c: RouterOsApiClient,
): Promise<IpBinding[]> {
  const rows = await c.command([
    '/ip/hotspot/ip-binding/print',
    '=.proplist=.id,mac-address,address,server,type,comment',
  ]);
  return rows.map((r) => ({
    id: r['.id'] ?? '',
    macAddress: r['mac-address'] ?? '',
    ipAddress: r.address || undefined,
    server: r.server || undefined,
    type: (r.type as IpBindingType) || 'regular',
    comment: r.comment || undefined,
  }));
}

/** Updates an existing IP binding by RouterOS `.id`. */
export async function updateIpBinding(
  c: RouterOsApiClient,
  mikrotikId: string,
  b: Partial<IpBindingSpec>,
): Promise<void> {
  const data: Record<string, string> = {};
  if (b.macAddress) data['mac-address'] = b.macAddress;
  if (b.type) data.type = b.type;
  if (b.ipAddress !== undefined) data.address = b.ipAddress ?? '';
  if (b.comment !== undefined) data.comment = b.comment ?? '';
  await c.command([
    '/ip/hotspot/ip-binding/set',
    `=.id=${mikrotikId}`,
    ...attrs(data),
  ]);
}

/** Adds an IP binding. Returns the RouterOS `.id`. */
export async function addIpBinding(
  c: RouterOsApiClient,
  b: IpBindingSpec,
): Promise<string> {
  const rows = await c.command([
    '/ip/hotspot/ip-binding/add',
    ...attrs({
      'mac-address': b.macAddress,
      address: b.ipAddress,
      server: b.server,
      type: b.type,
      comment: b.comment,
    }),
  ]);
  return rows.find((r) => 'ret' in r)?.ret ?? '';
}

// Standard hotspot-billing anti-tethering recipe: client OSes send TTL=64/128
// on their own traffic; a shared/tethered device is one extra hop away, so its
// forwarded packets arrive with TTL-1. Dropping ttl=63/127 in forward blocks
// tethered traffic without touching direct client traffic. Idempotent via a
// stable comment; ⚠️ never applied automatically — the operator enables it
// explicitly from the app, ideally off-peak, since a live hotspot serves real
// paying customers.
const TETHER_RULE_COMMENT = 'mikrolan-antitether';

// `drop` is a /ip/firewall/filter action, not a mangle one (mangle only
// marks/rewrites packets — accept/drop decisions belong to the filter
// table). Confirmed live: mangle rejected action=drop with "input does not
// match any value of action".
export async function isInternetSharingBlocked(
  c: RouterOsApiClient,
): Promise<boolean> {
  const rows = await c.command([
    '/ip/firewall/filter/print',
    '=.proplist=.id,comment',
  ]);
  return rows.some((r) => r.comment === TETHER_RULE_COMMENT);
}

export async function setInternetSharingBlocked(
  c: RouterOsApiClient,
  blocked: boolean,
): Promise<void> {
  const rows = await c.command([
    '/ip/firewall/filter/print',
    '=.proplist=.id,comment,ttl',
  ]);
  const ours = rows.filter((r) => r.comment === TETHER_RULE_COMMENT);

  if (!blocked) {
    for (const r of ours) {
      const id = r['.id'];
      if (id) await c.command(['/ip/firewall/filter/remove', `=.id=${id}`]);
    }
    return;
  }

  // RouterOS 7.x's `ttl` matcher takes an operator-prefixed value, not a bare
  // integer: confirmed via `/ip/firewall/mangle/export` on the live router,
  // which showed a GUI-created rule stored as `ttl=equal:63` (also accepts
  // `less-than:`/`greater-than:`). The plain integer form ("63") is rejected
  // by the API with "invalid value for argument ttl" even though it matches
  // the older help.mikrotik.com wording — that doc is stale for this syntax.
  const requiredTtls = ['equal:63', 'equal:127'];
  const presentTtls = new Set(ours.map((r) => r.ttl));
  const missing = requiredTtls.filter((ttl) => !presentTtls.has(ttl));
  if (missing.length === 0) return; // toutes les règles présentes, idempotent

  // Idempotence PAR règle : si un appel précédent a posé equal:63 mais échoué
  // avant equal:127, on recrée uniquement la (les) règle(s) manquante(s), au
  // lieu de court-circuiter dès qu'une seule règle de MikroLan existe.
  // Scope to the actual hotspot interface: an unscoped chain=forward rule
  // matches ALL forwarded traffic on the router (VPN, management, other
  // interfaces), not just hotspot clients.
  const inInterface = await hotspotInterface(c, HS_SERVER);
  for (const ttl of missing) {
    await c.command([
      '/ip/firewall/filter/add',
      ...attrs({
        chain: 'forward',
        'in-interface': inInterface,
        protocol: 'tcp',
        'connection-state': 'new',
        ttl,
        action: 'drop',
        comment: TETHER_RULE_COMMENT,
      }),
    ]);
  }
}

export async function removeIpBinding(
  c: RouterOsApiClient,
  mikrotikId: string,
): Promise<void> {
  await c.command(['/ip/hotspot/ip-binding/remove', `=.id=${mikrotikId}`]);
}

export async function removeHotspotUser(
  c: RouterOsApiClient,
  mikrotikId: string,
): Promise<void> {
  await c.command(['/ip/hotspot/user/remove', `=.id=${mikrotikId}`]);
}

// ─── RADIUS delegation (PR4) ───────────────────────────────────────────────
// Bascule du provisioning hotspot direct vers la délégation à FreeRADIUS : un
// client RADIUS pointant vers le VPS (serveur WG) + le profil hotspot passé en
// use-radius. Tous les prints respectent .proplist (cf. ensureUserProfile).

/**
 * Idempotently ensures a `/radius` client for the hotspot pointing at `server`
 * (the VPS WireGuard gateway) with the shared `secret`. Check-then-create : si
 * un client (address==server, service inclut 'hotspot') existe déjà, on réaligne
 * seulement son secret ; sinon on l'ajoute.
 */
export async function ensureRadiusClient(
  c: RouterOsApiClient,
  o: { server: string; secret: string },
): Promise<void> {
  const rows = await c.command(['/radius/print', '=.proplist=.id,address,service']);
  const existing = rows.find(
    (r) =>
      r.address === o.server &&
      (r.service ?? '').split(',').some((s) => s.trim() === 'hotspot'),
  );
  const id = idOf(existing);
  if (id) {
    await c.command(['/radius/set', `=.id=${id}`, ...attrs({ secret: o.secret })]);
    return;
  }
  await c.command([
    '/radius/add',
    ...attrs({ service: 'hotspot', address: o.server, secret: o.secret }),
  ]);
}

/**
 * Active la réception des paquets CoA / Disconnect-Messages (RFC 5176) sur le
 * routeur. `/radius incoming` est un singleton RouterOS : on `set` (pas `add`),
 * ce qui est naturellement idempotent. Sans `accept=yes`, RouterOS ignore
 * silencieusement les paquets CoA/Disconnect émis par le VPS
 * (`radius-coa.service`), rendant `disconnectVoucherEverywhere` inopérant même
 * avec `RADIUS_COA_ENABLED`.
 *
 * Prérequis firewall (non géré ici) : le port CoA (3799/udp) doit être joignable
 * du VPS vers le routeur via `wg-mgmt`.
 */
export async function ensureRadiusIncoming(
  c: RouterOsApiClient,
  o: { port?: number } = {},
): Promise<void> {
  await c.command([
    '/radius/incoming/set',
    ...attrs({ accept: 'yes', port: String(o.port ?? 3799) }),
  ]);
}

/**
 * Passe le profil hotspot `profileName` en délégation RADIUS (use-radius=yes,
 * radius-accounting=yes, radius-interim-update). Throw si le profil est absent.
 */
export async function ensureHotspotUsesRadius(
  c: RouterOsApiClient,
  profileName: string,
  o: { interimUpdate?: string } = {},
): Promise<void> {
  const rows = await c.command([
    '/ip/hotspot/profile/print',
    '=.proplist=.id,name,use-radius',
  ]);
  const id = idOf(rows.find((r) => r.name === profileName));
  if (!id) throw new Error(`Hotspot profile "${profileName}" not found`);
  await c.command([
    '/ip/hotspot/profile/set',
    `=.id=${id}`,
    ...attrs({
      'use-radius': 'yes',
      'radius-accounting': 'yes',
      // RouterOS : le paramètre du profil hotspot est `radius-interim-update`
      // (et non `interim-update`, qui est rejeté « unknown parameter »).
      'radius-interim-update': o.interimUpdate ?? '30s',
    }),
  ]);
}

/** Rollback de ensureHotspotUsesRadius : repasse le profil en gestion locale. */
export async function disableHotspotRadius(
  c: RouterOsApiClient,
  profileName: string,
): Promise<void> {
  const rows = await c.command([
    '/ip/hotspot/profile/print',
    '=.proplist=.id,name,use-radius',
  ]);
  const id = idOf(rows.find((r) => r.name === profileName));
  if (!id) throw new Error(`Hotspot profile "${profileName}" not found`);
  await c.command([
    '/ip/hotspot/profile/set',
    `=.id=${id}`,
    ...attrs({ 'use-radius': 'no', 'radius-accounting': 'no' }),
  ]);
}

/** Confirme l'état de délégation RADIUS d'un profil hotspot (use-radius=yes). */
export async function hotspotProfileUsesRadius(
  c: RouterOsApiClient,
  profileName: string,
): Promise<boolean> {
  const rows = await c.command([
    '/ip/hotspot/profile/print',
    '=.proplist=.id,name,use-radius',
  ]);
  // L'API RouterOS renvoie les booléens en `true`/`false` (le CLI affiche
  // yes/no). On accepte les deux pour ne pas faire échouer la confirmation
  // après un `set use-radius=yes` pourtant appliqué.
  const value = rows.find((r) => r.name === profileName)?.['use-radius'];
  return value === 'yes' || value === 'true';
}

export function listActive(c: RouterOsApiClient): Promise<ApiRow[]> {
  // Scope to the fields we reflect — keeps replies small and dodges any
  // stall on heavy computed columns (see ensureUserProfile).
  return c.command([
    '/ip/hotspot/active/print',
    '=.proplist=.id,user,address,mac-address,bytes-in,bytes-out,uptime',
  ]);
}

export async function removeActive(
  c: RouterOsApiClient,
  mikrotikId: string,
): Promise<void> {
  await c.command(['/ip/hotspot/active/remove', `=.id=${mikrotikId}`]);
}

/**
 * Coupe TOUTES les sessions hotspot actives d'un utilisateur (code voucher) sur
 * CE routeur via l'API RouterOS — le vrai mécanisme de déconnexion forcée, le
 * CoA RADIUS étant une impasse (RouterOS hotspot renvoie Disconnect-NAK /
 * Error-Cause 406). On liste `/ip/hotspot/active` en projetant `.id,user`
 * (projection obligatoire, cf. listActive : évite de sérialiser des colonnes
 * calculées lourdes), on filtre côté serveur sur `?user=` ET on re-filtre côté
 * client sur `user` (le filtre serveur n'est pas toujours fiable), puis on
 * `/ip/hotspot/active/remove` chaque `.id`. Idempotent : aucune session active
 * → 0 remove, pas d'erreur. Renvoie le nombre de sessions retirées. Ne logge
 * jamais de secret.
 */
export async function removeHotspotActiveByUser(
  c: RouterOsApiClient,
  userName: string,
): Promise<number> {
  const rows = await c.command([
    '/ip/hotspot/active/print',
    '=.proplist=.id,user',
    `?user=${userName}`,
  ]);
  const ids = rows
    .filter((r) => r.user === userName)
    .map((r) => r['.id'])
    .filter((id): id is string => Boolean(id));
  for (const id of ids) {
    // Session close entre la lecture et le retrait : les suivantes doivent quand même sauter.
    await ignoreMissing(removeActive(c, id));
  }
  return ids.length;
}

async function ignoreMissing(removal: Promise<unknown>): Promise<void> {
  try {
    await removal;
  } catch (err) {
    if (!/no such item/i.test(err instanceof Error ? err.message : String(err))) throw err;
  }
}

/**
 * Supprime l'utilisateur hotspot d'un ticket en le retrouvant par son nom. Un `.id`
 * mémorisé peut avoir été réattribué par RouterOS à l'utilisateur d'un autre client.
 *
 * Un nom non ASCII saisi dans WinBox peut ne pas être retrouvé par `?name=` (octets
 * différents) : on relit alors `knownId`, retiré seulement s'il porte toujours ce nom.
 */
export async function removeHotspotUserByName(
  c: RouterOsApiClient,
  userName: string,
  knownId?: string,
): Promise<void> {
  const find = (query: string) =>
    c.command(['/ip/hotspot/user/print', '=.proplist=.id,name', query]);
  let rows = await find(`?name=${userName}`);
  if (rows.length === 0 && knownId && /[^\x20-\x7e]/.test(userName)) {
    rows = await find(`?.id=${knownId}`);
  }
  for (const row of rows) {
    const id = row['.id'];
    if (id && row.name === userName) await ignoreMissing(removeHotspotUser(c, id));
  }
}

async function removeHotspotCookiesByUser(c: RouterOsApiClient, userName: string): Promise<void> {
  const rows = await c.command(['/ip/hotspot/cookie/print', '=.proplist=.id,user', `?user=${userName}`]);
  for (const row of rows) {
    const id = row['.id'];
    if (id && row.user === userName) await ignoreMissing(c.command(['/ip/hotspot/cookie/remove', `=.id=${id}`]));
  }
}

/**
 * Coupe définitivement un ticket sur un routeur. L'utilisateur part en premier pour
 * qu'aucune reconnexion ne passe entre les retraits. `mikrotikId` est nul quand le
 * routeur ne porte pas l'utilisateur (RADIUS, roaming) : seules les sessions sautent.
 * Sa valeur ne sert que de repli pour un nom non ASCII (voir `removeHotspotUserByName`).
 */
export async function cutHotspotUser(
  c: RouterOsApiClient,
  userName: string,
  mikrotikId: string | null,
): Promise<void> {
  if (mikrotikId) await removeHotspotUserByName(c, userName, mikrotikId);
  await removeHotspotActiveByUser(c, userName);
  // L'utilisateur n'existe plus : un cookie restant ne doit pas bloquer la coupure.
  await removeHotspotCookiesByUser(c, userName).catch((err: unknown) => {
    new Logger('cutHotspotUser').warn(`cookies restants: ${err instanceof Error ? err.message : String(err)}`);
  });
}

// ─── Page de connexion (login.html) ─────────────────────────────────────────

/** Dossier que mikrolan possède sur le routeur : les pages d'origine ne sont jamais modifiées. */
export const LOGIN_PAGE_DIR = 'mikrolan-login';
const LOGIN_PAGE_GARDEN_COMMENT = 'mikrolan-pay';
const DEFAULT_HTML_DIR = 'hotspot';

/** Préfixe des fichiers annexes de la page (style, script), nommés d'après leur contenu. */
const LOGIN_PAGE_ASSET_PREFIX = 'ml-';

export interface LoginPageUpload {
  /** Nom du fichier dans le dossier de pages. */
  name: string;
  /** Adresse HTTPS où le routeur le télécharge. */
  url: string;
  /** Contenu attendu : le fichier reçu doit lui être identique. */
  content: string;
}

export interface DeployLoginPageOpts {
  serverName: string;
  /** Fichiers de la page, dans l'ordre de pose : `login.html` en dernier. */
  files: LoginPageUpload[];
  /** Hôtes que l'acheteur non connecté doit pouvoir joindre pour payer. */
  walledGardenHosts: string[];
}

export interface DeployedLoginPage {
  directory: string;
  /** Dossier en service avant nous ; `null` si le routeur pointait déjà sur le nôtre. */
  previousDirectory: string | null;
}

/**
 * Notre dossier, à côté de celui en service : un routeur à mémoire flash range
 * ses pages sous `flash/`, et un fichier écrit ailleurs disparaît au redémarrage.
 */
export function loginPageDirectoryFor(currentDirectory: string): string {
  const slash = currentDirectory.lastIndexOf('/');
  return slash < 0 ? LOGIN_PAGE_DIR : `${currentDirectory.slice(0, slash)}/${LOGIN_PAGE_DIR}`;
}

/** Dossier d'usine correspondant, quand l'ancien réglage n'est plus connu. */
export function defaultHtmlDirectoryFor(loginPageDirectory: string): string {
  const slash = loginPageDirectory.lastIndexOf('/');
  return slash < 0 ? DEFAULT_HTML_DIR : `${loginPageDirectory.slice(0, slash)}/${DEFAULT_HTML_DIR}`;
}

async function hotspotProfile(
  c: RouterOsApiClient,
  serverName: string,
): Promise<{ id: string; htmlDirectory: string }> {
  const profileName = await profileNameForServer(c, serverName);
  const profiles = await c.command([
    '/ip/hotspot/profile/print',
    '=.proplist=.id,name,html-directory',
  ]);
  const profile = profiles.find((p) => p.name === profileName);
  const id = idOf(profile);
  if (!id) throw new Error(`Hotspot profile "${profileName}" not found`);
  return { id, htmlDirectory: profile?.['html-directory'] || DEFAULT_HTML_DIR };
}

function setHtmlDirectory(c: RouterOsApiClient, profileId: string, directory: string) {
  return c.command([
    '/ip/hotspot/profile/set',
    `=.id=${profileId}`,
    ...attrs({ 'html-directory': directory }),
  ]);
}

async function removeLoginPageGarden(c: RouterOsApiClient): Promise<void> {
  const rows = await c.command([
    '/ip/hotspot/walled-garden/ip/print',
    '=.proplist=.id,comment',
  ]);
  for (const row of rows) {
    const id = idOf(row);
    if (id && row.comment === LOGIN_PAGE_GARDEN_COMMENT) {
      await c.command(['/ip/hotspot/walled-garden/ip/remove', `=.id=${id}`]);
    }
  }
}

/** Rend la liste d'hôtes ouverts identique à `hosts` (ajouts et retraits). */
async function syncLoginPageGarden(c: RouterOsApiClient, hosts: string[]): Promise<void> {
  const rows = await c.command([
    '/ip/hotspot/walled-garden/ip/print',
    '=.proplist=.id,dst-host,comment',
  ]);
  const ours = rows.filter((r) => r.comment === LOGIN_PAGE_GARDEN_COMMENT);
  for (const row of ours) {
    const id = idOf(row);
    if (id && !hosts.includes(row['dst-host'] ?? '')) {
      await c.command(['/ip/hotspot/walled-garden/ip/remove', `=.id=${id}`]);
    }
  }
  for (const host of hosts) {
    if (ours.some((r) => r['dst-host'] === host)) continue;
    await c.command([
      '/ip/hotspot/walled-garden/ip/add',
      ...attrs({ 'dst-host': host, action: 'accept', comment: LOGIN_PAGE_GARDEN_COMMENT }),
    ]);
  }
}

/**
 * Fait télécharger un fichier par le routeur puis le relit par l'API. Un
 * routeur n'a pas de magasin d'autorités : le certificat du téléchargement ne
 * peut pas être vérifié, donc c'est la relecture, sur le canal authentifié de
 * l'API, qui prouve que le fichier posé est bien le nôtre.
 */
async function fetchVerified(
  c: RouterOsApiClient,
  directory: string,
  file: LoginPageUpload,
): Promise<void> {
  const path = `${directory}/${file.name}`;
  await c.command([
    '/tool/fetch',
    ...attrs({ url: file.url, mode: 'https', 'dst-path': path, 'check-certificate': 'no' }),
  ]);
  const rows = await c.command(['/file/print', '=.proplist=name,contents', `?name=${path}`]);
  if (rows[0]?.contents !== file.content) {
    throw new Error(`Login page file "${path}" does not match what was sent`);
  }
}

/** Retire les styles et scripts d'anciennes publications, devenus inutiles. */
async function removeStaleLoginPageAssets(
  c: RouterOsApiClient,
  directory: string,
  keep: string[],
): Promise<void> {
  const prefix = `${directory}/${LOGIN_PAGE_ASSET_PREFIX}`;
  const rows = await c.command(['/file/print', '=.proplist=.id,name']);
  for (const row of rows) {
    const id = idOf(row);
    const name = row.name ?? '';
    if (id && name.startsWith(prefix) && !keep.includes(name.slice(directory.length + 1))) {
      await c.command(['/file/remove', `=.id=${id}`]);
    }
  }
}

/**
 * Met en service la page de connexion : le profil hotspot bascule sur notre
 * dossier, puis le routeur y télécharge chaque fichier. Si l'un d'eux n'arrive
 * pas identique à l'original, le profil revient aussitôt à son dossier
 * précédent : un hotspot ne reste jamais sur une page absente ou altérée.
 */
export async function deployLoginPage(
  c: RouterOsApiClient,
  o: DeployLoginPageOpts,
): Promise<DeployedLoginPage> {
  const profile = await hotspotProfile(c, o.serverName);
  const alreadyOurs = profile.htmlDirectory.split('/').pop() === LOGIN_PAGE_DIR;
  const directory = alreadyOurs
    ? profile.htmlDirectory
    : loginPageDirectoryFor(profile.htmlDirectory);

  // Bascule d'abord : RouterOS crée alors le dossier avec ses pages d'usine,
  // que seule `login.html` vient ensuite remplacer.
  if (!alreadyOurs) await setHtmlDirectory(c, profile.id, directory);
  try {
    for (const file of o.files) await fetchVerified(c, directory, file);
  } catch (e) {
    if (!alreadyOurs) await setHtmlDirectory(c, profile.id, profile.htmlDirectory);
    throw e;
  }

  await removeStaleLoginPageAssets(
    c,
    directory,
    o.files.map((f) => f.name),
  );
  await syncLoginPageGarden(c, o.walledGardenHosts);
  return { directory, previousDirectory: alreadyOurs ? null : profile.htmlDirectory };
}

/** Remet le profil hotspot sur son dossier d'avant et referme les hôtes de paiement. */
export async function restoreLoginPage(
  c: RouterOsApiClient,
  o: { serverName: string; previousDirectory: string },
): Promise<void> {
  const profile = await hotspotProfile(c, o.serverName);
  if (profile.htmlDirectory !== o.previousDirectory) {
    await setHtmlDirectory(c, profile.id, o.previousDirectory);
  }
  await removeLoginPageGarden(c);
}
