import type { RouterImportPreview } from './api';

type Translate = (key: string, opts?: Record<string, unknown>) => string;

/**
 * Texte du dialogue « Importer les tickets du routeur » : ce qui sera repris,
 * puis ce qui est laissé de côté et pourquoi. L'import ne modifie jamais le routeur.
 */
export function buildImportMessage(t: Translate, preview: RouterImportPreview): string {
  const lines: string[] = [];
  if (preview.importable === 0) {
    lines.push(t('fichiers.importNothing', { count: preview.totalOnRouter }));
  } else {
    lines.push(t('fichiers.importReady', { count: preview.importable }));
    lines.push(preview.byPlan.map((p) => `• ${p.planName} : ${p.count}`).join('\n'));
  }
  if (preview.unmatchedProfiles.length > 0) {
    const profiles = preview.unmatchedProfiles.map((p) => `• ${p.profile} : ${p.count}`).join('\n');
    lines.push(`${t('fichiers.importUnmatched')}\n${profiles}`);
  }
  const skipped: string[] = [];
  if (preview.alreadyInMikrolan > 0) skipped.push(t('fichiers.importSkippedKnown', { count: preview.alreadyInMikrolan }));
  if (preview.alreadyUsed > 0) skipped.push(t('fichiers.importSkippedUsed', { count: preview.alreadyUsed }));
  if (preview.disabled > 0) skipped.push(t('fichiers.importSkippedDisabled', { count: preview.disabled }));
  if (preview.invalid > 0) skipped.push(t('fichiers.importSkippedInvalid', { count: preview.invalid }));
  if (skipped.length > 0) lines.push(skipped.join('\n'));
  lines.push(t('fichiers.importReadOnly'));
  return lines.join('\n\n');
}

export interface LanHotspotUser {
  mikrotikId: string;
  name: string;
  password: string;
  profile: string;
  uptime: string;
  disabled: boolean;
}

export type LanCandidate = Pick<LanHotspotUser, 'mikrotikId' | 'name' | 'password' | 'profile'>;

/** Taille d'un paquet envoyé au serveur (borne du schéma backend : 2000). */
export const LAN_IMPORT_CHUNK = 1000;

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Seuls les tickets jamais utilisés et actifs sont candidats à l'import. */
export function splitLanUsers(users: LanHotspotUser[]): {
  candidates: LanCandidate[];
  alreadyUsed: number;
  disabled: number;
} {
  const candidates: LanCandidate[] = [];
  let alreadyUsed = 0;
  let disabled = 0;
  for (const u of users) {
    if (u.disabled) disabled++;
    else if (!/^(0s|0+(:0+)*)$/.test(u.uptime)) alreadyUsed++;
    else candidates.push({ mikrotikId: u.mikrotikId, name: u.name, password: u.password, profile: u.profile });
  }
  return { candidates, alreadyUsed, disabled };
}

/** Additionne les aperçus renvoyés paquet par paquet ; les compteurs lus sur le routeur viennent du mobile. */
export function mergePreviews(
  previews: RouterImportPreview[],
  fromRouter: Pick<RouterImportPreview, 'totalOnRouter' | 'alreadyUsed' | 'disabled'>,
): RouterImportPreview {
  const byPlan = new Map<string, RouterImportPreview['byPlan'][number]>();
  const unmatched = new Map<string, RouterImportPreview['unmatchedProfiles'][number]>();
  const merged: RouterImportPreview = {
    ...fromRouter,
    importable: 0,
    alreadyInMikrolan: 0,
    invalid: 0,
    byPlan: [],
    unmatchedProfiles: [],
  };
  for (const p of previews) {
    merged.importable += p.importable;
    merged.alreadyInMikrolan += p.alreadyInMikrolan;
    merged.invalid += p.invalid;
    for (const row of p.byPlan) {
      const prev = byPlan.get(row.planId);
      byPlan.set(row.planId, prev ? { ...prev, count: prev.count + row.count } : row);
    }
    for (const row of p.unmatchedProfiles) {
      const prev = unmatched.get(row.profile);
      unmatched.set(row.profile, prev ? { ...prev, count: prev.count + row.count } : row);
    }
  }
  merged.byPlan = [...byPlan.values()];
  merged.unmatchedProfiles = [...unmatched.values()];
  return merged;
}
