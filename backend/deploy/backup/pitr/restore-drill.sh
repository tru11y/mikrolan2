#!/usr/bin/env bash
# Drill de restauration PITR pgBackRest — REPRODUCTIBLE et SÛR.
#
# Restaure la dernière sauvegarde pgBackRest (base de base + rejeu WAL) à un point-in-time
# dans un conteneur Postgres JETABLE, démarre l'instance, puis vérifie l'intégrité
# (tables clés, cohérence WAL, dernière transaction). C'est le test « le backup est-il
# réellement restaurable le jour J ? » que le runbook recommande chaque trimestre.
#
# NE TOUCHE JAMAIS la base de production ni ses sauvegardes :
#   - garde-fou explicite : refuse de tourner sur le conteneur / volume / pg1-path de prod ;
#   - le dépôt pgBackRest n'est lu qu'en lecture (restore + archive-get) ;
#   - l'archivage WAL est DÉSACTIVÉ (archive_mode=off) sur l'instance restaurée, pour qu'un
#     éventuel archive-push ne pousse jamais de WAL parasite dans le dépôt partagé.
#
# Usage :
#   ./restore-drill.sh [AAAA-MM-JJ[ HH:MM:SS[+00]]]
#       Sans argument : restaure jusqu'au dernier WAL archivé (recovery « end of archive »).
#       Avec argument : --type=time --target='<arg>' (instant T, ex. avant un incident).
#
# Variables d'environnement (toutes optionnelles, valeurs sûres par défaut) :
#   DRILL_STANZA        stanza pgBackRest                      (défaut: mikrolan)
#   DRILL_IMAGE         image Docker contenant pgbackrest+PG   (défaut: image du conteneur prod)
#   DRILL_CONFIG        pgbackrest.conf hôte, monté en RO      (défaut: /etc/pgbackrest/pgbackrest.conf)
#   DRILL_DB            base vérifiée                          (défaut: mikrolan)
#   DRILL_DB_USER       rôle superuser de l'instance           (défaut: mikrolan)
#   DRILL_PORT          port Postgres dans le conteneur        (défaut: 5544)
#   DRILL_LOG           journal append-only                    (défaut: aucun, stderr seul)
#   DRILL_KEY_TABLES    tables clés dont on exige >0 ligne     (défaut: Tenant User Subscription Invoice)
#   PGBACKREST_REPO1_S3_KEY / _S3_KEY_SECRET / _CIPHER_PASS    transmises au conteneur si présentes
#
# Garde-fous de prod (valeurs réservées, le drill refuse de les utiliser) :
#   PROD_CONTAINER=mikrolan2-pg   PROD_PGDATA=/var/lib/postgresql/data
# (le drill ne monte JAMAIS le volume de données de prod : les données du drill vivent
#  dans le conteneur jetable, supprimé en fin de run.)
#
# Codes de sortie : 0 OK · 2 usage/précondition · 3 garde-fou prod · 4 restore · 5 démarrage
#                   6 recovery incomplet · 7 vérification d'intégrité.
set -euo pipefail

readonly PROD_CONTAINER="mikrolan2-pg"
readonly PROD_PGDATA="/var/lib/postgresql/data"

STANZA="${DRILL_STANZA:-mikrolan}"
CONFIG="${DRILL_CONFIG:-/etc/pgbackrest/pgbackrest.conf}"
DB="${DRILL_DB:-mikrolan}"
DB_USER="${DRILL_DB_USER:-mikrolan}"
PORT="${DRILL_PORT:-5544}"
LOG="${DRILL_LOG:-}"
TARGET="${1:-}"
# shellcheck disable=SC2206  # découpage voulu sur les espaces
KEY_TABLES=(${DRILL_KEY_TABLES:-Tenant User Subscription Invoice})

# Chemins JETABLES à l'intérieur du conteneur — volontairement != PROD_PGDATA.
readonly DRILL_PGDATA="/var/lib/postgresql/drill-data"
readonly CONTAINER="mikrolan-pitr-drill-$$"

ts()  { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() {
  if [ -n "$LOG" ]; then
    printf '%s %s\n' "$(ts)" "$*" | tee -a "$LOG" >&2
  else
    printf '%s %s\n' "$(ts)" "$*" >&2
  fi
}
die() { log "RESTORE-DRILL FAIL: $2"; exit "$1"; }

dexec()  { docker exec "$CONTAINER" "$@"; }        # en tant que root (mkdir/chown uniquement)
dpg()    { docker exec -u postgres "$CONTAINER" "$@"; }
dpsql()  { dpg psql -U "$DB_USER" -d "$DB" -p "$PORT" -tA -c "$1"; }

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

# --- 0. préconditions --------------------------------------------------------
command -v docker >/dev/null 2>&1 || die 2 "docker introuvable"
[ -f "$CONFIG" ] || die 2 "config pgbackrest absente : $CONFIG (voir README, section « secrets »)"

# --- 1. image jetable --------------------------------------------------------
IMAGE="${DRILL_IMAGE:-}"
if [ -z "$IMAGE" ]; then
  IMAGE="$(docker inspect "$PROD_CONTAINER" --format '{{.Config.Image}}' 2>/dev/null || true)"
  [ -n "$IMAGE" ] || die 2 "DRILL_IMAGE non défini et conteneur prod '$PROD_CONTAINER' introuvable pour en déduire l'image"
fi

# --- 2. garde-fous anti-prod (inviolables) -----------------------------------
[ "$CONTAINER" != "$PROD_CONTAINER" ]   || die 3 "le conteneur du drill ne doit jamais être '$PROD_CONTAINER'"
[ "$DRILL_PGDATA" != "$PROD_PGDATA" ]   || die 3 "le pg1-path du drill ne doit jamais être '$PROD_PGDATA'"
if docker inspect "$CONTAINER" >/dev/null 2>&1; then
  die 3 "un conteneur nommé '$CONTAINER' existe déjà — collision inattendue, j'abandonne"
fi

# --- 3. conteneur jetable (entrypoint neutralisé : pas d'initdb/postgres auto) -----
log "RESTORE-DRILL START stanza=$STANZA image=$IMAGE target=${TARGET:-<dernier WAL>}"
start=$(date +%s)

run_args=(
  -d --name "$CONTAINER"
  --entrypoint sleep
  -v "$CONFIG":/etc/pgbackrest/pgbackrest.conf:ro
)
for v in PGBACKREST_REPO1_S3_KEY PGBACKREST_REPO1_S3_KEY_SECRET PGBACKREST_REPO1_CIPHER_PASS; do
  [ -n "${!v:-}" ] && run_args+=(-e "$v=${!v}")
done
docker run "${run_args[@]}" "$IMAGE" infinity >/dev/null \
  || die 2 "impossible de démarrer le conteneur jetable"

# répertoire de données jetable, possédé par postgres (le mkdir/chown n'est PAS pgbackrest :
# aucune invocation root de pgbackrest → pas de piège lock-dir /tmp/pgbackrest).
dexec mkdir -p "$DRILL_PGDATA" "/var/log/pgbackrest" >/dev/null
dexec chown -R postgres:postgres "$DRILL_PGDATA" "/var/log/pgbackrest" >/dev/null

# --- 4. restauration pgBackRest (lecture seule sur le dépôt) -----------------
restore_args=(--stanza="$STANZA" --pg1-path="$DRILL_PGDATA" --delta)
if [ -n "$TARGET" ]; then
  restore_args+=(--type=time --target="$TARGET" --target-action=promote)
fi
if ! dpg pgbackrest "${restore_args[@]}" restore; then
  die 4 "pgbackrest restore a échoué (vérifier config/clés S3/passphrase et 'pgbackrest info')"
fi

# --- 5. neutraliser l'archivage WAL AVANT tout démarrage ---------------------
# La config restaurée depuis la base porte archive_mode=on + archive_command=archive-push :
# sans ce garde-fou, l'instance promue pousserait des WAL parasites dans le dépôt partagé.
dpg bash -c "cat >> '$DRILL_PGDATA/postgresql.auto.conf' <<'EOF'
# --- garde-fou drill : aucune écriture vers le dépôt pgBackRest de prod ---
archive_mode = off
archive_command = ''
EOF"

# --- 6. démarrage de l'instance restaurée ------------------------------------
if ! dpg pg_ctl -D "$DRILL_PGDATA" -o "-p $PORT" -w -t 120 start; then
  dpg tail -n 40 "$DRILL_PGDATA/log"/*.log 2>/dev/null || true
  die 5 "pg_ctl start a échoué (recovery/WAL ?)"
fi

# --- 7. attendre la fin du recovery (promotion) ------------------------------
recovered=0
for _ in $(seq 1 60); do
  if [ "$(dpsql 'SELECT pg_is_in_recovery()' 2>/dev/null || echo t)" = "f" ]; then
    recovered=1; break
  fi
  sleep 1
done
[ "$recovered" = 1 ] || die 6 "l'instance ne sort pas du mode recovery (cible PITR inatteignable ?)"

# --- 8. vérifications d'intégrité --------------------------------------------
TABLES="$(dpsql "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")"
[ "${TABLES:-0}" -gt 0 ] 2>/dev/null || die 7 "aucune table dans le schéma public après restore"

missing=""
for t in "${KEY_TABLES[@]}"; do
  reg="$(dpsql "SELECT to_regclass('public.\"$t\"')")"
  if [ -z "$reg" ]; then
    missing="$missing $t(absente)"
    continue
  fi
  cnt="$(dpsql "SELECT count(*) FROM public.\"$t\"")"
  [ "${cnt:-0}" -gt 0 ] 2>/dev/null || missing="$missing $t(0 ligne)"
done
[ -z "$missing" ] || die 7 "tables clés vides ou absentes :$missing"

# Cohérence WAL : LSN de rejeu atteint, et dernière activité connue de l'instance restaurée.
REPLAY_LSN="$(dpsql 'SELECT pg_last_wal_replay_lsn()' 2>/dev/null || true)"
# Horodatage de la dernière transaction commitée si track_commit_timestamp est actif,
# sinon repli sur l'heure du dernier checkpoint rejoué (toujours disponible).
LAST_XACT="$(dpsql 'SELECT timestamp FROM pg_last_committed_xact()' 2>/dev/null || true)"
if [ -z "$LAST_XACT" ]; then
  LAST_XACT="$(dpsql 'SELECT checkpoint_time FROM pg_control_checkpoint()' 2>/dev/null || echo 'n/a')"
fi

dur=$(( $(date +%s) - start ))
log "RESTORE-DRILL OK stanza=$STANZA duration=${dur}s tables=$TABLES key_tables_ok=${#KEY_TABLES[@]} replay_lsn=${REPLAY_LSN:-n/a} last_activity=${LAST_XACT:-n/a}"
echo "Drill PITR OK : $TABLES tables, tables clés peuplées, recovery terminé (LSN ${REPLAY_LSN:-n/a}), dernière activité ${LAST_XACT:-n/a}, en ${dur}s."
