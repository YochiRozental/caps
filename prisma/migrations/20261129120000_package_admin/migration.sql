-- ניהול כרטיסיות (תוספת בלבד, לא הרסנית): הארכה/העברה/הפעלה ידנית, snapshot מחיר שעה ברכישה, ותיעוד החזר ידני ב-Grow
ALTER TABLE "HoursPackage" ADD COLUMN "regularHourlyAgorotAtPurchase" INTEGER,
ADD COLUMN "transferredFromPackageId" TEXT;
CREATE INDEX "HoursPackage_transferredFromPackageId_idx" ON "HoursPackage"("transferredFromPackageId");

ALTER TABLE "Payment" ADD COLUMN "manualMethod" TEXT,
ADD COLUMN "manualPaidOn" TEXT,
ADD COLUMN "manualReference" TEXT,
ADD COLUMN "manualRecordedById" TEXT;

CREATE TABLE "PackageAdjustment" (
    "id" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "previousExpiresAt" TIMESTAMP(3),
    "newExpiresAt" TIMESTAMP(3),
    "minutes" INTEGER,
    "counterpartPackageId" TEXT,
    "counterpartUserId" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PackageAdjustment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PackageAdjustment_idempotencyKey_key" ON "PackageAdjustment"("idempotencyKey");
CREATE INDEX "PackageAdjustment_packageId_createdAt_idx" ON "PackageAdjustment"("packageId", "createdAt");
ALTER TABLE "PackageAdjustment" ADD CONSTRAINT "PackageAdjustment_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "HoursPackage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ManualRefundRecord" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "amountAgorot" INTEGER NOT NULL,
    "refundedOn" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ManualRefundRecord_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ManualRefundRecord_refundId_key" ON "ManualRefundRecord"("refundId");
