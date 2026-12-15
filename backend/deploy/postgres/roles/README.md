# Séparation des rôles PostgreSQL (runtime vs migration)

Historiquement, un seul rôle `mikrolan` (superuser + propriétaire de la base) servait
l'application, les migrations Prisma **et** pgBackRest. Une compromission de l'API donnait
donc un accès SQL superuser.

On sépare désormais :

| Rôle          | Superuser | Usage                                   | Where                                  |
|---------------|-----------|-----------------------------------------|----------------------------------------|
| `mikrolan`    | oui       | migrations (DDL), pgBackRest, propriétaire | `MIGRATE_DATABASE_URL` (scripts deploy) |
| `mikrolan_app`| **non**   | runtime de l'API (DML seul)             | `DATABASE_URL` (service `.env`)         |

`mikrolan` n'est **pas** dégradé (pgBackRest en a besoin) : on ajoute seulement un rôle
applicatif restreint et on fait pointer le runtime dessus.

## Comment les migrations continuent de tourner

`prisma migrate deploy` fait de la DDL : il doit tourner sous le rôle propriétaire. Les
scripts de déploiement utilisent `MIGRATE_DATABASE_URL` s'il est présent dans le `.env`,
sinon ils retombent sur `DATABASE_URL` (rétro-compatible) :

- `backend/deploy/release/deploy-release.sh` (mode artefact, actif en prod)
- `.github/workflows/ci.yml` job `deploy` (mode legacy)

Le runtime (`DATABASE_URL`) reste sur `mikrolan_app`. Les privilèges par défaut
(`ALTER DEFAULT PRIVILEGES FOR ROLE mikrolan`) garantissent que les tables créées par les
migrations futures sont immédiatement accessibles en DML à `mikrolan_app`.

## Installation (manuelle, une fois, sur le VPS)

```bash
# 1. Créer le rôle + poser les grants (en tant que propriétaire mikrolan).
#    Choisir un mot de passe fort, hors VPS, et le garder au coffre.
psql "postgresql://mikrolan:<DB_PASSWORD>@127.0.0.1:5544/mikrolan" \
  -v app_password="'<MDP_MIKROLAN_APP>'" \
  -f backend/deploy/postgres/roles/create-app-role.sql

# 2. Mettre à jour /opt/mikrolan2/backend/.env :
#    - DATABASE_URL        -> rôle mikrolan_app (runtime)
#    - MIGRATE_DATABASE_URL-> rôle mikrolan     (migrations)
#    DATABASE_URL=postgresql://mikrolan_app:<MDP_MIKROLAN_APP>@127.0.0.1:5544/mikrolan?schema=public
#    MIGRATE_DATABASE_URL=postgresql://mikrolan:<DB_PASSWORD>@127.0.0.1:5544/mikrolan?schema=public

# 3. Redémarrer l'API et vérifier la santé.
sudo systemctl restart mikrolan-api
curl -fsS http://127.0.0.1:3002/api/health

# 4. Vérifier que le runtime n'est PAS superuser.
psql "postgresql://mikrolan_app:<MDP_MIKROLAN_APP>@127.0.0.1:5544/mikrolan" \
  -c "SELECT current_user, usesuper FROM pg_user WHERE usename = current_user;"
# -> mikrolan_app | f
```

Le script SQL est idempotent : le rejouer après un changement de schéma n'est pas nécessaire
(les privilèges par défaut couvrent les nouvelles tables), mais reste sans effet de bord.

## Restauration / rollback

Pour revenir à l'ancien fonctionnement : remettre `DATABASE_URL` sur `mikrolan`, retirer
`MIGRATE_DATABASE_URL` du `.env`, redémarrer `mikrolan-api`. Le rôle `mikrolan_app` peut
rester (inerte) ou être supprimé : `DROP ROLE mikrolan_app;` après `REASSIGN`/`DROP OWNED`
si besoin (il ne possède aucun objet).
