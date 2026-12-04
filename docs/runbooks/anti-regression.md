# Runbook — Filet anti-régression CI

Objectif : rendre `main` impossible à casser sans que la CI vire au rouge. Toute amélioration
qui réintroduit un bug ou fait baisser la couverture doit échouer en CI, pas en production.

## 1. Stratégie

### Test de non-régression obligatoire par bug corrigé
Chaque bug corrigé doit être accompagné d'un test qui échoue AVANT le fix et passe APRÈS.
Pas de fix mergé sans test de non-régression. Ces tests vivent dans :
- Backend : `backend/src/**/*.spec.ts` (unitaires) et `backend/test/**` (e2e testcontainers).
- Mobile : `mobile/src/**/*.test.ts` (runner `node --test`).

### Seuil de couverture (plancher)
La config Jest backend (`backend/package.json` → clé `jest.coverageThreshold.global`) impose un
plancher global. Si la couverture passe sous ce plancher, `npx jest --coverage` sort en échec et la CI
vire au rouge.

Plancher actuel (mesuré le 2026-12-04, couverture réelle entre parenthèses) :

| Métrique    | Seuil | Couverture actuelle |
|-------------|-------|---------------------|
| statements  | 75    | 77.34 %             |
| branches    | 62    | 64.26 %             |
| functions   | 60    | 62.79 %             |
| lines       | 76    | 78.54 %             |

Règle : ce plancher ne redescend JAMAIS. Quand la couverture monte durablement, remonter les
seuils d'autant (nouveau plancher). Ne jamais baisser un seuil pour faire passer un PR qui retire des tests.

### Jobs CI (`.github/workflows/ci.yml`)
- `backend` : type-check (`tsc --noEmit`), audit deps prod (high+), tests unitaires `--coverage`
  (applique le seuil), tests e2e testcontainers.
- `mobile` : type-check, lint eslint, tests unitaires (`npm test`).
- `deploy-scripts` : shellcheck + tests des scripts de déploiement.

## 2. Branch protection GitHub (à activer MANUELLEMENT)

La CI seule n'empêche pas un merge sur rouge : il faut activer la protection de branche côté GitHub.
Ces actions ne sont PAS automatisées (règle projet : aucune action GitHub visible sans confirmation).

Settings → Branches → Branch protection rule sur `main` :
1. **Require status checks to pass before merging** — cocher et sélectionner les checks requis :
   `Backend — Lint / Type-check / Test`, `Mobile — Lint / Type-check`,
   `Deploy scripts — shellcheck + tests`.
2. **Require branches to be up to date before merging** — cocher. Règle le piège « main local périmé » :
   un PR basé sur un `main` dépassé doit être remis à jour (merge/rebase) avant merge, donc re-testé
   contre le vrai `main`.
3. (Recommandé) **Require a pull request before merging** + au moins 1 review.
4. (Recommandé) **Do not allow bypassing the above settings** pour que la règle s'applique aussi aux admins.

## 3. Reproduire la CI en local

```bash
cd backend
npm ci --legacy-peer-deps
npx prisma generate
npx tsc --noEmit
npx jest --no-cache --ci --coverage      # échoue si sous le plancher de couverture
npx jest --config test/jest-e2e.json --runInBand --ci
```

```bash
cd mobile
npm install --legacy-peer-deps
npx tsc --noEmit
npx eslint .
npm test
```
