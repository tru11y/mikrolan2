import { api, type RouterImportPreview, type RouterImportResult } from '@/src/lib/api';
import { lanBlockMessageKey, resolveVerifiedLanRoute } from '@/src/lib/lanRouting';
import { listHotspotUsersLan } from '@/src/services/mikrotik-lan/hotspotLan';
import { LAN_IMPORT_CHUNK, chunk, mergePreviews, splitLanUsers, type LanCandidate } from './routerImport';

// Un routeur chargé (plusieurs milliers de tickets) répond lentement à la lecture complète.
const LAN_READ_TIMEOUT_MS = 60_000;

/** Le routeur n'est pas joignable en direct : `messageKey` est une clé i18n à afficher. */
export class LanImportBlockedError extends Error {
  constructor(public readonly messageKey: string) {
    super(messageKey);
    this.name = 'LanImportBlockedError';
  }
}

export interface LanImportScan {
  preview: RouterImportPreview;
  candidates: LanCandidate[];
  observedRouterIdentity?: string;
}

/**
 * Routeur LOCAL : lit les tickets du MikroTik en direct (jamais sans identité VERIFIED
 * pour CE routerId), puis demande au serveur ce qui est importable. Lecture seule.
 */
export async function scanLanImport(routerId: string): Promise<LanImportScan> {
  const route = await resolveVerifiedLanRoute(routerId);
  if (!route.creds) {
    throw new LanImportBlockedError(
      route.state === 'NO_CREDS'
        ? 'tickets.localCredsRequired'
        : (lanBlockMessageKey(route.state) ?? 'tickets.lanMismatchBlock'),
    );
  }
  const observedRouterIdentity = route.observedIdentity ?? undefined;
  const users = await listHotspotUsersLan({ ...route.creds, timeoutMs: LAN_READ_TIMEOUT_MS });
  const split = splitLanUsers(users);
  const previews: RouterImportPreview[] = [];
  for (const items of chunk(split.candidates, LAN_IMPORT_CHUNK)) {
    previews.push(await api.routers.previewRouterImportLan(routerId, { items, observedRouterIdentity }));
  }
  return {
    preview: mergePreviews(previews, {
      totalOnRouter: users.length,
      alreadyUsed: split.alreadyUsed,
      disabled: split.disabled,
    }),
    candidates: split.candidates,
    observedRouterIdentity,
  };
}

export async function runLanImport(routerId: string, scan: LanImportScan): Promise<Pick<RouterImportResult, 'imported'>> {
  let imported = 0;
  for (const items of chunk(scan.candidates, LAN_IMPORT_CHUNK)) {
    const res = await api.routers.importRouterTicketsLan(routerId, {
      items,
      observedRouterIdentity: scan.observedRouterIdentity,
    });
    imported += res.imported;
  }
  return { imported };
}
