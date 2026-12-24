# Krypsos AR — backend foundation (0.2.0)

Backend-only initial checkpoint, not a deployed or production-ready financial platform. The frontend and customer portal are the teammate's responsibility. This repository contains no frontend implementation.

## Scope

Implemented in source:
- NestJS REST API under `/api/v1`
- OIDC access-token verification (RS256) and database-backed organisation membership/role checks
- Tenant-scoped customer creation/listing and invoice issuance/listing
- PostgreSQL Prisma schema for organisations, memberships, customers, invoices, payments and payment allocations
- Integer minor-unit money and derived invoice balance/status (UTC calendar dates in this checkpoint)
- Pure TypeScript domain tests
- Versioned OpenAPI contract for the frontend

Not implemented: organisation self-service onboarding, identity provider and membership provisioning UI, live payment gateway, actual payment allocation writes, signed payment webhooks, collection worker, email/WhatsApp, ERP integrations, disputes, audit records, AI, full e2e security and RLS. Do not use with live financial data.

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

See [docs/openapi.yaml](docs/openapi.yaml). Amounts like ₹2,00,000 are `"20000000"` minor units. The frontend must not submit balance, tenant ownership, currency, or calculated invoice status; the backend derives those.

## Provisioning

Run only from a trusted administrative shell with database access. Verify the subject against the configured issuer. Creation assigns ADMIN and prints the organisation UUID. Adding members requires an existing organisation and accepts ADMIN, FINANCE or VIEWER. Existing roles are never overwritten.

```sh
npm run provision -- create "Example Ltd" "$ADMIN_SUBJECT" INR
npm run provision -- add "$ORG_ID" "$FINANCE_SUBJECT" FINANCE
```

## Verification

With a dedicated test DATABASE_URL, run `npm run db:deploy`, `npm run build`, `npm test` and `npm run test:integration`. The API test creates temporary organisations, verifies signed tokens using a test key instead of remote key discovery, and removes its fixtures. CI uses PostgreSQL 16. Test the actual issuer separately before deployment.

Swagger UI at http://localhost:3000/docs/ serves the versioned API contract. With the server running and an access token from your issuer:

```sh
curl http://localhost:3000/api/v1/health
curl http://localhost:3000/api/v1/customers \
  -H "Authorization: Bearer $ACCESS_TOKEN" -H "X-Organisation-Id: $ORG_ID"
```

Next steps include transactional, audited payment allocation. No live payments or notifications are enabled.

## Collections API (v0.2)

All routes below use the existing /api/v1 prefix. Writes require ADMIN or FINANCE.

- GET /customers and /invoices return newest first. Pass limit (1–100) and cursor (last ID) with the same filters until a short or empty page. Use q for literal case-insensitive customer name/email or invoice number search. Invoice filters include customerId and state (DRAFT, ISSUED, VOID). State differs from computed payment status.
- GET /customers/{id} and /invoices/{id} return individual records. PUT /customers/{id} replaces both name and email.
- POST /invoices issues immediately. POST /invoices/drafts takes the same fields and reserves the number. POST /invoices/{id}/issue issues a draft. POST /invoices/{id}/void accepts unallocated drafts and issued invoices only.
- GET /invoices/ageing returns nonempty buckets per currency. CURRENT includes amounts due today or later. Past-due buckets use UTC days and exclude settled invoices, drafts and voids.
- POST /customers/import or /invoices/import accepts JSON with a csv string (up to 100 records, 80000 characters, 100 KiB request). Exact headers are name,email and customerId,number,amountMinor,issuedOn,dueOn respectively. Invoice imports issue immediately. Each batch succeeds or fails as a whole. Customer imports create new rows on every submission.
