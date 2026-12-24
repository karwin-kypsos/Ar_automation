# Krypsos AR backend
Backend ownership only. Do not create or modify UI/frontend files. Coordinate via docs/openapi.yaml and versioned /api/v1 endpoints; avoid breaking changes without updating the contract and notifying the frontend developer.
- Stack: NestJS + TypeScript, PostgreSQL + Prisma. Use a modular monolith; background workers can run separately.
- All money uses integer minor units (PostgreSQL BIGINT; JSON decimal strings), never floating point.
- Verify access tokens and organisation membership server-side. Scope all reads and writes to the selected organisation. Never trust an unverified organisation/customer identifier.
- Payment allocations and webhook ingestion must be atomic, idempotent, auditable and tenant-scoped; never allow over-allocation or currency/customer mismatch. Build manual review for uncertain reconciliation.
- Never send real notifications or process live payments in tests. Provider adapters require test credentials and explicit configuration.
- AI may propose actions but must not mutate balances. Keep provider secrets outside source control.
- Add tests, migration changes and API docs for each feature. Run npm test, npm run build and database integration tests when dependencies and PostgreSQL are available.
