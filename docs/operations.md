# Backend deployment and recovery

## Before rollout

Use an isolated staging environment with synthetic data. The Compose database, passwords in CI and dummy OIDC endpoints are for local checks only. Keep the API behind a TLS ingress, restrict database network access, and use authenticated TLS for remote PostgreSQL. Provide secrets through your platform's secret manager. Keep runtime, migration, backup and monitoring credentials separate.

Build from a clean checkout and tag both images with the same commit.

```sh
revision=$(git rev-parse HEAD)
docker build --target migrate -t "ar-migrate:$revision" .
docker build -t "ar-api:$revision" .
```

1. Take a verified backup. Supply the schema owner's DATABASE_URL to a single migration job running the migrate image. The default command runs Prisma migrate deploy. Stop if the job fails.
2. Have the database administrator create a fresh login without ownership, inherited privileges, role administration or schema creation rights. On the migrated database, apply `psql -X -v runtime=ar_runtime -f scripts/runtime.sql` as owner, substituting the new role name. This additive script assumes the public schema. Review effective privileges after each migration. Provision organisations and memberships separately. Stripe writes are excluded from this role.
3. Set the API DATABASE_URL to the restricted login. Set OIDC_ISSUER, OIDC_JWKS_URI, OIDC_AUDIENCE and the exact comma-separated HTTPS origins in CORS_ORIGINS. Omit trailing slashes on origins. Check real access tokens against the issuer and verify cross-organisation denials before exposing the service. Leave STRIPE_TEST_ENABLED false. The runtime image sets NODE_ENV=production, hides Swagger and runs as the node user.
4. Run the API with a read-only filesystem, writable temporary storage, no added capabilities and resource limits. The default port is 3000. Keep probe endpoints behind the ingress access policy. Start with one instance and switch traffic only after readiness and authenticated smoke tests pass.
5. For preview processing, start a separate job per REMINDER_ORG_ID with the runtime image, override its command to `node dist/reminders/worker.js --watch` and disable the HTTP health check for that job. Monitor its exit status and reminder backlog. Previews and escalations stay internal.

Rollback by draining traffic and restarting the last compatible image. Check schema compatibility first. For incompatible changes, stop writes, preserve the affected database and restore to a separate target. Reconcile changes after the backup before switching connections.

## Monitoring and limits

- GET /api/v1/health checks the process. GET /api/v1/ready checks database connectivity and access to the application tables, returning 503 on failure or a two-second timeout. This does not verify the external identity service.
- Set METRICS_TOKEN to a random, distinct secret of at least 32 characters to enable GET /api/v1/metrics. Supply it as a Bearer token from a private monitoring network. Counters cover the current process since startup. Track changes in requests, durationMs, rateLimited, clientErrors and serverErrors. Alert on readiness failures, rising error rates, failed backups and worker failures.
- HTTP logs are JSON with generated request IDs, method, route template, status and duration. X-Request-Id correlates responses with logs. Keep access to application and proxy logs restricted. Do not log request bodies, bearer tokens or query strings at the ingress.
- RATE_LIMIT_PER_MINUTE defaults to 300 per client IP per process. GET probes are exempt. The limit resets on restart. Set TRUSTED_PROXY_CIDRS only for trusted ingress addresses that rewrite forwarding headers. Restrict direct access to the app. Apply a shared gateway limit across replicas and independent probe and webhook limits.
- Run `npm run test:load` after building with a disposable PostgreSQL DATABASE_URL. It uses a temporary schema, synthetic signed tokens and 1,000 additional invoices. It verifies 100 dashboard responses at concurrency five and prints elapsed, median and p95 milliseconds. Measure realistic volumes, pool saturation and concurrent writes in staging before setting service targets.

## Logical backups

Use PostgreSQL 16 client tools, a POSIX shell, sha256sum and libpq settings (PGHOST, PGPORT, PGUSER, PGDATABASE and a protected PGPASSFILE). Set the backup account to read all application tables, including migration metadata. Create the parent directory on encrypted storage and use a new subdirectory per run.

```sh
sh scripts/backup.sh "/protected/ar/$(date -u +%Y%m%dT%H%M%SZ)"
```

Schedule backups externally according to the business recovery point objective. Monitor exit codes and copy successful archives and checksums to protected off-site storage. The checksum detects corruption only. Trust the source and protect both files against replacement. The archive includes financial and identity data. Configure retention, key management, continuous WAL archiving and point-in-time recovery with the database operator before live use.

## Restore drill

Use an isolated cluster, a trusted archive and a role permitted to create a new database. Change libpq settings to the recovery host before running this command.

```sh
sh scripts/restore.sh /protected/ar/ARCHIVE_DIRECTORY ar_restore_drill01
```

The script checks the archive and creates a new database. Existing names are refused. It restores in a transaction without original ownership or grants. A failed restore may leave an empty database. Use a new target for another run. Verify the migration list, row counts, tenant balances, audit immutability, roles and access checks. Reapply restricted grants and record recovery time. CI exercises the scripts against a disposable PostgreSQL service with synthetic data. It does not schedule or retain backups.

## Release review

The API enforces tenant membership in application code. The shared runtime role can read multiple organisations. Database row-level security is still a separate hardening task. No live gateway or delivery service is enabled. Before live financial use, complete an independent security review, provider verification, reconciliation and reversal procedures, retention review, load testing and an operator-led recovery drill. Review the pinned Prisma CLI transitive overrides when upgrading Prisma.
