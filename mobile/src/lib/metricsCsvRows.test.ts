import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMetricsCsvRows, csvCell, rowsToCsv, type ReportData } from './metricsCsvRows.ts';
import type { AnalyticsOverview } from './api.ts';

// Exécuté par le runtime TypeScript natif de Node (>=22, sans flag sur
// Node 24) — aucune dépendance de test à installer côté mobile
// (audit/56 §7, audit/57 étape 5) :
//   node --test src/lib/metricsCsvRows.test.ts

const SUMMARY_ROWS = [
  ['Rapport de ventes WiFi', 'Hier'],
  [],
  ['Chiffre d’affaires (FCFA)', 12000],
  ['Tickets vendus', 22],
  ['Panier moyen (FCFA)', 545],
  ['Tendance vs période précédente (%)', 12],
  [],
  ['Forfait', 'Tickets', 'Revenu (FCFA)'],
];

function report(overrides: Partial<AnalyticsOverview> = {}): ReportData {
  return {
    overview: {
      revenueXof: 12000,
      salesCount: 22,
      averageSaleXof: 545,
      revenueGrowthPercent: 12,
      dataQuality: 'EXACT',
      exactRevenueXof: 12000,
      estimatedRevenueXof: 0,
      unknownSalesCount: 0,
      invalidSourceCount: 0,
      ...overrides,
    } as AnalyticsOverview,
    plans: [
      { planId: 'p1', name: '1h', salesCount: 20, revenueXof: 10000 },
      { planId: 'p2', name: '3h', salesCount: 2, revenueXof: 2000 },
    ] as ReportData['plans'],
  };
}

test('résumé et forfaits reprennent les chiffres de la période affichée (regression export-dates)', () => {
  const rows = buildMetricsCsvRows(report(), 'Hier');
  assert.deepEqual(rows.slice(0, SUMMARY_ROWS.length), SUMMARY_ROWS);
  assert.deepEqual(rows[8], ['1h', 20, 10000]);
  assert.deepEqual(rows[9], ['3h', 2, 2000]);
});

test('section qualité ajoutée après le tableau par forfait', () => {
  const rows = buildMetricsCsvRows(report({ dataQuality: 'MIXED', exactRevenueXof: 7000, estimatedRevenueXof: 5000 }), 'Hier');
  const header = rows.findIndex((r) => r[0] === 'Qualité des données');
  assert.ok(header > 9);
  assert.deepEqual(rows[header + 1], ['Qualité', 'MIXED']);
  assert.deepEqual(rows[header + 2], ['Revenu exact (FCFA)', 7000]);
  assert.deepEqual(rows[header + 3], ['Revenu estimé (FCFA)', 5000]);
});

test('sans tendance significative, la cellule reste vide', () => {
  const csv = rowsToCsv(buildMetricsCsvRows(report({ revenueGrowthPercent: null }), 'Hier'));
  assert.ok(!csv.includes('null') && !csv.includes('undefined') && !csv.includes('NaN'));
});

test('échappement CSV inchangé : guillemets, points-virgules, retours ligne', () => {
  assert.equal(csvCell('simple'), 'simple');
  assert.equal(csvCell('a;b'), '"a;b"');
  assert.equal(csvCell('a"b'), '"a""b"');
  assert.equal(csvCell('a\nb'), '"a\nb"');
  assert.equal(csvCell(1234), '1234');
});

test('neutralise l’injection de formule sur une cellule texte (regression audit-p3 csv-inject)', () => {
  // =, +, -, @ en tête → préfixe apostrophe pour qu'Excel/Sheets ne l'évalue pas.
  assert.equal(csvCell('=HYPERLINK("http://x","v")'), '"\'=HYPERLINK(""http://x"",""v"")"');
  assert.equal(csvCell('+1+2'), "'+1+2");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('-cmd'), "'-cmd");
});

test('les NOMBRES négatifs ne sont jamais préfixés (pas de corruption de donnée) (regression audit-p3 csv-inject)', () => {
  assert.equal(csvCell(-5), '-5');
  assert.equal(csvCell(-5.5), '-5.5');
});

test('une cellule texte avec retour chariot est mise entre guillemets (regression audit-p3 csv-inject)', () => {
  assert.equal(csvCell('a\rb'), '"a\rb"');
});

test('montants entiers préservés (jamais convertis en flottant/chaîne inutilement)', () => {
  const rows = buildMetricsCsvRows(report(), 'Ce Mois');
  assert.equal(typeof rows[2][1], 'number');
  assert.equal(Number.isInteger(rows[2][1] as number), true);
});

test('session stats incluses dans le CSV quand fournies', () => {
  const sessionStats = {
    totalSessions: 50,
    activeSessions: 5,
    terminatedSessions: 45,
    averageDurationMinutes: 42,
    totalBytesIn: '1073741824',
    totalBytesOut: '536870912',
    totalBytes: '1610612736',
    byRouter: [
      { routerId: 'r1', routerName: 'R1', sessionCount: 30, activeSessions: 3, averageDurationMinutes: 40, bytesIn: '536870912', bytesOut: '268435456' },
      { routerId: 'r2', routerName: 'R2', sessionCount: 20, activeSessions: 2, averageDurationMinutes: 45, bytesIn: '536870912', bytesOut: '268435456' },
    ],
    byPlan: [],
  };
  const rows = buildMetricsCsvRows(report(), 'Ce Mois', sessionStats);
  const sessHeader = rows.findIndex((r) => r[0] === 'Sessions & réseau');
  assert.ok(sessHeader > 0, 'session section header present');
  assert.deepEqual(rows[sessHeader + 1], ['Sessions totales', 50]);
  assert.deepEqual(rows[sessHeader + 2], ['Sessions actives', 5]);
  assert.deepEqual(rows[sessHeader + 3], ['Sessions terminées', 45]);
  assert.deepEqual(rows[sessHeader + 4], ['Durée moyenne (min)', 42]);
  const routerHeader = rows.findIndex((r) => r[0] === 'Routeur' && r[1] === 'Sessions');
  assert.ok(routerHeader > sessHeader, 'router breakdown present');
  assert.equal(rows[routerHeader + 1][0], 'R1');
  assert.equal(rows[routerHeader + 2][0], 'R2');
});

test('session stats omises quand non fournies — aucune section ajoutée', () => {
  const rows = buildMetricsCsvRows(report(), 'Ce Mois');
  const sessHeader = rows.findIndex((r) => r[0] === 'Sessions & réseau');
  assert.equal(sessHeader, -1);
});

test('les ventes sans forfait chiffré apparaissent pour que le tableau totalise les tickets vendus', () => {
  const rows = buildMetricsCsvRows(report({ salesCount: 25 }), 'Hier');
  assert.deepEqual(rows[10], ['Non ventilé (prix inconnu)', 3, 0]);
});
