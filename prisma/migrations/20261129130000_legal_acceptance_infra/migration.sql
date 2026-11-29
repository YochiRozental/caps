-- תשתית לתיעוד אישורי מסמכים משפטיים (תוספת בלבד, לא הרסנית). אין גרסה מפורסמת ואין חובת אישור.
CREATE TABLE "LegalDocumentVersion" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "contentUrl" TEXT,
    "contentHash" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LegalDocumentVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LegalDocumentVersion_kind_version_key" ON "LegalDocumentVersion"("kind", "version");
CREATE INDEX "LegalDocumentVersion_kind_publishedAt_idx" ON "LegalDocumentVersion"("kind", "publishedAt");

CREATE TABLE "LegalAcceptance" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "documentVersionId" TEXT NOT NULL,
    "context" TEXT NOT NULL,
    "method" TEXT,
    "paymentId" TEXT,
    "appointmentId" TEXT,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LegalAcceptance_pkey" PRIMARY KEY ("id")
);
-- אישור רכישה ייחודי לתשלום; לאישור הרשמה (paymentId = NULL) הכפילות נמנעת בקוד (recordLegalAcceptance)
CREATE UNIQUE INDEX "LegalAcceptance_userId_documentVersionId_context_paymentId_key" ON "LegalAcceptance"("userId", "documentVersionId", "context", "paymentId");
CREATE INDEX "LegalAcceptance_userId_acceptedAt_idx" ON "LegalAcceptance"("userId", "acceptedAt");
ALTER TABLE "LegalAcceptance" ADD CONSTRAINT "LegalAcceptance_documentVersionId_fkey" FOREIGN KEY ("documentVersionId") REFERENCES "LegalDocumentVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
