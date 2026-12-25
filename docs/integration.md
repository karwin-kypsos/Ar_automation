# Connecting to the AR backend

## Start an isolated local session

Use a POSIX shell with Node 24, npm, Docker and OpenSSL 3. Run these commands from the backend checkout on the same machine as the client. Leave port 3000 free.

```sh
npm ci
npm run stage
```

The command builds the backend, starts a temporary PostgreSQL 16 container and creates synthetic users, an invoice and a partial payment. It sets its own database URLs and uses a restricted role for the API. A temporary HTTPS endpoint provides public signing keys. Stripe and outbound messaging are disabled. No external identity account or stored client secrets are required.

After the checks pass, the terminal prints the API address, organisation ID and a private temporary directory containing `finance.jwt` and `viewer.jwt`. These local bearer tokens expire in one hour. Restart the session for new tokens. Keep them out of source control and logs. Stop with Ctrl+C to remove the temporary database, keys and token files. All changes are disposable.

The API listens on `http://127.0.0.1:3000/api/v1`. Swagger is at `http://127.0.0.1:3000/docs/`. Browser clients can use HTTP on localhost or 127.0.0.1, ports 5173 and 3001. Keep this instance local. The development signing key and credentials are unique to the session.

## Select the organisation

1. Obtain an access token. For the local session use one of the generated files. Shared environments require a token issued for the configured API audience by their own identity provider.
2. Call GET /api/v1/me/organisations with the Authorization bearer header. The response is an array of the caller's memberships. An empty list means an administrator must provision access. The API does not create a membership.
3. Select an entry and use its id as X-Organisation-Id alongside the bearer token on every tenant request. If the user switches organisations, discard cached tenant data. Refresh memberships after a 403. A 401 indicates authentication failed.
4. ADMIN and FINANCE can record receipts and allocations. VIEWER can read the dashboard. The API rechecks membership on every scoped request.

The following example reads the local token through standard input to curl. Set TOKEN_DIR to the directory printed at startup, then set ORG_ID to the id returned by the first request.

```sh
base=http://127.0.0.1:3000/api/v1
auth_header() {
  printf 'Authorization: Bearer %s\n' "$(cat "$TOKEN_DIR/viewer.jwt")"
}
auth_header | curl --fail-with-body -sS -H @- "$base/me/organisations"
auth_header | curl --fail-with-body -sS -H @- -H "X-Organisation-Id: $ORG_ID" "$base/dashboard"
```

On a fresh session, invoice DEMO-001 is for INR 1,000.00. The payment is INR 250.00. The dashboard returns outstandingMinor as the string `"75000"`. Currency totals stay separate. Treat monetary values as decimal strings in minor units and preserve integer precision.

## Verification

The [OpenAPI contract](openapi.yaml) covers requests and responses. Integration tests validate the document and check successful JSON responses exercised by the test helper against their schemas. For a one-shot rehearsal, run `npm run db:generate`, `npm run build` and `npm run test:stage`. CI runs this flow with temporary credentials. Test against the actual identity provider and deployed client origin separately before rollout.
