#!/usr/bin/env bash
# Root-only off-site sync of RGPD exports for MikroLan — installé sur le VPS sous
# /usr/local/sbin/mikrolan-exports-backup (root:root, 0750), lancé chaque nuit par
# le timer systemd mikrolan-exports-backup.timer, sans argument.
#
# Les exports RGPD (/var/lib/mikrolan/exports/tenant-*.json.enc, déjà chiffrés au repos)
# sont la seule trace légale d'un tenant purgé pendant la rétention (90 j). Ils ne sont
# pas inclus dans le dump Postgres → sync dédié vers S3, SANS --delete : le remote doit
# conserver les exports même après la purge locale par rétention.
#
# Tout est fixé ici : aucun argument, aucune variable d'environnement de l'appelant.
# Les identifiants S3 viennent du profil `backup` de l'utilisateur `ubuntu` (lu par root).
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin

if [ "$#" -ne 0 ]; then
  printf '%s\n' "mikrolan-exports-backup: no arguments are accepted" >&2
  exit 1
fi

# Surchargeables pour les tests uniquement ; valeurs de prod par défaut (voir README).
EXPORT_DIR="${MIKROLAN_EXPORTS_DIR:-/var/lib/mikrolan/exports}"
LOG_FILE="${MIKROLAN_EXPORTS_LOG:-/var/log/mikrolan-backup.log}"
AWS_BIN="${MIKROLAN_EXPORTS_AWS:-/usr/bin/aws}"
readonly EXPORT_DIR LOG_FILE AWS_BIN
readonly S3_BUCKET="mikrolan-backups"
readonly S3_PREFIX="exports/"
# Sentinelle de dernier succès : son mtime sert de base à mikrolan-backup-staleness-check
# (détecte un timer cassé/désactivé, cas qu'aucun OnFailure= ne couvre car le job ne tourne
# même plus). Écrite uniquement quand le sync a réellement abouti (dossier vide compris :
# rien à copier = succès légitime). JAMAIS quand EXPORT_DIR est absent : un dossier manquant
# est une anomalie d'infra (mauvais mount, sous-système d'export jamais lancé) qui doit
# laisser la sentinelle vieillir → le staleness-check finira par alerter.
STATE_DIR="${MIKROLAN_EXPORTS_STATE_DIR:-/var/lib/mikrolan/backup-state}"
readonly STATE_DIR
readonly SUCCESS_SENTINEL="${STATE_DIR}/exports-backup.success"
readonly AWS_PROFILE_NAME="backup"
readonly AWS_CREDENTIALS="/home/ubuntu/.aws/credentials"
readonly AWS_CONFIG="/home/ubuntu/.aws/config"
START_EPOCH="$(/usr/bin/date +%s)"
readonly START_EPOCH

log() {
  /usr/bin/printf '%s %s\n' "$(/usr/bin/date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >> "${LOG_FILE}"
}

# Horodate la sentinelle de dernier succès (mtime = date de ce run réussi).
mark_success() {
  /bin/mkdir -p "${STATE_DIR}"
  /usr/bin/date -u +%Y-%m-%dT%H:%M:%SZ > "${SUCCESS_SENTINEL}"
}

log "START exports-backup"

# Dossier absent = anomalie d'infra (mauvais mount, sous-système d'export jamais lancé) :
# NE PAS marquer succès, sinon la sentinelle resterait fraîche à vie et aucune alerte ne
# partirait alors que RIEN n'est sauvegardé. Même traitement que le bloc S3 FAIL (log FAIL,
# stderr, exit 1 → OnFailure=mikrolan-backup-alert@.service relaie l'alerte).
if [ ! -d "${EXPORT_DIR}" ]; then
  log "ERROR exports-backup dir_missing=${EXPORT_DIR} s3=FAIL"
  /usr/bin/printf '%s\n' "mikrolan-exports-backup: export dir missing: ${EXPORT_DIR}" >&2
  exit 1
fi

export AWS_SHARED_CREDENTIALS_FILE="${AWS_CREDENTIALS}" AWS_CONFIG_FILE="${AWS_CONFIG}"

# Marqueur de résultat en fin de ligne (`s3=OK|FAIL`), comme mikrolan-postgres-backup :
# une supervision ne surveille qu'un motif (`grep 's3='`) pour les deux backups.
# `.write-probe` : fichier témoin éphémère du backend (RgpdExportWritableCron), pas un export.
if ! "${AWS_BIN}" s3 sync "${EXPORT_DIR}" "s3://${S3_BUCKET}/${S3_PREFIX}" \
  --profile "${AWS_PROFILE_NAME}" --only-show-errors --exclude ".write-probe"; then
  log "S3 FAIL exports-backup dir=${EXPORT_DIR} s3=FAIL"
  /usr/bin/printf '%s\n' "mikrolan-exports-backup: S3 sync failed for ${EXPORT_DIR}" >&2
  exit 1
fi

END_EPOCH="$(/usr/bin/date +%s)"
DURATION=$(( END_EPOCH - START_EPOCH ))

mark_success
log "OK exports-backup dir=${EXPORT_DIR} dest=s3://${S3_BUCKET}/${S3_PREFIX} duration=${DURATION}s s3=OK"
