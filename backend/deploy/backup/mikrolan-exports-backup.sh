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

readonly EXPORT_DIR="/var/lib/mikrolan/exports"
readonly S3_BUCKET="mikrolan-backups"
readonly S3_PREFIX="exports/"
readonly LOG_FILE="/var/log/mikrolan-backup.log"
# Sentinelle de dernier succès : son mtime sert de base à mikrolan-backup-staleness-check
# (détecte un timer cassé/désactivé, cas qu'aucun OnFailure= ne couvre car le job ne tourne
# même plus). Écrite à chaque run réussi, SKIP compris (le job s'est terminé sans erreur).
readonly STATE_DIR="/var/lib/mikrolan/backup-state"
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

# Dossier absent (aucun export encore produit) : rien à faire, ce n'est pas une erreur.
if [ ! -d "${EXPORT_DIR}" ]; then
  log "SKIP exports-backup dir_missing=${EXPORT_DIR}"
  mark_success
  exit 0
fi

export AWS_SHARED_CREDENTIALS_FILE="${AWS_CREDENTIALS}" AWS_CONFIG_FILE="${AWS_CONFIG}"

# Marqueur de résultat en fin de ligne (`s3=OK|FAIL`), comme mikrolan-postgres-backup :
# une supervision ne surveille qu'un motif (`grep 's3='`) pour les deux backups.
if ! /usr/bin/aws s3 sync "${EXPORT_DIR}" "s3://${S3_BUCKET}/${S3_PREFIX}" \
  --profile "${AWS_PROFILE_NAME}" --only-show-errors; then
  log "S3 FAIL exports-backup dir=${EXPORT_DIR} s3=FAIL"
  /usr/bin/printf '%s\n' "mikrolan-exports-backup: S3 sync failed for ${EXPORT_DIR}" >&2
  exit 1
fi

END_EPOCH="$(/usr/bin/date +%s)"
DURATION=$(( END_EPOCH - START_EPOCH ))

mark_success
log "OK exports-backup dir=${EXPORT_DIR} dest=s3://${S3_BUCKET}/${S3_PREFIX} duration=${DURATION}s s3=OK"
