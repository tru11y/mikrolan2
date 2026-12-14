# Sauvegarde PostgreSQL

## Ce qui tourne réellement en production

Chaque nuit à 03:00 UTC, le timer systemd **`mikrolan-postgres-backup.timer`** lance
`/usr/local/sbin/mikrolan-postgres-backup` (service oneshot `User=root`, sans argument).
Ce script root est la version installée de **`mikrolan-postgres-backup.sh`** (ce dossier).

Il fait, dans l'ordre :

1. refuse de démarrer si le fichier de destinataires age `/etc/mikrolan/backup-age.recipients`
   est absent ou vide (on ne produit jamais une sauvegarde qu'on ne saurait pas chiffrer) ;
2. `pg_dump` du conteneur `mikrolan2-pg`, compressé, écrit en `.plain` (clair, transitoire) ;
3. refuse un dump vide ou sans l'en-tête `PostgreSQL database dump`
   (un `gzip` d'entrée vide fait ~20 octets : tester la taille ne suffit pas) ;
4. **chiffre** le dump avec `age` vers la/les clé(s) publique(s) du fichier de destinataires,
   puis supprime immédiatement le clair ;
5. renomme en `/opt/mikrolan2/backups/mikrolan-AAAAMMJJ-HHMMSS.sql.gz.age` (640, `mikrolan`) ;
6. purge les dumps locaux (`.sql.gz` et `.sql.gz.age`) de plus de 14 jours ;
7. **copie vers `s3://mikrolan-backups`** et **vérifie** que le fichier y est avec la même taille.

Chiffrement au repos : la clé **privée** age reste **hors du VPS** — une compromission du
serveur ne donne donc pas accès aux sauvegardes (ni locales, ni S3). Voir « Clé de
chiffrement age » plus bas.

Journal : `/var/log/mikrolan-backup.log`. Chaque nuit, la dernière ligne doit finir par
`s3=OK`. Un échec de copie hors site journalise `S3 FAIL` **et fait sortir le script en
code non nul** → systemd déclenche `OnFailure=mikrolan-backup-alert@` (la sauvegarde locale
chiffrée reste valide, mais la copie hors site est à réparer). Même alerte si `pg_dump` ou le
chiffrement échoue.

> `pg_backup.sh` (ancien script, avec cron utilisateur) n'est **plus utilisé** ; il est
> conservé pour mémoire. L'ancien `/etc/cron.d/mikrolan-backup` est remplacé par le timer
> systemd ci-dessous : **le supprimer** lors de la migration pour éviter un double run.

## Clé de chiffrement age (action manuelle, root — à faire AVANT le premier run)

Générer la paire **hors du VPS** (poste de confiance) et n'y déposer que la clé **publique** :

```bash
# sur un poste de confiance, PAS le VPS
age-keygen -o mikrolan-backup-age.key          # garder ce fichier en lieu sûr, hors VPS
grep 'public key' mikrolan-backup-age.key       # -> age1... (destinataire)

# sur le VPS : déposer la/les clé(s) publique(s), une par ligne, root-only
sudo install -D -m 600 -o root -g root /dev/stdin /etc/mikrolan/backup-age.recipients <<'EOF'
age1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
EOF
```

Restauration : le `.sql.gz.age` se déchiffre avec la clé privée (`age -d -i mikrolan-backup-age.key`).
Sans elle, aucune sauvegarde n'est lisible — **ne pas la perdre**.

## Installer ou mettre à jour le script sur le VPS (action manuelle, root)

Le dépôt ne déploie pas ces fichiers : le CI ne touche pas `/usr/local/sbin` ni systemd.
Prérequis : `age` installé (`apt-get install -y age`).

```bash
# depuis une copie à jour du dépôt, sur le VPS
sudo install -o root -g root -m 0750 backend/deploy/backup/mikrolan-postgres-backup.sh \
  /usr/local/sbin/mikrolan-postgres-backup

# timer + service systemd (remplacent le cron) + template d'alerte OnFailure
sudo install -D -m 644 systemd/mikrolan-postgres-backup.service /etc/systemd/system/mikrolan-postgres-backup.service
sudo install -D -m 644 systemd/mikrolan-postgres-backup.timer   /etc/systemd/system/mikrolan-postgres-backup.timer
sudo install -D -m 644 'systemd/mikrolan-backup-alert@.service' '/etc/systemd/system/mikrolan-backup-alert@.service'
sudo rm -f /etc/cron.d/mikrolan-backup          # retirer l'ancien déclencheur cron
sudo systemctl daemon-reload
sudo systemctl enable --now mikrolan-postgres-backup.timer

sudo systemctl start mikrolan-postgres-backup.service   # essai immédiat
sudo tail -3 /var/log/mikrolan-backup.log               # doit finir par s3=OK
```

Identifiants S3 : profil `backup` de `/home/ubuntu/.aws/` (lu par root). L'utilisateur IAM
a besoin de `s3:PutObject` et `s3:ListBucket` sur `mikrolan-backups`.

## Rétention S3

Le script ne supprime rien dans S3 (pas de `s3:DeleteObject`). La rotation se règle par une
**règle de cycle de vie du bucket**, avec un profil AWS administrateur, par exemple 90 jours :

```bash
aws s3api put-bucket-lifecycle-configuration --bucket mikrolan-backups \
  --lifecycle-configuration '{"Rules":[{"ID":"expire-old-dumps","Status":"Enabled","Filter":{"Prefix":"mikrolan-"},"Expiration":{"Days":90}}]}'
```

## Tester qu'une sauvegarde se restaure

`restore-test.sh` rejoue un dump dans un PostgreSQL **jetable** (jamais la production) :

```bash
# le dump nightly est chiffré : le déchiffrer d'abord (clé privée age, hors VPS)
age -d -i mikrolan-backup-age.key mikrolan-AAAAMMJJ-HHMMSS.sql.gz.age > /tmp/dump.sql.gz
./backend/deploy/backup/restore-test.sh /tmp/dump.sql.gz
# → Restauration OK : N tables, ~M lignes
```

Le dump contient des données personnelles : le tester sur un poste de confiance uniquement.
À faire après chaque changement du script, puis au moins une fois par trimestre.

## Restaurer en production (incident)

À ne faire qu'après avoir arrêté le service et sauvegardé l'état actuel :

```bash
sudo systemctl stop mikrolan-api
# depuis S3 si le disque est perdu :
aws s3 cp --profile backup s3://mikrolan-backups/mikrolan-<horodatage>.sql.gz.age /tmp/
# déchiffrer avec la clé PRIVÉE age (conservée hors VPS), puis décompresser :
age -d -i mikrolan-backup-age.key /tmp/mikrolan-<horodatage>.sql.gz.age | gunzip -c | \
  sudo docker exec -i mikrolan2-pg psql -U mikrolan -d mikrolan -h 127.0.0.1 -p 5544
sudo systemctl start mikrolan-api
```

Un dump `pg_dump` standard recrée les objets : restaurer dans une base **vide** (ou
recréée), pas par-dessus des données existantes.

## Vérification automatique de restaurabilité (hebdomadaire)

Une sauvegarde non testée n'est pas une sauvegarde. `mikrolan-restore-verify.sh`
rejoue chaque semaine le dump le plus récent dans un PostgreSQL **jetable** (via
`restore-test.sh`) et journalise `RESTORE-VERIFY OK|FAIL` dans
`/var/log/mikrolan-restore.log`.

Installation sur le VPS (une fois) :

```bash
sudo install -D -m 755 restore-test.sh /usr/local/lib/mikrolan-backup/restore-test.sh
sudo install -D -m 755 mikrolan-restore-verify.sh /usr/local/lib/mikrolan-backup/mikrolan-restore-verify.sh
sudo install -D -m 644 systemd/mikrolan-restore-verify.service /etc/systemd/system/mikrolan-restore-verify.service
sudo install -D -m 644 systemd/mikrolan-restore-verify.timer   /etc/systemd/system/mikrolan-restore-verify.timer
# L'échec de la vérification remonte désormais via OnFailure (template réutilisé) :
sudo install -D -m 644 'systemd/mikrolan-backup-alert@.service' '/etc/systemd/system/mikrolan-backup-alert@.service'
sudo systemctl daemon-reload
sudo systemctl enable --now mikrolan-restore-verify.timer
# Vérifier : échéance planifiée + premier run manuel
systemctl list-timers mikrolan-restore-verify.timer
sudo systemctl start mikrolan-restore-verify.service && tail -n3 /var/log/mikrolan-restore.log
```

Alerting : faire remonter tout `RESTORE-VERIFY FAIL` du log (ou un `OnFailure=`
systemd) vers le canal d'astreinte.

## RGPD exports offsite backup

Les exports RGPD sont écrits sur le VPS dans `/var/lib/mikrolan/exports`
(`tenant-*.json.enc`, **chiffrés au repos**). Ils sont la seule trace légale d'un tenant
purgé pendant la rétention (90 j) et ne font **pas** partie du dump Postgres → perte totale
si le disque meurt. **`mikrolan-exports-backup.sh`** les synchronise chaque nuit vers
`s3://mikrolan-backups/exports/`.

Le sync se fait **sans `--delete`** : le remote conserve les exports même après la purge
locale par rétention. Dossier **absent** = anomalie d'infra → `ERROR … dir_missing … s3=FAIL`
+ exit non nul (pas de `mark_success` : la sentinelle vieillit et le staleness-check finit
par alerter) ; dossier **vide** (pas encore d'export) = succès légitime, sentinelle écrite ;
échec `aws` → `S3 FAIL … s3=FAIL` + exit non nul. Journal commun :
`/var/log/mikrolan-backup.log` ; la ligne finale d'un run
réussi finit par **`s3=OK`** (`OK exports-backup … s3=OK`), comme le backup Postgres.

Lancé par le timer systemd `mikrolan-exports-backup.timer` (service oneshot `User=root`,
nécessaire pour lire le profil AWS `backup`), chaque nuit **03:30 UTC** — décalé du backup
Postgres (03:00) pour ne pas chevaucher.

Installation sur le VPS (une fois, root) :

```bash
sudo install -o root -g root -m 0750 backend/deploy/backup/mikrolan-exports-backup.sh \
  /usr/local/sbin/mikrolan-exports-backup
sudo install -D -m 644 systemd/mikrolan-exports-backup.service /etc/systemd/system/mikrolan-exports-backup.service
sudo install -D -m 644 systemd/mikrolan-exports-backup.timer   /etc/systemd/system/mikrolan-exports-backup.timer
# Unité d'alerte déclenchée par OnFailure= du service exports (template @, réutilisable).
sudo install -D -m 644 'systemd/mikrolan-backup-alert@.service' '/etc/systemd/system/mikrolan-backup-alert@.service'
sudo systemctl daemon-reload
sudo systemctl enable --now mikrolan-exports-backup.timer
# Vérifier : échéance planifiée + premier run manuel
systemctl list-timers mikrolan-exports-backup.timer
sudo systemctl start mikrolan-exports-backup.service && tail -n3 /var/log/mikrolan-backup.log
```

Vérifier que les exports sont bien hors site :

```bash
aws s3 ls --profile backup s3://mikrolan-backups/exports/
```

Les fichiers sont **déjà chiffrés au repos** côté application : S3 stocke du chiffré.
L'utilisateur IAM a besoin de `s3:PutObject`, `s3:GetObject` et `s3:ListBucket` sur
`mikrolan-backups`. Ne pas appliquer de règle de cycle de vie supprimant le préfixe
`exports/` : ces fichiers doivent survivre à la purge locale.

### Alerte sur échec

Sans alerte, un `aws s3 sync` qui échoue chaque nuit resterait invisible pendant des
semaines (seule trace : une ligne dans un fichier log que personne ne lit). Le service
`mikrolan-exports-backup.service` déclare donc :

```ini
OnFailure=mikrolan-backup-alert@%n.service
```

Quand le script sort en code non nul (échec réel du sync, ou **dossier export absent** =
anomalie d'infra), systemd lance le template **`mikrolan-backup-alert@.service`**
(`%i` = nom de l'unité en échec). Ce template est **minimal et sans secret** : il

1. journalise l'échec en priorité `err` (`logger -p daemon.err`), visible via
   `journalctl -p err` et remonté par toute supervision du syslog ;
2. ajoute une ligne horodatée `… ALERT backup-echec unit=…` dans
   `/var/log/mikrolan-backup.log`.

Il ne configure **aucun** email/SMTP/webhook (pas de secret dans le repo). Pour une vraie
astreinte, ajouter un `ExecStart=` au template (mail via `sendmail`/Brevo, webhook Slack via
`curl`), en gardant les secrets hors repo (`EnvironmentFile=` pointant un fichier gitignoré
sur l'hôte). Le template est réutilisable par toute autre unité oneshot de ce dossier (même
ligne `OnFailure=`).

Vérifier / surveiller :

```bash
# Dernier résultat de chaque run (doit finir par s3=OK) :
grep 's3=' /var/log/mikrolan-backup.log | tail -5
# Échecs journalisés par l'alerte :
journalctl -u 'mikrolan-backup-alert@*' -p err --no-pager
# Simuler un échec pour vérifier le câblage OnFailure (droits S3 cassés p.ex.) :
sudo systemctl start mikrolan-exports-backup.service
journalctl -u 'mikrolan-backup-alert@*' -n5 --no-pager
```

**En cas de `s3=FAIL` / alerte :** la copie hors site est manquante (les exports locaux
restent présents, mais plus de redondance). Vérifier les identifiants et droits IAM du
profil `backup`, la connectivité S3, puis relancer `sudo systemctl start
mikrolan-exports-backup.service` et confirmer un `s3=OK` dans le log.

### Alerte si le backup est périmé (timer cassé / jamais lancé)

L'`OnFailure=` ci-dessus ne se déclenche **que si le job tourne et échoue**. Si le timer
est désactivé, cassé, ou que la machine n'allume plus le job, aucune alerte ne part alors
que la copie hors-site se périme en silence. Un check side-car comble ce trou :

- `mikrolan-exports-backup.sh` touche une **sentinelle de succès**
  `/var/lib/mikrolan/backup-state/exports-backup.success` à chaque run réussi (dossier
  vide compris, mais **jamais** si le dossier export est absent) — son `mtime` = date du
  dernier succès.
- `mikrolan-backup-staleness-check.sh`, lancé **chaque heure**, lit ce `mtime`. Si la
  sentinelle est absente ou plus vieille que `MAX_AGE_HOURS` (défaut **26 h** : cadence
  quotidienne 03:30 + marge), il sort en code non nul → `OnFailure=` relaie l'alerte par
  le **même** `mikrolan-backup-alert@.service` (journal `err` + ligne
  `STALE exports-backup … backup-stale=FAIL` dans `/var/log/mikrolan-backup.log`). Il
  n'interroge **pas** S3 (l'IAM `backup` est write-only) : le `mtime` local fait foi.

Installation sur le VPS (une fois, root) :

```bash
sudo install -o root -g root -m 0750 backend/deploy/backup/mikrolan-backup-staleness-check.sh \
  /usr/local/sbin/mikrolan-backup-staleness-check
sudo install -D -m 644 systemd/mikrolan-backup-staleness-check.service /etc/systemd/system/mikrolan-backup-staleness-check.service
sudo install -D -m 644 systemd/mikrolan-backup-staleness-check.timer   /etc/systemd/system/mikrolan-backup-staleness-check.timer
sudo systemctl daemon-reload
sudo systemctl enable --now mikrolan-backup-staleness-check.timer
# Vérifier : échéance planifiée + premier run manuel (doit finir par backup-stale=OK)
systemctl list-timers mikrolan-backup-staleness-check.timer
sudo systemctl start mikrolan-backup-staleness-check.service && tail -n3 /var/log/mikrolan-backup.log
```

> Prérequis : réinstaller `mikrolan-exports-backup` (version qui écrit la sentinelle) et
> le laisser réussir une fois, sinon le premier check alerte (sentinelle absente — c'est
> le comportement voulu). Seuil ajustable via `MIKROLAN_BACKUP_MAX_AGE_HOURS`.

## RPO : passer de 24 h à quelques minutes (PITR) — à appliquer en prod

La sauvegarde actuelle est **quotidienne** → RPO ≈ 24 h (jusqu'à une journée de
transactions perdue sur sinistre). Pour un système de paiement, viser un PITR
(Point-In-Time Recovery) par archivage WAL continu :

1. Postgres : `wal_level=replica`, `archive_mode=on`,
   `archive_command='... cp %p s3://mikrolan-backups/wal/%f'` (ou `wal-g`/`pgbackrest`).
2. Base de base hebdomadaire + flux WAL continu → restauration à l'instant T.
3. Mesurer et documenter RPO (minutes) et RTO cibles.

> Changement de **configuration production** : non appliqué par l'audit. Planifier
> une fenêtre de maintenance ; `pgbackrest` est recommandé (base + WAL + rétention
> + vérif intégrée) plutôt qu'un archivage WAL artisanal.
