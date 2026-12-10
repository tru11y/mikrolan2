# Rotation des logs MikroLan (VPS)

Empêche la saturation disque par les logs non tournés sur le VPS de prod
(AWS Lightsail, Ubuntu).

## Ce que logge le projet

| Source | Mécanisme | Destination | Rotation |
|--------|-----------|-------------|----------|
| `mikrolan-api.service` (NestJS) | journald (`StandardOutput=journal`, `SyslogIdentifier=mikrolan-api`) | journal systemd persistant | `journald-mikrolan.conf` |
| `mikrolan-postgres-backup`, `mikrolan-exports-backup`, `mikrolan-backup-staleness-check`, `mikrolan-backup-alert@` | `>>` fichier (root) | `/var/log/mikrolan-backup.log` | `mikrolan.logrotate` |
| `mikrolan-restore-verify` | `>>` fichier (root) | `/var/log/mikrolan-restore.log` | `mikrolan.logrotate` |
| scripts `release/` (déploiement) | `>>` fichier (root) | `/opt/mikrolan2-releases/deploys.log` | `mikrolan.logrotate` |
| `/var/log/mikrolan/*.log` | zone provisionnée par `systemd/install.sh` (ReadWritePaths), vide aujourd'hui | — | `mikrolan.logrotate` (couverture d'avance) |

L'API **n'écrit aucun fichier de log** : elle passe entièrement par journald.
Elle est donc bornée par le drop-in journald, pas par logrotate.

> pgbackrest (`/var/log/pgbackrest`) tourne dans le conteneur Postgres et gère
> sa propre rétention : hors périmètre de ce dossier.

## Installation sur le VPS

### 1. journald (borne l'API et le journal système)

```bash
sudo install -m 0644 -o root -g root \
  backend/deploy/logging/journald-mikrolan.conf \
  /etc/systemd/journald.conf.d/mikrolan.conf

sudo systemctl restart systemd-journald
# Vérifier la conf effective et l'usage disque du journal :
journalctl --disk-usage
```

### 2. logrotate (fichiers plats backup/restore/deploy)

```bash
sudo install -m 0644 -o root -g root \
  backend/deploy/logging/mikrolan.logrotate \
  /etc/logrotate.d/mikrolan

# Validation sans rien modifier (dry-run) :
sudo logrotate -d /etc/logrotate.d/mikrolan

# Forcer une rotation immédiate pour vérifier (optionnel) :
sudo logrotate -f /etc/logrotate.d/mikrolan
```

`logrotate -d` affiche ce que logrotate ferait sans écrire. Aucun message
d'erreur de parsing ⇒ la conf est valide. `missingok` évite toute erreur si un
fichier n'existe pas encore (ex. avant le premier run backup).

## Politique de rotation

- **journald** : 500 Mo max total, fichier de 50 Mo max, rétention 30 jours,
  rotation hebdo forcée, compression activée.
- **backup / restore** : quotidien, 14 rotations conservées, compressées
  (`delaycompress`), `create 0640 root root`.
- **deploys.log** : hebdomadaire, 12 rotations, compressé.
- **`/var/log/mikrolan/*.log`** : quotidien, 14 rotations, `create 0640
  mikrolan mikrolan`.

Pas de `copytruncate` : les scripts rouvrent le fichier (`>>`) à chaque run,
donc le `create` par défaut suffit après un `rename`.
