CREATE INDEX "Customer_organisationId_createdAt_id_idx" ON "Customer" ("organisationId","createdAt","id");
DROP INDEX "Customer_organisationId_createdAt_idx";
CREATE INDEX "Invoice_organisationId_createdAt_id_idx" ON "Invoice" ("organisationId","createdAt","id");
CREATE INDEX "Invoice_organisationId_customerId_idx" ON "Invoice" ("organisationId","customerId");
