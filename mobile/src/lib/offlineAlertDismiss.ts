/** Clé AsyncStorage : routeur → dernier signal de vie au moment où l'alerte a été fermée. */
export const OFFLINE_DISMISS_KEY = 'mikrolan_offline_alert_dismissed';

export type DismissMap = Record<string, string>;

export function parseDismissMap(raw: string | null): DismissMap {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}

/**
 * L'alerte reste fermée pour CETTE coupure seulement : une nouvelle coupure
 * (dernier signal de vie différent) la fait réapparaître.
 */
export function isOfflineAlertDismissed(map: DismissMap, routerId: string, lastHeartbeat: string | null): boolean {
  return map[routerId] === (lastHeartbeat ?? 'none');
}

export function dismissOfflineAlert(map: DismissMap, routerId: string, lastHeartbeat: string | null): DismissMap {
  return { ...map, [routerId]: lastHeartbeat ?? 'none' };
}
