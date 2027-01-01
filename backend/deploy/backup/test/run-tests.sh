#!/usr/bin/env bash
# Tests de mikrolan-backup-staleness-check.sh : aucun accès réseau, aucun service réel.
# Tout se passe dans un répertoire temporaire avec une sentinelle dont on force le mtime.
# À lancer sous Linux (GNU coreutils : date -r, touch -d).
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
backup="$(cd "$here/.." && pwd)"
check_sh="$backup/mikrolan-backup-staleness-check.sh"
exports_sh="$backup/mikrolan-exports-backup.sh"
failed=0; passed=0

ok()   { passed=$((passed + 1)); printf '  ok   %s\n' "$1"; }
fail() { failed=$((failed + 1)); printf '  FAIL %s\n' "$1"; }

setup() {
  T="$(mktemp -d)"
  export MIKROLAN_BACKUP_SENTINEL="$T/exports-backup.success"
  export MIKROLAN_BACKUP_LOG="$T/backup.log"
  export MIKROLAN_BACKUP_MAX_AGE_HOURS=26
}
teardown() { rm -rf "$T"; }
# run : lance le check, capture le code retour sans faire tomber le script (set -e absent ici).
run() { bash "$check_sh" >/dev/null 2>&1; }
# sentinel_aged <heures> : crée la sentinelle avec un mtime vieux de N heures.
sentinel_aged() { touch -d "-$1 hours" "$MIKROLAN_BACKUP_SENTINEL"; }

echo "sentinelle fraîche"
setup; sentinel_aged 1
if run; then ok "backup récent : OK (exit 0)"; else fail "backup récent : OK attendu"; fi
grep -q 'backup-stale=OK' "$MIKROLAN_BACKUP_LOG" && ok "journal : backup-stale=OK" || fail "journal : backup-stale=OK attendu"
teardown

echo "sentinelle juste sous le seuil"
setup; sentinel_aged 25
if run; then ok "25h < 26h : OK"; else fail "25h : OK attendu"; fi
teardown

echo "sentinelle périmée"
setup; sentinel_aged 30
if run; then fail "30h > 26h : échec attendu"; else ok "30h > 26h : périmé (exit !=0)"; fi
grep -q 'STALE exports-backup .*backup-stale=FAIL' "$MIKROLAN_BACKUP_LOG" && ok "journal : STALE … backup-stale=FAIL" || fail "journal : STALE attendu"
teardown

echo "sentinelle absente"
setup
if run; then fail "sentinelle absente : échec attendu"; else ok "sentinelle absente : périmé (exit !=0)"; fi
grep -q 'sentinel_missing' "$MIKROLAN_BACKUP_LOG" && ok "journal : sentinel_missing" || fail "journal : sentinel_missing attendu"
teardown

echo "seuil surchargeable"
setup; export MIKROLAN_BACKUP_MAX_AGE_HOURS=48; sentinel_aged 30
if run; then ok "30h < 48h (seuil surchargé) : OK"; else fail "seuil surchargé : OK attendu"; fi
teardown

echo "refus d'argument"
setup
if bash "$check_sh" foo >/dev/null 2>&1; then fail "argument : refus attendu"; else ok "argument : refusé"; fi
teardown

# ---------------------------------------------------------------------------
# mikrolan-exports-backup.sh : la sentinelle ne doit JAMAIS être rafraîchie si
# EXPORT_DIR est absent (anomalie d'infra), mais doit l'être sur dossier vide
# (succès légitime, rien à synchroniser). aws est mocké : aucun accès réseau.
# ---------------------------------------------------------------------------
setup_exports() {
  T="$(mktemp -d)"
  export MIKROLAN_EXPORTS_DIR="$T/exports"
  export MIKROLAN_EXPORTS_STATE_DIR="$T/state"
  export MIKROLAN_EXPORTS_LOG="$T/backup.log"
  # Faux aws : succès immédiat, aucun appel réseau.
  mkdir -p "$T/bin"
  printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/aws"
  chmod +x "$T/bin/aws"
  export MIKROLAN_EXPORTS_AWS="$T/bin/aws"
}
run_exports() { bash "$exports_sh" >/dev/null 2>&1; }
sentinel_file() { printf '%s' "$MIKROLAN_EXPORTS_STATE_DIR/exports-backup.success"; }

echo "exports-backup : dossier absent"
setup_exports  # MIKROLAN_EXPORTS_DIR non créé
if run_exports; then fail "dir absent : exit non-zéro attendu"; else ok "dir absent : exit non-zéro"; fi
[ -f "$(sentinel_file)" ] && fail "dir absent : sentinelle NE doit PAS exister" || ok "dir absent : pas de mark_success"
grep -q 'ERROR exports-backup dir_missing=.*s3=FAIL' "$MIKROLAN_EXPORTS_LOG" && ok "journal : ERROR dir_missing" || fail "journal : ERROR dir_missing attendu"
teardown

echo "exports-backup : dossier présent mais vide"
setup_exports; mkdir -p "$MIKROLAN_EXPORTS_DIR"
if run_exports; then ok "dir vide : succès (exit 0)"; else fail "dir vide : exit 0 attendu"; fi
[ -f "$(sentinel_file)" ] && ok "dir vide : mark_success (sentinelle écrite)" || fail "dir vide : sentinelle attendue"
grep -q 's3=OK' "$MIKROLAN_EXPORTS_LOG" && ok "journal : s3=OK" || fail "journal : s3=OK attendu"
teardown

echo "exports-backup : témoin d'écriture exclu de la synchro"
setup_exports; mkdir -p "$MIKROLAN_EXPORTS_DIR"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" > "%s"\n' "$T/aws.args" > "$T/bin/aws"
run_exports
grep -q -- '--exclude \.write-probe' "$T/aws.args" && ok "sync : --exclude .write-probe" || fail "sync : --exclude .write-probe attendu"
teardown

echo
echo "résultat : $passed réussis, $failed échoués"
[ "$failed" -eq 0 ]
