#!/bin/sh
# Only run in the disposable PostgreSQL CI service with the migrated public schema.
set -eu
: "${PGDATABASE:?}"
[ "${AR_DISPOSABLE_DB:-}" = yes ] || exit 2
cd /tmp
dir=$(mktemp -d)
target="ar_restore_$$"
psql -X -w -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
INSERT INTO "Organisation"(id,name,currency) VALUES(gen_random_uuid(),'Drill','INR') RETURNING id AS org \gset
INSERT INTO "Customer"(id,"organisationId",name,email) VALUES(gen_random_uuid(),:'org','Example','example@example.invalid') RETURNING id AS customer \gset
INSERT INTO "Invoice"(id,"organisationId","customerId",number,"amountMinor",currency,"issuedOn","dueOn") VALUES(gen_random_uuid(),:'org',:'customer','TEST',12345,'INR',CURRENT_DATE,CURRENT_DATE) RETURNING id AS invoice \gset
INSERT INTO "Payment"(id,"organisationId","customerId",provider,"externalId","amountMinor",currency,"receivedAt") VALUES(gen_random_uuid(),:'org',:'customer','MANUAL','DRILL',5000,'INR',now()) RETURNING id AS payment \gset
INSERT INTO "PaymentAllocation"(id,"organisationId","paymentId","invoiceId","amountMinor") VALUES(gen_random_uuid(),:'org',:'payment',:'invoice',5000);
INSERT INTO "PaymentEvent"(id,"organisationId","paymentId",subject,action,details) VALUES(gen_random_uuid(),:'org',:'payment','drill','RECORDED','{}');
COMMIT;
SQL
sh backup.sh "$dir/dump"
sh restore.sh "$dir/dump" "$target"
[ "$(psql -X -w -At -d "$target" -c 'SELECT sum(i."amountMinor"-a."amountMinor") FROM "Invoice" i JOIN "PaymentAllocation" a ON a."invoiceId"=i.id JOIN "PaymentEvent" e ON e."paymentId"=a."paymentId" WHERE e.subject=$$drill$$')" = 7345 ]
if psql -X -w -d "$target" -v ON_ERROR_STOP=1 -c 'DELETE FROM "PaymentEvent" WHERE false' 2>"$dir/trigger"; then exit 1; fi
grep -q 'append-only' "$dir/trigger"
if sh restore.sh "$dir/dump" "$target" 2>"$dir/collision"; then exit 1; fi
grep -q 'already exists' "$dir/collision"
echo corrupted >> "$dir/dump/ar.dump"
if sh restore.sh "$dir/dump" "${target}_bad" 2>"$dir/bad"; then exit 1; fi
grep -q 'Checksum mismatch' "$dir/bad"
echo 'Recovery verified including balances, events, immutability, collision and checksum guards'
