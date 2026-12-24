-- CreateTable
CREATE TABLE "PaymentEvent" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "subject" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "requestId" UUID,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentEvent_organisationId_createdAt_id_idx" ON "PaymentEvent"("organisationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentEvent_organisationId_paymentId_requestId_key" ON "PaymentEvent"("organisationId", "paymentId", "requestId");

-- AddForeignKey
ALTER TABLE "PaymentEvent" ADD CONSTRAINT "PaymentEvent_organisationId_paymentId_fkey" FOREIGN KEY ("organisationId", "paymentId") REFERENCES "Payment"("organisationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


CREATE FUNCTION reject_payment_event_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Payment events are append-only';
END;
$$;
CREATE TRIGGER immutable_payment_events BEFORE UPDATE OR DELETE OR TRUNCATE ON "PaymentEvent"
FOR EACH STATEMENT EXECUTE FUNCTION reject_payment_event_change();
