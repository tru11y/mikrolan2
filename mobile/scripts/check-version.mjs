#!/usr/bin/env node
/**
 * check-version.mjs — garde anti-dérive (utilisable en CI).
 *
 * Échoue si app.json et build.gradle ne sont pas en phase
 * (versionName + versionCode identiques). Code de sortie 1 sinon.
 *
 * Usage : node scripts/check-version.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const appJson = JSON.parse(readFileSync(join(here, '..', 'app.json'), 'utf8'));
const gradle = readFileSync(join(here, '..', 'android', 'app', 'build.gradle'), 'utf8');

const appName = appJson.expo?.version;
const appCode = appJson.expo?.android?.versionCode;
const gradleCode = Number(gradle.match(/versionCode\s+(\d+)/)?.[1]);
const gradleName = gradle.match(/versionName\s+"([^"]+)"/)?.[1];

if (appName !== gradleName || appCode !== gradleCode) {
  console.error(
    `✖ Versions désynchronisées : app.json (${appName}/${appCode}) != ` +
      `build.gradle (${gradleName}/${gradleCode}).`,
  );
  process.exit(1);
}

console.log(`✔ Versions en phase : ${appName} / versionCode ${appCode}.`);
