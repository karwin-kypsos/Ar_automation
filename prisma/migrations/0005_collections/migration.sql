-- CreateTable
CREATE TABLE "CollectionCase" (
    "organisationId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "disputed" BOOLEAN NOT NULL DEFAULT false,
    "promisedOn" DATE,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CollectionCase_pkey" PRIMARY KEY ("organisationId","invoiceId")
);

-- CreateTable
CREATE TABLE "Reminder" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "offsetDays" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),
    "preview" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Reminder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Reminder_organisationId_status_nextAttemptAt_idx" ON "Reminder"("organisationId", "status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "Reminder_organisationId_createdAt_id_idx" ON "Reminder"("organisationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Reminder_organisationId_invoiceId_offsetDays_key" ON "Reminder"("organisationId", "invoiceId", "offsetDays");

-- AddForeignKey
ALTER TABLE "CollectionCase" ADD CONSTRAINT "CollectionCase_organisationId_invoiceId_fkey" FOREIGN KEY ("organisationId", "invoiceId") REFERENCES "Invoice"("organisationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_organisationId_invoiceId_fkey" FOREIGN KEY ("organisationId", "invoiceId") REFERENCES "CollectionCase"("organisationId", "invoiceId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CollectionCase" ADD CHECK ("channel" IN ('EMAIL','WHATSAPP','PAUSED'));
ALTER TABLE "Reminder" ADD CHECK ("attempts" BETWEEN 0 AND 4),
  ADD CHECK ("status" IN ('QUEUED','RETRY','FAILED','SUPPRESSED','PREVIEWED','ESCALATED'));
