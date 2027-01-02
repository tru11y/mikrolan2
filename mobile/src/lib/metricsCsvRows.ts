import type { AnalyticsOverview, AnalyticsPlanPerformance, SessionStats } from './api';

/** Chiffres de la période affichée à l'écran : vue d'ensemble + tous les forfaits. */
export type ReportData = {
  overview: AnalyticsOverview;
  plans: AnalyticsPlanPerformance[];
};

// Logique pure de construction des lignes CSV — aucune dépendance
// Expo/React Native (uniquement un import de type, effacé à la compilation).
// Extraite de metricsCsv.ts pour rester testable directement par Node/ts-jest
// sans charger expo-file-system/expo-sharing (audit/56 §7, audit/57 étape 5).

export function csvCell(v: string | number): string {
  // Les nombres ne portent ni formule ni séparateur : rendus tels quels.
  if (typeof v === 'number') return String(v);
  let s = v;
  // Neutralisation d'injection de formule : une cellule texte commençant par
  // =, +, -, @ (ou une tabulation / un retour chariot) est préfixée d'une
  // apostrophe, sinon Excel/Sheets l'évalue (=HYPERLINK(...), etc.).
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Construit les lignes du rapport CSV : résumé, tableau par forfait, puis les
 * sections additionnelles (qualité, sessions) ajoutées après ce bloc pour ne
 * jamais décaler ce qui précède (audit/56 §7).
 */
/**
 * Les ventes sans prix connu ou sans forfait ne figurent dans aucun forfait :
 * une ligne dédiée fait retomber le tableau sur le nombre de tickets vendus.
 */
export function planLines({ overview, plans }: ReportData): { name: string; salesCount: number; revenueXof: number }[] {
  const missing = overview.salesCount - plans.reduce((sum, p) => sum + p.salesCount, 0);
  return missing > 0 ? [...plans, { name: 'Non ventilé (prix inconnu)', salesCount: missing, revenueXof: 0 }] : plans;
}

function fmtBytesForCsv(bytesStr: string): string {
  const bytes = Number(bytesStr);
  if (!bytes || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val < 10 ? val.toFixed(1) : Math.round(val)} ${units[i]}`;
}

export function buildMetricsCsvRows(
  data: ReportData,
  periodLabel: string,
  sessionStats?: SessionStats,
): (string | number)[][] {
  const { overview } = data;
  const rows: (string | number)[][] = [
    ['Rapport de ventes WiFi', periodLabel],
    [],
    ['Chiffre d’affaires (FCFA)', overview.revenueXof],
    ['Tickets vendus', overview.salesCount],
    ['Panier moyen (FCFA)', overview.averageSaleXof],
    ['Tendance vs période précédente (%)', overview.revenueGrowthPercent ?? ''],
    [],
    ['Forfait', 'Tickets', 'Revenu (FCFA)'],
    ...planLines(data).map((p) => [p.name, p.salesCount, p.revenueXof]),
  ];

  rows.push(
    [],
    ['Qualité des données'],
    ['Qualité', overview.dataQuality],
    ['Revenu exact (FCFA)', overview.exactRevenueXof],
    ['Revenu estimé (FCFA)', overview.estimatedRevenueXof],
    ['Ventes de provenance inconnue', overview.unknownSalesCount],
    ['Données invalides', overview.invalidSourceCount],
  );

  if (sessionStats) {
    rows.push(
      [],
      ['Sessions & réseau'],
      ['Sessions totales', sessionStats.totalSessions],
      ['Sessions actives', sessionStats.activeSessions],
      ['Sessions terminées', sessionStats.terminatedSessions],
      ['Durée moyenne (min)', sessionStats.averageDurationMinutes ?? ''],
      ['Téléchargé', fmtBytesForCsv(sessionStats.totalBytesIn)],
      ['Envoyé', fmtBytesForCsv(sessionStats.totalBytesOut)],
      ['Total données', fmtBytesForCsv(sessionStats.totalBytes)],
    );
    if (sessionStats.byRouter.length > 0) {
      rows.push([], ['Routeur', 'Sessions', 'Données']);
      for (const r of sessionStats.byRouter) {
        rows.push([r.routerName, r.sessionCount, fmtBytesForCsv((BigInt(r.bytesIn) + BigInt(r.bytesOut)).toString())]);
      }
    }
  }

  return rows;
}

export function rowsToCsv(rows: (string | number)[][]): string {
  return rows.map((r) => r.map(csvCell).join(';')).join('\n');
}
