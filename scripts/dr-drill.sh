#!/usr/bin/env bash
# Backup → restore drill (Phase 16 §63, DR revalidation). Disposable databases only.
#   scripts/dr-drill.sh <socket-dir> <source-db> <restore-db>
# Measures dump and restore time, compares a financial fingerprint of source
# and restore, checks the restored schema is current, and runs the full
# integrity monitor against the restored copy. Exit 0 only if all match.
set -euo pipefail
S="$1"; SRC="$2"; DST="$3"
OUT=".data/dr-drill"
mkdir -p "$OUT"
FP="select json_build_object(
  'shops', (select count(*) from shops),
  'accounts', (select count(*) from customer_accounts),
  'ledger_rows', (select count(*) from ledger_transactions),
  'outstanding_minor', (select coalesce(sum(balance_minor),0)::text from customer_accounts),
  'ledger_effect_minor', (select coalesce(sum(effect_minor),0)::text from ledger_transactions),
  'ledger_digest', (select md5(string_agg(id::text || ':' || balance_after_minor, ',' order by id)) from ledger_transactions),
  'audit_rows', (select count(*) from audit_logs),
  'migrations', (select count(*) from drizzle.__drizzle_migrations))"
psql -h "$S" -U kredi -d "$SRC" -At -c "$FP" > "$OUT/source.json"
t0=$(date +%s)
pg_dump -h "$S" -U kredi -Fc -d "$SRC" -f "$OUT/backup.dump"
t1=$(date +%s)
dropdb -h "$S" -U kredi --if-exists "$DST"
createdb -h "$S" -U kredi "$DST"
pg_restore -h "$S" -U kredi -d "$DST" -j 4 "$OUT/backup.dump"
t2=$(date +%s)
psql -h "$S" -U kredi -d "$DST" -At -c "$FP" > "$OUT/restored.json"
SIZE=$(stat -f%z "$OUT/backup.dump" 2>/dev/null || stat -c%s "$OUT/backup.dump")
echo "{\"dumpSeconds\": $((t1-t0)), \"restoreSeconds\": $((t2-t1)), \"dumpBytes\": $SIZE}" > "$OUT/timing.json"
cat "$OUT/timing.json"
if diff -u "$OUT/source.json" "$OUT/restored.json"; then echo "fingerprint: IDENTICAL"; else echo "fingerprint: DIFFERENT"; exit 1; fi
DATABASE_URL="postgres://kredi@/$DST?host=$S" PG_RESTORE_CHECK=1 npx vitest run tests/phase16/pg.restore.test.ts
