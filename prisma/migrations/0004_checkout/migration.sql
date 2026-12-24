-- CreateTable
CREATE TABLE "CheckoutLink" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "subject" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "sessionId" TEXT,
    "url" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CheckoutLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CheckoutEvent" (
    "id" TEXT NOT NULL,
    "organisationId" UUID NOT NULL,
    "linkId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CheckoutEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CheckoutLink_sessionId_key" ON "CheckoutLink"("sessionId");

-- CreateIndex
CREATE INDEX "CheckoutLink_organisationId_invoiceId_status_idx" ON "CheckoutLink"("organisationId", "invoiceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CheckoutLink_organisationId_id_key" ON "CheckoutLink"("organisationId", "id");

-- AddForeignKey
ALTER TABLE "CheckoutLink" ADD CONSTRAINT "CheckoutLink_organisationId_invoiceId_fkey" FOREIGN KEY ("organisationId", "invoiceId") REFERENCES "Invoice"("organisationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckoutEvent" ADD CONSTRAINT "CheckoutEvent_organisationId_linkId_fkey" FOREIGN KEY ("organisationId", "linkId") REFERENCES "CheckoutLink"("organisationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CheckoutLink" ADD CHECK ("amountMinor" BETWEEN 1 AND 99999999);
CREATE TRIGGER immutable_checkout_events BEFORE UPDATE OR DELETE OR TRUNCATE ON "CheckoutEvent"
FOR EACH STATEMENT EXECUTE FUNCTION reject_payment_event_change();
