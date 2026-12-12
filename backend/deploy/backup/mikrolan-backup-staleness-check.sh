#!/usr/bin/env bash
# Vérifie que le dernier backup hors-site des exports RGPD a RÉUSSI récemment.
#
# Pourquoi : l'alerte OnFailure= de mikrolan-exports-backup.service ne se déclenche
# QUE si le job tourne et échoue. Si le timer est cassé, désactivé, ou que la machine
# n'a pas allumé le job pendant des jours, AUCUNE alerte ne part alors que la copie
# hors-site se périme en silence. Ce check side-car lit le mtime de la sentinelle de
# succès (touchée en fin de run réussi par mikrolan-exports-backup) et sort en erreur
# si elle est absente ou plus vieille que MAX_AGE_HOURS → l'OnFailure= du service
# dédié relaie l'alerte par le MÊME canal (mikrolan-backup-alert@.service).
#
# Lancé chaque heure par mikrolan-backup-staleness-check.timer, sans argument.
# N'interroge PAS S3 (l'IAM `backup` est write-only) : le mtime local fait foi.
#
# Sortie : 0 si frais, !=0 si périmé/sentinelle absente.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin

if [ "$#" -ne 0 ]; then
  printf '%s\n' "mikrolan-backup-staleness-check: no arguments are accepted" >&2
  exit 1
fi

# Surchargeables pour les tests ; valeurs de prod par défaut (voir mikrolan-exports-backup).
SENTINEL="${MIKROLAN_BACKUP_SENTINEL:-/var/lib/mikrolan/backup-state/exports-backup.success}"
LOG_FILE="${MIKROLAN_BACKUP_LOG:-/var/log/mikrolan-backup.log}"
# 26 h : la cadence est quotidienne (03:30 UTC) + jitter 15 min ; marge pour un run tardif
# sans masquer une vraie péremption (>1 nuit manquée).
MAX_AGE_HOURS="${MIKROLAN_BACKUP_MAX_AGE_HOURS:-26}"
readonly SENTINEL LOG_FILE MAX_AGE_HOURS

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >> "${LOG_FILE}"
}

if [ ! -f "${SENTINEL}" ]; then
  log "STALE exports-backup sentinel_missing=${SENTINEL} backup-stale=FAIL"
  printf '%s\n' "mikrolan-backup-staleness-check: no success sentinel at ${SENTINEL}" >&2
  exit 1
fi

now="$(date +%s)"
mtime="$(date -r "${SENTINEL}" +%s)"
age_s=$(( now - mtime ))
max_s=$(( MAX_AGE_HOURS * 3600 ))

if [ "${age_s}" -gt "${max_s}" ]; then
  age_h=$(( age_s / 3600 ))
  log "STALE exports-backup age=${age_h}h max=${MAX_AGE_HOURS}h sentinel=${SENTINEL} backup-stale=FAIL"
  printf '%s\n' "mikrolan-backup-staleness-check: last success ${age_h}h ago (> ${MAX_AGE_HOURS}h)" >&2
  exit 1
fi

age_h=$(( age_s / 3600 ))
log "OK exports-backup-staleness age=${age_h}h max=${MAX_AGE_HOURS}h backup-stale=OK"
