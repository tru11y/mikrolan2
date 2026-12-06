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
