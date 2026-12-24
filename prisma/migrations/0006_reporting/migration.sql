CREATE INDEX "payment_customer_history" ON "Payment" ("organisationId", "customerId", "receivedAt", "id");
