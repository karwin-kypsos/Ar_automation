CREATE INDEX "invoice_customer_outcomes" ON "Invoice" ("organisationId", "customerId", "state", "dueOn");
