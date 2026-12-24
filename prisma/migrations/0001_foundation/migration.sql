-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'FINANCE', 'VIEWER');

-- CreateEnum
CREATE TYPE "InvoiceState" AS ENUM ('DRAFT', 'ISSUED', 'VOID');

-- CreateTable
CREATE TABLE "Organisation" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Organisation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Membership" (
    "organisationId" UUID NOT NULL,
    "subject" TEXT NOT NULL,
    "role" "Role" NOT NULL,

    CONSTRAINT "Membership_pkey" PRIMARY KEY ("organisationId","subject")
);

-- CreateTable
CREATE TABLE "Customer" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "issuedOn" DATE NOT NULL,
    "dueOn" DATE NOT NULL,
    "state" "InvoiceState" NOT NULL DEFAULT 'ISSUED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentAllocation" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "amountMinor" BIGINT NOT NULL,

    CONSTRAINT "PaymentAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Membership_subject_idx" ON "Membership"("subject");

-- CreateIndex
CREATE INDEX "Customer_organisationId_createdAt_idx" ON "Customer"("organisationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_organisationId_id_key" ON "Customer"("organisationId", "id");

-- CreateIndex
CREATE INDEX "Invoice_organisationId_dueOn_state_idx" ON "Invoice"("organisationId", "dueOn", "state");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_organisationId_id_key" ON "Invoice"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_organisationId_number_key" ON "Invoice"("organisationId", "number");

-- CreateIndex
CREATE INDEX "Payment_organisationId_receivedAt_idx" ON "Payment"("organisationId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_organisationId_id_key" ON "Payment"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_organisationId_provider_externalId_key" ON "Payment"("organisationId", "provider", "externalId");

-- CreateIndex
CREATE INDEX "PaymentAllocation_organisationId_invoiceId_idx" ON "PaymentAllocation"("organisationId", "invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAllocation_organisationId_paymentId_invoiceId_key" ON "PaymentAllocation"("organisationId", "paymentId", "invoiceId");

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_organisationId_customerId_fkey" FOREIGN KEY ("organisationId", "customerId") REFERENCES "Customer"("organisationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_organisationId_customerId_fkey" FOREIGN KEY ("organisationId", "customerId") REFERENCES "Customer"("organisationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_organisationId_paymentId_fkey" FOREIGN KEY ("organisationId", "paymentId") REFERENCES "Payment"("organisationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_organisationId_invoiceId_fkey" FOREIGN KEY ("organisationId", "invoiceId") REFERENCES "Invoice"("organisationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "Organisation" ADD CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE "Invoice" ADD CHECK ("amountMinor" BETWEEN 1 AND 9000000000000000),
  ADD CHECK ("dueOn" >= "issuedOn"), ADD CHECK (currency ~ '^[A-Z]{3}$'),
  ADD CHECK (length(trim(number)) > 0);
ALTER TABLE "Payment" ADD CHECK ("amountMinor" BETWEEN 1 AND 9000000000000000),
  ADD CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE "PaymentAllocation" ADD CHECK ("amountMinor" BETWEEN 1 AND 9000000000000000);
