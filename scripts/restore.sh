#!/bin/sh
# Restore only to a newly created drill database. Never overwrite an existing DB.
set -eu
dir=${1:?Pass a trusted backup directory}
target=${2:?Pass a new database name beginning ar_restore_}
case "$target" in
  *[!a-z0-9_]*|ar_restore_) exit 2 ;;
  ar_restore_*) ;;
  *) exit 2 ;;
esac
[ "${#target}" -le 63 ] || exit 2
cd -- "$dir"
[ "$(sha256sum ar.dump)" = "$(cat ar.dump.sha256)" ] || { echo "Checksum mismatch" >&2; exit 1; }
pg_restore --list ar.dump >/dev/null
createdb --no-password --template=template0 "$target"
pg_restore --no-password --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$target" ar.dump
psql -X -w -v ON_ERROR_STOP=1 -d "$target" -c 'SELECT count(*) AS organisations FROM "Organisation"; SELECT count(*) AS completed_migrations FROM "_prisma_migrations" WHERE finished_at IS NOT NULL;'
