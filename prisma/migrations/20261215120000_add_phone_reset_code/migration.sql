-- איפוס סיסמה בצינתוק: קוד חד-פעמי (HMAC בלבד) וצינון אחרי האיפוס. תוספת בלבד
ALTER TABLE "User" ADD COLUMN "coolingOffUntil" TIMESTAMP(3);

CREATE TABLE "PhoneResetCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHmac" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "invalidatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PhoneResetCode_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PhoneResetCode_userId_createdAt_idx" ON "PhoneResetCode"("userId", "createdAt");

ALTER TABLE "PhoneResetCode" ADD CONSTRAINT "PhoneResetCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
