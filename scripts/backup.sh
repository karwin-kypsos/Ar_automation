#!/bin/sh
# Use libpq environment variables and a protected PGPASSFILE.
set -eu
umask 077
: "${PGDATABASE:?Set PGDATABASE to the source database name}"
dir=${1:?Pass a new backup directory}
mkdir -- "$dir"
cd -- "$dir"
pg_dump --no-password --format=custom --file=ar.dump.partial
pg_restore --list ar.dump.partial >/dev/null
mv ar.dump.partial ar.dump
sha256sum ar.dump > ar.dump.sha256
