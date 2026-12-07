# Sûreté du déploiement : contrôle de santé et retour arrière

Objectif : **aucun déploiement ne peut dégrader la production en silence**. Après chaque redémarrage de `mikrolan-api`, le pipeline vérifie l'endpoint de santé ; si l'API ne répond pas, il revient automatiquement à la version précédente et **fait échouer le job** (badge rouge, pas de succès trompeur).

Deux chemins de déploiement coexistent dans `.github/workflows/ci.yml`, choisis par la variable de dépôt `DEPLOY_MODE`. Les deux appliquent désormais contrôle de santé + retour arrière automatique.

## Endpoint de santé

`GET http://127.0.0.1:3002/api/health` (contrôleur `backend/src/modules/health/health.controller.ts`, `@Public`, préfixe global `api`). Il vérifie la base (Prisma) et Redis : un 200 signifie que l'API est réellement opérationnelle, pas seulement que le process a démarré.

Paramètres communs : attente **90 s**, sondage `curl -fsS -m 3` toutes les 2 s.

## Chemin 1 — déploiement historique sur le VPS (`DEPLOY_MODE` ≠ `artifact`, mode par défaut)

Job `deploy`. `git reset --hard origin/main` + `npm ci` + build + `migrate deploy` + `systemctl restart`, **sur le VPS**.

Déroulé avec garde-fou :
1. enregistre le commit en service (`previous_sha`) **avant** la bascule ;
2. `git reset --hard origin/main`, build, redémarrage ;
3. contrôle de santé (90 s) ;
4. si échec (build, redémarrage ou santé) → `git reset --hard <previous_sha>`, rebuild, redémarrage, nouveau contrôle, puis `exit 1` ;
5. si la version précédente ne répond pas non plus → `exit 1` et intervention manuelle (`deploy-interrupted.md`).

Limites de ce chemin (raisons de préférer l'artefact, voir plus bas) :
- le retour arrière **recompile sur le VPS** (`npm ci` + build), donc consomme à nouveau la RAM qui a déjà saturé le serveur le 15/11/2026 (`vps-capacity.md`) : le rollback peut lui-même échouer sous pression mémoire ;
- une migration appliquée à l'étape 2 n'est **pas** annulée par le retour arrière du code (voir « Migrations » ci-dessous).

## Chemin 2 — déploiement par artefact (`DEPLOY_MODE` = `artifact`, recommandé)

Jobs `build-artifact` (compilation + dépendances de prod en CI) puis `deploy-artifact` (scp de l'archive + `deploy-release.sh` sur le VPS). Le contrôle de santé et le retour arrière sont intégrés à `backend/deploy/release/deploy-release.sh` (étape 8) via `wait_health` (`lib.sh`) : même endpoint, même délai de 90 s.

Le retour arrière y est une **bascule de lien symbolique** (`current` → version précédente) + redémarrage : pas de recompilation, quasi instantané, sans pression mémoire. La version précédente reste présente sous `/opt/mikrolan2-releases/<sha>/`. Détails complets : `deploy-artifact.md`.

## Pourquoi passer `DEPLOY_MODE=artifact` est recommandé

| | Historique (VPS) | Artefact (recommandé) |
|---|---|---|
| Compilation | sur le VPS (913 Mo RAM) | en CI |
| Retour arrière | recompile sur le VPS, peut échouer sous charge | bascule de lien, instantané |
| Arborescence en service | écrasée par `git reset --hard` | jamais touchée (préparée à côté) |
| Pré-vérifications ressources | aucune | mémoire / swap / disque avant toute modif |
| Intégrité du livrable | aucune | somme SHA-256 + manifeste + modules natifs |

Le mode historique garde un filet (santé + rollback) mais reste fragile car il recompile sur un VPS déjà limité. Le mode artefact supprime la cause racine : rien à compiler côté serveur.

## Procédure de bascule vers le mode artefact

`DEPLOY_MODE` est une **variable de dépôt** (action prod de l'utilisateur) : ce dépôt ne la modifie pas automatiquement.

1. Pré-requis **une fois** : exécuter `backend/deploy/release/bootstrap-vps.sh` sur le VPS (layout `/opt/mikrolan2-releases/`, lien `current`, installation de `deploy-release.sh`/`rollback.sh`/`lib.sh` sous `/usr/local/lib/mikrolan-deploy/`). Secret `VPS_KNOWN_HOSTS` renseigné. Voir `deploy-artifact.md`.
2. Dans GitHub : `Settings` → `Secrets and variables` → `Actions` → onglet `Variables` → définir `DEPLOY_MODE` = `artifact`.
3. Le prochain push sur `main` passe par `build-artifact` + `deploy-artifact` (les `if:` des jobs aiguillent sur la variable). Le job `deploy` historique est alors ignoré.

Retour au mode historique : supprimer la variable ou lui donner une autre valeur que `artifact`.

## Retour arrière manuel

- **Mode artefact :** workflow `Rollback production` (`.github/workflows/deploy-rollback.yml`, `workflow_dispatch`) — vide = version précédente, ou un sha déjà déployé. Appelle `rollback.sh` (bascule de lien + redémarrage + santé). Ne touche ni base ni données.
- **Mode historique :** se connecter au VPS, `cd /opt/mikrolan2 && sudo git reset --hard <sha> && cd backend && sudo npm ci --legacy-peer-deps && sudo npm run build && sudo systemctl restart mikrolan-api`, puis vérifier `curl -fsS http://127.0.0.1:3002/api/health`.

## Migrations et retour arrière (vrai pour les deux chemins)

Un retour arrière **ne défait pas** une migration de base déjà appliquée. Les migrations doivent rester compatibles avec la version précédente du code : colonnes ajoutées nullables, pas de suppression de colonne/table avant un déploiement intermédiaire qui cesse de l'utiliser. En mode artefact, toute nouvelle migration est précédée d'une sauvegarde obligatoire (`pg_backup.sh`) ; sans sauvegarde réussie, rien n'est migré ni activé.
