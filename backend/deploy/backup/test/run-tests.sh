#!/usr/bin/env bash
# Tests de mikrolan-backup-staleness-check.sh : aucun accès réseau, aucun service réel.
# Tout se passe dans un répertoire temporaire avec une sentinelle dont on force le mtime.
# À lancer sous Linux (GNU coreutils : date -r, touch -d).
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
backup="$(cd "$here/.." && pwd)"
check_sh="$backup/mikrolan-backup-staleness-check.sh"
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

echo
echo "résultat : $passed réussis, $failed échoués"
[ "$failed" -eq 0 ]
