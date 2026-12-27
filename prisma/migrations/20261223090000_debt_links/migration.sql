-- תשלום דחוי על כרטיסייה ומשמרת, ותשלום חוב כתשלום רגיל. תוספת בלבד: עמודות ריקות ואינדקסים, בלי שינוי בנתונים קיימים
ALTER TABLE "Debt" ADD COLUMN "packageId" TEXT, ADD COLUMN "shiftId" TEXT;
ALTER TABLE "Payment" ADD COLUMN "debtId" TEXT;

CREATE UNIQUE INDEX "Debt_packageId_key" ON "Debt"("packageId");
CREATE UNIQUE INDEX "Debt_shiftId_key" ON "Debt"("shiftId");
CREATE INDEX "Payment_debtId_idx" ON "Payment"("debtId");
-- קישור אשראי פתוח אחד בלבד לכל חוב: אין שני תשלומים מקבילים על אותו חוב
CREATE UNIQUE INDEX "Payment_one_pending_per_debt" ON "Payment"("debtId") WHERE "purpose" = 'DEBT' AND "status" = 'PENDING';

ALTER TABLE "Debt" ADD CONSTRAINT "Debt_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "HoursPackage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Debt" ADD CONSTRAINT "Debt_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_debtId_fkey" FOREIGN KEY ("debtId") REFERENCES "Debt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
