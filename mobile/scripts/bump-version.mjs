#!/usr/bin/env node
/**
 * bump-version.mjs — bump atomique de la version mobile.
 *
 * Met `mobile/app.json` (expo.version + expo.android.versionCode) ET
 * `mobile/android/app/build.gradle` (versionName + versionCode) EN PHASE,
 * en une seule opération. Les deux fichiers sont écrits seulement si toutes
 * les validations passent (atomique : échec = aucun fichier touché).
 *
 * Usage :
 *   node scripts/bump-version.mjs <versionName> <versionCode>
 *   node scripts/bump-version.mjs 1.2.19 67
 *
 * Règles :
 *   - versionName au format x.y.z (entiers).
 *   - versionCode entier strictement > au versionCode actuel (les codes Play
 *     Store sont uniques À VIE, on ne réutilise jamais un code).
 *   - idempotent sur le contenu : relancer avec la même valeur ne change rien
 *     si elle est déjà en place (mais un code identique à l'actuel est refusé,
 *     car on ne republie pas sous le même code).
 *   - affiche le diff des valeurs avant/après.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const APP_JSON = join(here, '..', 'app.json');
const BUILD_GRADLE = join(here, '..', 'android', 'app', 'build.gradle');

function fail(msg) {
  console.error(`✖ ${msg}`);
  process.exit(1);
}

const [, , versionName, versionCodeArg] = process.argv;
if (!versionName || !versionCodeArg) {
  fail('Usage: node scripts/bump-version.mjs <versionName x.y.z> <versionCode entier>');
}

if (!/^\d+\.\d+\.\d+$/.test(versionName)) {
  fail(`versionName invalide "${versionName}" — attendu x.y.z (entiers).`);
}
if (!/^\d+$/.test(versionCodeArg)) {
  fail(`versionCode invalide "${versionCodeArg}" — attendu un entier.`);
}
const versionCode = Number(versionCodeArg);

const appJsonRaw = readFileSync(APP_JSON, 'utf8');
const appJson = JSON.parse(appJsonRaw);
const curName = appJson.expo?.version;
const curCode = appJson.expo?.android?.versionCode;

const gradleRaw = readFileSync(BUILD_GRADLE, 'utf8');
const gradleCodeMatch = gradleRaw.match(/versionCode\s+(\d+)/);
const gradleNameMatch = gradleRaw.match(/versionName\s+"([^"]+)"/);
if (!gradleCodeMatch || !gradleNameMatch) {
  fail('Impossible de lire versionCode/versionName dans build.gradle.');
}
const gradleCode = Number(gradleCodeMatch[1]);
const gradleName = gradleNameMatch[1];

if (curCode !== gradleCode || curName !== gradleName) {
  fail(
    `Désync avant bump : app.json (${curName}/${curCode}) != build.gradle (${gradleName}/${gradleCode}). ` +
      `Réconcilie-les d'abord.`,
  );
}

if (versionCode <= curCode) {
  fail(
    `versionCode ${versionCode} <= actuel ${curCode}. Les codes sont uniques à vie, ` +
      `utilise un entier strictement supérieur.`,
  );
}

// app.json
appJson.expo.version = versionName;
appJson.expo.android.versionCode = versionCode;
const newAppJson = JSON.stringify(appJson, null, 2) + '\n';

// build.gradle
const newGradle = gradleRaw
  .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\s+"[^"]+"/, `versionName "${versionName}"`);

writeFileSync(APP_JSON, newAppJson);
writeFileSync(BUILD_GRADLE, newGradle);

console.log('Bump appliqué (app.json + build.gradle en phase) :');
console.log(`  versionName : ${curName} -> ${versionName}`);
console.log(`  versionCode : ${curCode} -> ${versionCode}`);
