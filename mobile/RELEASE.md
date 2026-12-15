# Release mobile MikroLan

## Source de vérité de la version

Deux fichiers portent la version et doivent **toujours** rester en phase :

- `mobile/app.json` → `expo.version` (versionName) + `expo.android.versionCode`
- `mobile/android/app/build.gradle` → `versionName` + `versionCode`

Depuis que `android/` est versionné, c'est `build.gradle` qui alimente le build.
`app.json` n'est lu que par `expo prebuild` (qu'on n'exécute pas). Les deux doivent
donc être tenus d'accord à la main — via le script ci-dessous, jamais en éditant un
seul fichier.

Les **versionCodes sont uniques à vie** côté Play Store : on ne réutilise jamais un
code déjà publié, on ne fait qu'incrémenter.

## Bump de version

```bash
cd mobile
npm run version:bump -- <versionName x.y.z> <versionCode entier>
# ex : npm run version:bump -- 1.2.19 67
```

Le script met `app.json` et `build.gradle` en phase de façon atomique, refuse un
`versionCode <= actuel`, valide le format `x.y.z`, et affiche le diff.

Garde anti-dérive (vérifie que les deux fichiers sont alignés, utilisable en CI) :

```bash
cd mobile
npm run version:check
```

## Build release local

La recette complète (JDK17, keystore de prod, pièges `MAX_PATH` en worktree,
test ADB) est documentée dans la mémoire projet — voir les notes
`mikrolan-release-keystore` et `mikrolan-local-build-pitfalls`. Points clés :
builder depuis le checkout principal (pas un worktree), keystore et
`keystore.properties` sous `android/app/` (gitignored, non commités).

## Publication

1. `npm run version:bump -- <x.y.z> <code>` puis commit sur une branche dédiée + PR.
2. Build APK release (recette ci-dessus).
3. Publier l'APK sur le portail / `D:\dev\mikrolan-releases\`.
4. `git tag` / release une fois publié, pour que le repo ne dérive plus de la prod.

## iOS (iPhone)

Aucun dossier `ios/` n'est versionné ni généré en local : le workflow GitHub Actions
`.github/workflows/ios-unsigned.yml` génère le projet iOS sur un runner macOS à partir de
`app.json` (`expo.ios`, plugins) et le compile. **Ne jamais lancer `expo prebuild` en local**
(il régénérerait aussi `android/`, voir `mobile/CLAUDE.md`). EAS Build / Submit ne sont pas utilisés.

```bash
git push origin HEAD:refs/heads/ios-build/<nom>   # lance le build ; IPA non signée en artefact
```

L'IPA produite n'est **pas signée** : la signature et l'envoi à TestFlight exigent un compte Apple
Developer Program (clé API App Store Connect dans les secrets GitHub), étape non encore câblée.

- Version : `expo.version` et `expo.ios.buildNumber` de `app.json` ; le `buildNumber` doit
  augmenter à chaque envoi à Apple. Le `versionCode` Android n'a aucun sens sur iOS.
- `expo.extra.eas.projectId` reste dans `app.json` : c'est l'identifiant du projet Expo exigé par
  Expo Push Service (notifications Android et iOS), pas une dépendance à EAS Build.
- Les mises à jour passent par l'App Store : `VersionGate` et l'écran de téléchargement APK sont
  désactivés sur iOS (`src/lib/platformPolicy.ts`).
- Aucun achat dans l'app sur iOS (règle App Store 3.1.1) : pas de prix, de bouton ni de lien
  SasPay. Ne pas en réintroduire sans passer par l'achat intégré Apple.
- Connexion Google sur iOS : renseigner `expo.extra.googleIosClientId` (client OAuth de type iOS)
  et déclarer son schéma inversé dans `expo.ios.infoPlist.CFBundleURLTypes` ; le serveur doit
  accepter ce client comme audience. Tant que la clé est absente, le bouton Google est masqué.
