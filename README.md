# Krypsos AR — backend foundation (0.9.0)

Backend release candidate for isolated testing. See the [deployment and recovery runbook](docs/operations.md) before rollout. The frontend and customer portal are the teammate's responsibility. This repository contains no frontend implementation.

## Scope

Implemented in source:
- NestJS REST API under `/api/v1`
- OIDC access-token verification (RS256) and database-backed organisation membership/role checks
- Tenant-scoped customer creation/listing and invoice issuance/listing
- PostgreSQL Prisma schema for organisations, memberships, customers, invoices, payments and payment allocations
- Integer minor-unit money and derived invoice balance/status (UTC calendar dates in this checkpoint)
- Pure TypeScript domain tests
- Versioned OpenAPI contract for the frontend

Not implemented: organisation self-service onboarding, identity provider and membership provisioning UI, live payment gateway, live email/WhatsApp, ERP integrations, dispute resolution, external AI providers, full e2e security and RLS. Do not use with live financial data.

## Local setup

Requirements: Node 22.18+; npm; Docker with Compose or PostgreSQL 16; an OIDC identity provider configured to issue RS256 access tokens with the expected issuer and audience.

1. `cp .env.example .env` and fill OIDC settings. Local Postgres credentials in the example are development-only.
2. `docker compose up -d db` (or use a separately provisioned test PostgreSQL instance).
3. `npm ci`
4. Export variables for the application: `set -a; . ./.env; set +a`.
5. `npm run db:generate`
6. `npm run db:deploy` (review generated SQL before deploying).
7. Use the trusted provisioning commands below with verified OIDC subjects.
8. `npm run build` and `npm run dev`

API base: `http://localhost:3000/api/v1`. `GET /health` under this base is public. All customer/invoice endpoints require an access token and `X-Organisation-Id`; membership must exist in the database. VIEWER is read-only. Configure CORS_ORIGINS to the teammate's frontend URL.

## API for the frontend

Start with the [local integration guide](docs/integration.md). Run `npm run stage` after `npm ci` for a disposable backend with synthetic finance and viewer accounts. GET /api/v1/me/organisations requires only a bearer token and returns the permitted organisation IDs, names, currencies and roles.

See [docs/openapi.yaml](docs/openapi.yaml). Amounts like ₹2,00,000 are `"20000000"` minor units. The frontend must not submit balance, tenant ownership, currency, or calculated invoice status; the backend derives those.

## Provisioning

Run only from a trusted administrative shell with database access. Verify the subject against the configured issuer. Creation assigns ADMIN and prints the organisation UUID. Adding members requires an existing organisation and accepts ADMIN, FINANCE or VIEWER. Existing roles are never overwritten.

```sh
npm run provision -- create "Example Ltd" "$ADMIN_SUBJECT" INR
npm run provision -- add "$ORG_ID" "$FINANCE_SUBJECT" FINANCE
```

## Verification

With a dedicated test DATABASE_URL, run `npm run db:deploy`, `npm run build`, `npm test` and `npm run test:integration`. The API test creates a disposable schema (requires CREATE on the test database) and temporary organisations, verifies signed tokens using a test key instead of remote key discovery, and removes its fixtures. CI uses PostgreSQL 16. Test the actual issuer separately before deployment.

In development, Swagger UI at http://localhost:3000/docs/ serves the versioned API contract. With the server running and an access token from your issuer:

```sh
curl http://localhost:3000/api/v1/health
curl http://localhost:3000/api/v1/customers \
  -H "Authorization: Bearer $ACCESS_TOKEN" -H "X-Organisation-Id: $ORG_ID"
```

The optional Stripe adapter supports test mode only. No live payments or notifications are enabled.

## Collections API (v0.2)

All routes below use the existing /api/v1 prefix. Writes require ADMIN or FINANCE.

- GET /customers and /invoices return newest first. Pass limit (1–100) and cursor (last ID) with the same filters until a short or empty page. Use q for literal case-insensitive customer name/email or invoice number search. Invoice filters include customerId and state (DRAFT, ISSUED, VOID). State differs from computed payment status.
- GET /customers/{id} and /invoices/{id} return individual records. PUT /customers/{id} replaces both name and email.
- POST /invoices issues immediately. POST /invoices/drafts takes the same fields and reserves the number. POST /invoices/{id}/issue issues a draft. POST /invoices/{id}/void accepts unallocated drafts and issued invoices only.
- GET /invoices/ageing returns nonempty buckets per currency. CURRENT includes amounts due today or later. Past-due buckets use UTC days and exclude settled invoices, drafts and voids.
- POST /customers/import or /invoices/import accepts JSON with a csv string (up to 100 records, 80000 characters, 100 KiB request). Exact headers are name,email and customerId,number,amountMinor,issuedOn,dueOn respectively. Invoice imports issue immediately. Each batch succeeds or fails as a whole. Customer imports create new rows on every submission.

## Manual reconciliation (v0.3)

ADMIN and FINANCE can record and apply payments. VIEWER has read access only. These routes record money already received outside the system. They never initiate a transfer.

1. POST /api/v1/payments with a stable bank reference, customer UUID, timestamp with offset and amount in minor units. The server assigns the organisation currency. Retry with identical data if the response is lost. Changing the reference creates another receipt.
2. GET /api/v1/reconciliation for all unapplied and partially applied payments. Review the reference and compare against GET /api/v1/invoices?customerId=...&state=ISSUED. Leave uncertain items in the queue until confirmed.
3. POST /api/v1/allocations with a fresh request UUID and up to 50 distinct invoice IDs. The entire split commits or rolls back. Reuse the same request UUID and lines for retries. A new UUID adds funds to existing allocations. Successful retries return the latest payment. Applied amounts cannot be reversed through this API.
4. GET /api/v1/payments/{id} for balances and GET /api/v1/audit-logs for receipt and allocation events. The database rejects event updates, deletes and truncation. Use a separate restricted database role for runtime access in deployment.

Example request bodies, with illustrative IDs:

```json
{"customerId":"00000000-0000-4000-8000-000000000001","externalId":"BANK-0042","receivedAt":"2026-01-05T08:00:00Z","amountMinor":"5000"}
```
```json
{"paymentId":"00000000-0000-4000-8000-000000000002","requestId":"00000000-0000-4000-8000-000000000003","items":[{"invoiceId":"00000000-0000-4000-8000-000000000004","amountMinor":"3000"}]}
```

## Stripe Checkout sandbox (v0.4)

Disabled by default. Use a separate test database and a dedicated Stripe test account for one organisation. Test receipts **change invoice balances**. Never use this configuration with actual receivables. Production mode and live keys are rejected.

1. Apply migrations. Set STRIPE_TEST_ORG_ID to the test organisation UUID and STRIPE_TEST_SUCCESS_URL to an existing HTTPS destination. Store an sk_test_ key in STRIPE_TEST_KEY and the endpoint signing secret in STRIPE_TEST_WEBHOOK_SECRET outside Git. Set STRIPE_TEST_ENABLED=true and restart.
2. Register POST /api/v1/webhooks/stripe on a reachable HTTPS endpoint for checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.async_payment_failed and checkout.session.expired. Forward the original JSON bytes and Stripe-Signature. The redirect has no settlement authority.
3. As ADMIN or FINANCE, POST /api/v1/payment-links with {"invoiceId":"<uuid>"}. The API uses the outstanding invoice balance, up to 99999999 minor units and subject to provider currency limits. Repeat the same request after a timeout. A pending reservation retains its provider idempotency key until expiry. A failed creation can require waiting for that reservation to expire.
4. Use the returned hosted checkout URL with Stripe test data. GET /api/v1/payment-links/{id} shows link status. The API hides stale URLs, but previously distributed links can still accept sandbox payments until provider expiry (one hour). Failed or expired sessions allow a new checkout.
5. Check GET /api/v1/payments and /api/v1/audit-logs. A paid session allocates only against an exact, still-issued balance. Otherwise the receipt stays unapplied in /api/v1/reconciliation and the link records REVIEW. Duplicate delivery has no additional financial effect. Unknown sessions are ignored. Failed or expired sessions do not create receipts.

Automated tests use Stripe's signature generator and verifier with synthetic secrets, a stubbed session API and real PostgreSQL. They do not call Stripe. Verify hosted checkout, webhook delivery and failure flows separately in a configured provider sandbox before rollout.

## Collections worker (v0.5)

The standalone worker uses PostgreSQL as a durable queue. It only generates email and WhatsApp previews and internal review entries. It never contacts recipients or a provider. No worker runs inside the API process.

1. Run the migrations and build. Set REMINDER_ORG_ID to one organisation UUID per worker process.
2. Enroll an issued invoice with PUT /api/v1/collections/{invoiceId} as ADMIN or FINANCE. Each PUT replaces all three fields. A dispute, PAUSED channel or promise through the current UTC date suspends scheduling. Send null to clear a promise.
3. Run `npm run reminders` once or `npm run reminders:watch` for a pass every 60 seconds after the last pass completes. Each pass processes up to 100 ready entries. Stop with SIGTERM or Ctrl-C.
4. Inspect GET /api/v1/collections/{invoiceId} and GET /api/v1/reminders?invoiceId={invoiceId}. GET /api/v1/reminders?status=ESCALATED lists internal review history. Check the current case before acting on historical entries.

Example PUT body:

```json
{"channel":"EMAIL","disputed":false,"promisedOn":null}
```

REMINDER_DAYS defaults to -3,0,3,7 relative to the UTC due date. Values from -365 through 14 are supported. At 15 and 30 days overdue the worker queues finance and management reviews respectively. Only the most recent eligible milestone runs after downtime or a hold. Each invoice can produce one successful entry per offset. A resumed case can retry a suppressed entry. Settled, disputed, paused, future-issued and void invoices are checked again before rendering. Promises cover the full outstanding balance. Their status reflects the current balance and date, without historical timeliness scoring.

Rendering failures retry after 1, 5 and 25 minutes before becoming FAILED. PREVIEWED means a local payload was created. ESCALATED means an internal entry was recorded. Neither is a delivery receipt.

## Reporting (v0.6)

All roles can read these endpoints under /api/v1 with a verified token and organisation header. Amounts are decimal strings in minor units. Each currency has separate totals. Reports reflect current records and exclude drafts and voids. No exchange rates are applied.

- GET /dashboard?days=30 returns the current balance of issued invoices, amounts applied, overdue totals and unapplied receipts. An outstanding invoice becomes overdue the UTC day after its due date. GET /invoices/ageing provides the detailed buckets.
- A 30-day dashboard window includes today and the previous 29 UTC dates. Window sales use invoice issue dates. Collection percent is the share of those sales currently allocated, multiplied by 100. Window receipts use payment receipt dates regardless of allocation. DSO in days is current outstanding divided by window sales times the window length. Both ratios are decimal strings rounded to two places or null when sales are zero.
- GET /reports/cash-flow?days=30 groups current unpaid balances by promised date, falling back to due date. Sum only EXPECTED rows for scheduled receipts from today through day 29. DISPUTED takes precedence. PAST_DUE and LATER hold dates outside the window. This schedule assumes full payment on the target date and does not model default risk.
- GET /reports/dashboard.csv and GET /reports/cash-flow.csv accept the same days parameter (1–366, default 30). CSV includes the UTC date and window length. Null values are blank.
- GET /customers/{id}/payments?limit=100 lists receipts newest first with allocations. Continue with the last payment ID as cursor. Only IDs belonging to that customer in the selected organisation are accepted.

## Local advisory API (v0.7)

The /api/v1/ai routes use PostgreSQL read-only transactions and the existing organisation and role checks. No model provider, network request or new credential is needed for analysis. Outputs are suggestions for human review. No route changes balances, enqueues notifications or sends messages.

- GET /ai/customers/{id}/risk uses up to 100 recent undisputed issued invoices due before today UTC. The late percentage is the observed fraction outstanding at the end of their due date. The Kaplan-Meier estimate of median delay uses the final allocated receipt date for settled invoices, with early payments counted as zero days. Unsettled invoices are observed through yesterday. These estimates use receipt dates from current allocations because the ledger does not reconstruct past allocation states. Both estimates are null below five observations. The median also remains null when fewer than half are estimated to have settled. This is a historical baseline, with no validation yet against future outcomes.
- GET /ai/priorities returns up to 50 enrolled overdue invoices, broken promises first and then longest overdue. Disputes, active promises and pauses suppress follow-up. Amounts stay in their original currencies.
- GET /ai/invoices/{id}/reminder-draft prepares a plain-text template from customer name, invoice number, outstanding amount, due date and promise status. Treat all text as untrusted plain text. Review before use. Held cases return 409 and invoices without enrollment return 404.
- GET /ai/payments/{id}/matches returns up to five same-customer, same-currency alternatives for unapplied funds. Exact amounts rank first, then oldest due date. Only issued, non-disputed open invoices with issue dates through today qualify. Each suggestion is independent. Do not add them together. Use the existing allocation endpoint only after a person has checked the match.
- POST /ai/ask accepts a JSON body such as `{"question":"How much did we receive in the last 7 days?"}`. The English parser selects one existing dashboard metric. It never executes user-supplied SQL. Results are per currency with the same units and null behavior as /dashboard. Unsupported questions return 400.

| Current totals | Trailing window (default 30 days) |
| --- | --- |
| How much is outstanding? | How much did we receive in the last 7 days? |
| How much is overdue? | Sales for the past 90 days |
| How many invoices are overdue? | What is our collection rate? |
| Show me unapplied cash | What is the DSO over the last 15 days? |

## Operations (v0.8)

See [operations](docs/operations.md) for deployment images, separate database roles, monitoring, backup and restore commands, and outstanding release checks. Use `npm run test:load` on a dedicated test database for an authenticated dashboard smoke test. The server and reminder worker are separate processes. Neither is deployed by pushing to GitHub.
