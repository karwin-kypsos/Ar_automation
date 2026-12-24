#!/bin/sh
# Run on an isolated Linux CI runner with a local PostgreSQL service.
set -eu
: "${DATABASE_URL:?}"
docker build --target migrate -t ar-migrate:ci .
docker run --rm --network host -e DATABASE_URL ar-migrate:ci
docker build -t ar-api:ci .
export DATABASE_URL=postgresql://ar_runtime:ci_disposable@127.0.0.1:5432/postgres
id=$(docker run -d --network host --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  -e DATABASE_URL -e PORT=39301 -e OIDC_ISSUER=https://issuer.invalid/ -e OIDC_AUDIENCE=ar-ci \
  -e OIDC_JWKS_URI=https://issuer.invalid/keys ar-api:ci)
trap 'docker logs "$id"; docker stop -t 5 "$id" >/dev/null' EXIT
url=http://127.0.0.1:39301
curl -fsS --retry-connrefused --retry 6 --retry-delay 2 "$url/api/v1/ready" | grep -q ready
[ "$(curl -s -o /dev/null -w '%{http_code}' "$url/docs/")" = 404 ]
[ "$(curl -s -o /dev/null -w '%{http_code}' "$url/api/v1/invoices")" = 401 ]
[ "$(docker exec "$id" id -u)" != 0 ]
