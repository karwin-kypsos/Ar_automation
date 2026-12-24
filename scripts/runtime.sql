-- Apply to a fresh non-owner runtime role after migrations with psql -v runtime=role_name.
-- Grants are additive. Run provisioning, migrations and backups under separate roles.
\set ON_ERROR_STOP on
BEGIN;
GRANT USAGE ON SCHEMA public TO :"runtime";
GRANT SELECT ON public."Organisation", public."Membership", public."Customer", public."Invoice",
 public."Payment", public."PaymentAllocation", public."PaymentEvent", public."CheckoutLink",
 public."CheckoutEvent", public."CollectionCase", public."Reminder" TO :"runtime";
GRANT INSERT ON public."Customer", public."Invoice", public."Payment",
 public."PaymentAllocation", public."PaymentEvent", public."CollectionCase", public."Reminder" TO :"runtime";
GRANT UPDATE (name,email) ON public."Customer" TO :"runtime";
GRANT UPDATE (state) ON public."Invoice" TO :"runtime";
-- A row lock requires UPDATE on at least one column. Payment amounts stay protected.
GRANT UPDATE (id) ON public."Payment" TO :"runtime";
GRANT UPDATE ("amountMinor") ON public."PaymentAllocation" TO :"runtime";
GRANT UPDATE (channel,disputed,"promisedOn","updatedBy","updatedAt") ON public."CollectionCase" TO :"runtime";
GRANT UPDATE (channel,status,attempts,"nextAttemptAt","processedAt",preview) ON public."Reminder" TO :"runtime";
COMMIT;
