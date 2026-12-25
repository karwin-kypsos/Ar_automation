#!/bin/sh
# Isolated local PostgreSQL, issuer and API. Never use the caller's database.
set -eu
umask 077
dir=$(mktemp -d)
container=
cleanup() {
  if [ -n "$container" ]; then docker stop -t 5 "$container" >/dev/null || true; fi
  rm -f "$dir"/issuer.key "$dir"/issuer.crt "$dir"/finance.jwt "$dir"/viewer.jwt
  rmdir "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
container=$(docker run --rm -d --tmpfs /var/lib/postgresql/data -p 127.0.0.1::5432 -e POSTGRES_PASSWORD postgres:16)
port=$(docker port "$container" 5432/tcp | cut -d: -f2)
export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1:$port/postgres"
unset POSTGRES_PASSWORD
for attempt in $(seq 1 45); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
npm run db:deploy
password=$(openssl rand -hex 24)
printf "CREATE ROLE ar_runtime LOGIN PASSWORD '%s';\n" "$password" | docker exec -i -u postgres "$container" psql -X -v ON_ERROR_STOP=1 -d postgres
docker exec -i -u postgres "$container" psql -X -d postgres -v runtime=ar_runtime < scripts/runtime.sql
export STAGE_RUNTIME_URL="postgresql://ar_runtime:$password@127.0.0.1:$port/postgres"
openssl req -new -x509 -nodes -newkey rsa:2048 -days 1 -subj /CN=127.0.0.1 \
  -addext 'subjectAltName=IP:127.0.0.1' -keyout "$dir/issuer.key" -out "$dir/issuer.crt" 2>/dev/null
NODE_EXTRA_CA_CERTS="$dir/issuer.crt" NODE_TLS_REJECT_UNAUTHORIZED=1 node test/stage.cjs "$dir" "$@"
