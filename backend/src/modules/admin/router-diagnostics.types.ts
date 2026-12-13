/**
 * Rapport de diagnostic routeur pour le SUPER_ADMIN. Un diagnostic est une liste
 * de checks indépendants ; chaque check porte son propre statut, un remède
 * lisible et, le cas échéant, le résultat d'une tentative de réparation auto.
 *
 * La logique de verdict est pure (aucune I/O) pour être testable unitairement.
 */

export type CheckStatus = 'OK' | 'WARN' | 'FAIL' | 'SKIP';

/** Identifiants stables des checks (contrat UI + tests). */
export type CheckId =
  | 'subscription'
  | 'mode'
  | 'creds'
  | 'peer'
  | 'handshake'
  | 'api'
  | 'ports'
  | 'hotspot';

export type FixOutcome = 'FIXED' | 'FAILED' | 'NOT_ATTEMPTED' | 'NOT_FIXABLE';

export interface DiagnosticCheck {
  id: CheckId;
  label: string;
  status: CheckStatus;
  /** Explication courte, orientée action (ce qui va / ne va pas). */
  detail: string;
  /** Geste correctif lisible quand la réparation auto n'est pas possible. */
  remedy?: string;
  /** Une réparation automatique existe pour ce défaut. */
  fixable: boolean;
  /** Renseigné uniquement après un passage d'auto-fix. */
  fixOutcome?: FixOutcome;
}

export type Verdict = 'HEALTHY' | 'ISSUES' | 'CRITICAL';

export interface DiagnosticReport {
  routerId: string;
  tenantId: string;
  tenant: string;
  routerLabel: string;
  wgIp: string | null;
  generatedAt: string;
  verdict: Verdict;
  checks: DiagnosticCheck[];
  /** `true` si un passage d'auto-fix a été exécuté pour produire ce rapport. */
  autoFixRan: boolean;
  /** `true` si, après auto-fix, tous les checks sont repassés OK. */
  resolved: boolean;
}

/** Un FAIL rend l'état critique ; sinon un WARN rend l'état « à surveiller ». */
export function computeVerdict(checks: Pick<DiagnosticCheck, 'status'>[]): Verdict {
  if (checks.some((c) => c.status === 'FAIL')) return 'CRITICAL';
  if (checks.some((c) => c.status === 'WARN')) return 'ISSUES';
  return 'HEALTHY';
}

/** Résolu = aucun check en échec/alerte après réparation. */
export function isResolved(checks: Pick<DiagnosticCheck, 'status'>[]): boolean {
  return checks.every((c) => c.status === 'OK' || c.status === 'SKIP');
}

/** Âge de handshake au-delà duquel un peer ACTIVE est jugé inactif (24 h). */
export const HANDSHAKE_STALE_S = 24 * 60 * 60;

/**
 * Classe la fraîcheur d'un handshake WireGuard pour un peer ACTIVE.
 * `ageS === null` → aucune lecture live (wg indisponible) : on n'inculpe pas le peer.
 */
export function classifyHandshake(ageS: number | null): {
  status: CheckStatus;
  detail: string;
} {
  if (ageS === null) {
    return { status: 'SKIP', detail: 'Lecture WireGuard live indisponible sur le serveur.' };
  }
  if (ageS < 0) {
    return { status: 'FAIL', detail: 'Aucun handshake WireGuard observé (tunnel jamais monté).' };
  }
  if (ageS > HANDSHAKE_STALE_S) {
    const h = Math.floor(ageS / 3600);
    return { status: 'WARN', detail: `Dernier handshake il y a ${h} h (tunnel probablement inactif).` };
  }
  const m = Math.max(0, Math.floor(ageS / 60));
  return { status: 'OK', detail: `Handshake frais (${m} min).` };
}
