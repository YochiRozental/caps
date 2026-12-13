-- פניות מהקו הטלפוני. תוספת בלבד: טבלה חדשה, בלי שינוי בטבלאות קיימות
CREATE TABLE "LineInquiry" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "userId" TEXT,
    "appointmentId" TEXT,
    "callerPhone" TEXT,
    "callbackPhone" TEXT,
    "detail" TEXT,
    "recordingPath" TEXT,
    "handledById" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LineInquiry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LineInquiry_reference_key" ON "LineInquiry"("reference");
CREATE INDEX "LineInquiry_status_createdAt_idx" ON "LineInquiry"("status", "createdAt");
CREATE INDEX "LineInquiry_callerPhone_createdAt_idx" ON "LineInquiry"("callerPhone", "createdAt");
CREATE INDEX "LineInquiry_appointmentId_idx" ON "LineInquiry"("appointmentId");

ALTER TABLE "LineInquiry" ADD CONSTRAINT "LineInquiry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
