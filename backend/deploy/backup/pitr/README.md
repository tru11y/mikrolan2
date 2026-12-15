# PITR PostgreSQL via pgBackRest — runbook

> **PITR ACTIF EN PRODUCTION depuis le 2026-11-25.** Ce dossier est la **source de vérité**
> de la config PITR qui tourne : `docker-compose.prod.yml` porte l'archivage WAL
> (`wal_level`, `archive_mode`, `archive_command`, `archive_timeout`), `pgbackrest.conf` la
> config pgBackRest, `systemd/` les timers full/diff + l'alerting. Toute modification ici
> doit rester alignée avec le conteneur `mikrolan2-pg` en prod (un changement de
> `wal_level`/`archive_mode` **exige un redémarrage du conteneur** en fenêtre de maintenance).
> Les secrets de `pgbackrest.conf` restent des placeholders `<...>` : ne jamais committer de
> vraie clé (les vraies valeurs vivent hors repo sur le VPS).

## Pourquoi

La sauvegarde actuelle (`../README.md`) est un `pg_dump` quotidien → **RPO ≈ 24 h** : sur
sinistre, jusqu'à une journée de transactions de paiement perdue. Le PITR archive le flux
WAL en continu vers S3 et permet de restaurer **à l'instant T** (juste avant l'incident).

Le PITR **complète** le dump nightly, il ne le remplace pas : le dump reste un export
logique simple à inspecter / restaurer partiellement.

### Cibles

| Métrique | Avant (pg_dump) | Après (PITR pgBackRest) |
|----------|-----------------|--------------------------|
| RPO (perte max) | ~24 h | **quelques minutes** (dernier WAL archivé ; `archive_timeout` borne le pire cas) |
| RTO (temps de restauration) | durée d'un `psql` complet | base de base + rejeu WAL depuis la dernière full/diff — borné par la rétention diff quotidienne |

## Architecture

- Postgres tourne dans le conteneur Docker `mikrolan2-pg` (base `mikrolan`, port 5544).
- pgBackRest s'exécute **dans le conteneur**, **toujours** en `postgres`
  (`docker exec -u postgres mikrolan2-pg pgbackrest ...`) pour accéder au répertoire de
  données et au flux WAL. **PIÈGE lock-dir : ne jamais lancer pgbackrest en root dans le
  conteneur.** Une seule invocation root crée `/tmp/pgbackrest` appartenant à root ;
  l'`archive-push` suivant (exécuté par Postgres, donc en `postgres`) ne peut plus écrire
  son verrou et l'archivage WAL se bloque. Toutes les commandes manuelles passent par
  `-u postgres` ; en cas de blocage, supprimer `/tmp/pgbackrest` root dans le conteneur.
- Connexion Postgres : rôle `pg1-user=mikrolan` sur `pg1-database=mikrolan` — c'est le seul
  superuser de l'instance (`POSTGRES_USER`), il n'existe pas de rôle `postgres`.
- Dépôt distant : `s3://mikrolan-backups/pgbackrest` en région **us-east-1** (préfixe dédié,
  isolé des dumps `mikrolan-*.sql.gz` à la racine du bucket). Chiffré client (aes-256-cbc)
  avant envoi.
- Planification : **full hebdo** (dimanche) + **diff quotidienne** + **WAL continu**.

### Prérequis conteneur

Le binaire `pgbackrest` doit être présent **dans** l'image `mikrolan2-pg` et les chemins
suivants doivent être montés/persistés (volume), partagés entre Postgres et pgBackRest :

- `/etc/pgbackrest/pgbackrest.conf` (le template de ce dossier, secrets renseignés) ;
- `/var/log/pgbackrest` et `/var/spool/pgbackrest` (spool de l'archivage asynchrone) ;
- le répertoire de données `pg1-path` (`/var/lib/postgresql/data`, déjà le volume de données).

Installer pgBackRest dans l'image (Debian/alpine selon la base de l'image), par ex. via le
Dockerfile ou un layer : `apt-get install -y pgbackrest`. Vérifier la version :
`docker exec -u postgres mikrolan2-pg pgbackrest version`.

## Secrets

Deux options, aucune ne committe de clé :

1. **Fichier** : renseigner `repo1-s3-key`, `repo1-s3-key-secret`, `repo1-cipher-pass`
   dans `/etc/pgbackrest/pgbackrest.conf` (0640, `postgres:postgres`).
2. **Variables d'environnement** (préférable, évite le secret au repos dans le conteneur) :
   `PGBACKREST_REPO1_S3_KEY`, `PGBACKREST_REPO1_S3_KEY_SECRET`, `PGBACKREST_REPO1_CIPHER_PASS`
   injectées dans l'environnement du conteneur (secrets Docker / compose `env_file` hors repo).

L'utilisateur IAM a besoin sur `mikrolan-backups` de `s3:PutObject`, `s3:GetObject`,
`s3:ListBucket` et `s3:DeleteObject` (pgBackRest gère sa propre rétention, contrairement au
dump nightly). La passphrase `repo1-cipher-pass` est **irremplaçable** : sans elle le dépôt
est illisible. La stocker dans le gestionnaire de secrets hors ligne de l'équipe.

## Activation (fenêtre de maintenance, humain, root)

### 1. Déposer la config

```bash
# depuis une copie à jour du dépôt, sur le VPS
sudo install -D -o root -g root -m 0640 \
  backend/deploy/backup/pitr/pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
# renseigner les placeholders <...> (clés S3 + passphrase), puis :
sudo chown postgres:postgres /etc/pgbackrest/pgbackrest.conf
# monter /etc/pgbackrest, /var/log/pgbackrest, /var/spool/pgbackrest dans le conteneur
# (volumes compose) et s'assurer que pgbackrest est installé dans l'image.
```

### 2. Configurer Postgres (nécessite redémarrage du conteneur)

Dans `postgresql.conf` (ou `ALTER SYSTEM`, puis restart car `wal_level`/`archive_mode`
sont `postmaster`) :

```
wal_level = replica
archive_mode = on
archive_command = 'pgbackrest --stanza=mikrolan archive-push %p'
archive_timeout = 60
max_wal_senders = 3
```

```bash
# appliquer puis redémarrer l'instance (FENÊTRE DE MAINTENANCE — coupure brève)
sudo docker restart mikrolan2-pg
docker exec -u postgres mikrolan2-pg psql -p 5544 -c 'SHOW wal_level; SHOW archive_mode;'
# → replica / on
```

### 3. Créer la stanza et la première base de base

```bash
sudo docker exec -u postgres mikrolan2-pg pgbackrest --stanza=mikrolan stanza-create
sudo docker exec -u postgres mikrolan2-pg pgbackrest --stanza=mikrolan check   # valide archivage WAL
sudo docker exec -u postgres mikrolan2-pg pgbackrest --stanza=mikrolan --type=full backup
sudo docker exec -u postgres mikrolan2-pg pgbackrest --stanza=mikrolan info    # doit lister 1 full
```

### 4. Installer les timers systemd

```bash
cd backend/deploy/backup/pitr/systemd
sudo install -D -m 644 pgbackrest-backup-full.service /etc/systemd/system/pgbackrest-backup-full.service
sudo install -D -m 644 pgbackrest-backup-full.timer   /etc/systemd/system/pgbackrest-backup-full.timer
sudo install -D -m 644 pgbackrest-backup-diff.service /etc/systemd/system/pgbackrest-backup-diff.service
sudo install -D -m 644 pgbackrest-backup-diff.timer   /etc/systemd/system/pgbackrest-backup-diff.timer
# Unité d'alerting déclenchée par OnFailure= des deux services ci-dessus (template @).
sudo install -D -m 644 'pgbackrest-backup-alert@.service' '/etc/systemd/system/pgbackrest-backup-alert@.service'
sudo systemctl daemon-reload
sudo systemctl enable --now pgbackrest-backup-full.timer pgbackrest-backup-diff.timer
systemctl list-timers 'pgbackrest-*'
```

### Alerting sur échec

Les deux services `pgbackrest-backup-{full,diff}.service` déclarent
`OnFailure=pgbackrest-backup-alert@%n.service`. Le template fourni
(`pgbackrest-backup-alert@.service`) est **minimal** : il journalise l'échec en
`daemon.err` via `logger` (visible dans `journalctl`, remonté par toute supervision
du syslog). Il ne configure **aucun** email/SMTP/webhook — pas de secret dans le repo.

Pour une vraie astreinte, remplacer l'`ExecStart=` du template par l'appel adapté à
l'infra (mail via `sendmail`/Brevo, webhook Slack via `curl`, etc.), en gardant les
secrets hors repo (`EnvironmentFile=` pointant un fichier gitignoré sur l'hôte).
Vérifier le déclenchement : `systemctl start pgbackrest-backup-full.service` sur une
stanza volontairement cassée, puis `journalctl -u 'pgbackrest-backup-alert@*'`.

## Restauration PITR à l'instant T (incident, humain, root)

> Destructif : écrase le répertoire de données. Sauvegarder l'état courant avant, et viser
> un instant **juste avant** l'incident (ex. avant un `DELETE` accidentel ou une corruption).

```bash
# 1. Arrêter l'API et Postgres
sudo systemctl stop mikrolan-api
sudo docker stop mikrolan2-pg

# 2. Restaurer jusqu'à l'instant cible (le conteneur doit tourner avec Postgres arrêté,
#    ou utiliser un conteneur outil montant le volume de données). Exemple via docker run
#    outil partageant le volume de données et la config :
sudo docker run --rm \
  -v mikrolan2_pgdata:/var/lib/postgresql/data \
  -v /etc/pgbackrest:/etc/pgbackrest:ro \
  -v /var/log/pgbackrest:/var/log/pgbackrest \
  --user postgres <image_mikrolan2-pg> \
  pgbackrest --stanza=mikrolan --type=time \
    --target='2026-11-20 14:35:00+00' --target-action=promote --delta restore

# 3. Redémarrer Postgres : il rejoue les WAL jusqu'à la cible puis promeut l'instance.
sudo docker start mikrolan2-pg
docker exec -u postgres mikrolan2-pg psql -p 5544 -d mikrolan -c 'SELECT now();'

# 4. Contrôler les données, puis relancer l'API
sudo systemctl start mikrolan-api
```

Variantes de cible : `--type=time` (horodatage), `--type=xid` (transaction), `--type=name`
(restore point créé via `pg_create_restore_point`), `--type=immediate` (fin de la base de
base, sans rejeu WAL). Toujours `--delta` pour ne réécrire que les blocs différents.

## Vérification périodique — drill de restauration (`restore-drill.sh`)

Une sauvegarde non testée n'est pas une sauvegarde (cf. `../README.md`). Un backup pgBackRest
qui s'archive sans qu'on ait jamais rejoué une restauration de bout en bout est un pari :
`restore-drill.sh` lève ce pari. Il restaure la dernière sauvegarde (base de base + rejeu WAL)
à un point-in-time dans un conteneur Postgres **jetable**, démarre l'instance et vérifie
l'intégrité. Il est **reproductible** (idempotent, noms/chemins uniques, nettoyage en sortie)
et **sûr** : garde-fou refusant le conteneur/pg1-path de prod, dépôt pgBackRest lu en lecture
seule, et `archive_mode=off` forcé sur l'instance restaurée pour qu'aucun WAL parasite ne soit
poussé dans le dépôt partagé.

### Prérequis

- Tourner **sur le VPS** (ou toute machine ayant accès au dépôt S3), où `/etc/pgbackrest/pgbackrest.conf`
  est renseigné (clés S3 + passphrase), ou passer ces secrets par
  `PGBACKREST_REPO1_S3_KEY` / `_S3_KEY_SECRET` / `_CIPHER_PASS` (jamais committés).
- Docker, et une image contenant `pgbackrest` + Postgres : par défaut le script lit l'image du
  conteneur de prod `mikrolan2-pg` (lecture seule) ; sinon forcer `DRILL_IMAGE=...`.
- Le dump contient des données personnelles : lancer sur une machine de confiance.

### Commande

```bash
cd backend/deploy/backup/pitr
# a) restaurer jusqu'au dernier WAL archivé (test de restaurabilité « au plus récent ») :
sudo ./restore-drill.sh
# b) restaurer à un instant T précis (ex. avant un incident) :
sudo ./restore-drill.sh '2026-11-20 14:35:00+00'
# Journaliser le résultat (pour alerting/historique) :
sudo DRILL_LOG=/var/log/mikrolan-restore.log ./restore-drill.sh
```

### Interprétation du résultat

- **Succès** → sortie `0`, dernière ligne `RESTORE-DRILL OK ...` : la restauration a abouti,
  le recovery est sorti du mode `recovery` (promotion), les tables clés (`Tenant`, `User`,
  `Subscription`, `Invoice` — surchargeable via `DRILL_KEY_TABLES`) sont peuplées, et le LSN de
  rejeu WAL + l'horodatage de dernière activité sont journalisés. C'est la preuve que le backup
  est restaurable **le jour J**.
- **Échec** → code de sortie parlant : `2` précondition (docker/config), `3` garde-fou prod
  déclenché, `4` échec `pgbackrest restore` (clés S3/passphrase, dépôt corrompu, cible hors
  rétention), `5` Postgres ne démarre pas (WAL manquant/corrompu), `6` recovery bloqué (cible
  PITR inatteignable), `7` intégrité : schéma vide ou tables clés vides. Tout code ≠ 0 signale
  une sauvegarde **non fiable** → investiguer avant de considérer le PITR comme opérationnel.

Contrôler aussi `pgbackrest --stanza=mikrolan info` (dernières full/diff + plage WAL continue,
sans trou).

### Fréquence recommandée

Au moins **une fois par trimestre**, et systématiquement après tout changement de la config
PITR (`pgbackrest.conf`, archivage WAL, image du conteneur) ou de la rétention.

#### Automatisation (timer systemd mensuel)

Le drill est câblé sur un timer systemd (`pgbackrest-restore-drill.timer`, 1er du mois 05:00 UTC)
avec `OnFailure=pgbackrest-backup-alert@` : tout code ≠ 0 remonte dans le journal `err`.
Installation (action manuelle, root) :

```bash
# depuis une copie à jour du dépôt, sur le VPS
sudo install -D -m 755 restore-drill.sh /usr/local/lib/mikrolan-backup/restore-drill.sh
sudo install -D -m 644 systemd/pgbackrest-restore-drill.service /etc/systemd/system/pgbackrest-restore-drill.service
sudo install -D -m 644 systemd/pgbackrest-restore-drill.timer   /etc/systemd/system/pgbackrest-restore-drill.timer
# template d'alerte (déjà installé si les backups pgBackRest le sont) :
sudo install -D -m 644 'systemd/pgbackrest-backup-alert@.service' '/etc/systemd/system/pgbackrest-backup-alert@.service'
sudo systemctl daemon-reload
sudo systemctl enable --now pgbackrest-restore-drill.timer

sudo systemctl start pgbackrest-restore-drill.service   # premier run manuel
journalctl -u pgbackrest-restore-drill.service -n 30 --no-pager
```

Le service ExecStart pointe `/usr/local/lib/mikrolan-backup/restore-drill.sh` ; surcharger
les variables (`DRILL_LOG`, `DRILL_CONFIG`…) via un drop-in si besoin.
