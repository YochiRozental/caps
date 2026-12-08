-- AlterTable: תוספת בלבד (expand). הקוד הקודם ממשיך לעבוד על הסכמה המורחבת.
ALTER TABLE "User" ADD COLUMN "emailVerifiedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "signupPending" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "EmailVerification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "invalidatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailVerification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailVerification_userId_createdAt_idx" ON "EmailVerification"("userId", "createdAt");
CREATE INDEX "EmailVerification_email_idx" ON "EmailVerification"("email");

-- AddForeignKey
ALTER TABLE "EmailVerification" ADD CONSTRAINT "EmailVerification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- הוכחה קיימת בלבד (לא סימון גורף): משתמש שנרשם ב-Google עם כתובת Gmail/googlemail, והכתובת במערכת זהה לכתובת שדווחה ע"י Google.
-- ל-Gmail ההצהרה email_verified של Google מהווה הוכחת בעלות. כל שאר המשתמשים הוותיקים יאומתו פעם אחת בהתחברות הבאה.
UPDATE "User" u
SET "emailVerifiedAt" = o."createdAt"
FROM "OAuthAccount" o
WHERE o."userId" = u."id"
  AND o."provider" = 'google'
  AND u."email" IS NOT NULL
  AND o."email" IS NOT NULL
  AND lower(o."email") = lower(u."email")
  AND lower(u."email") ~ '@(gmail|googlemail)\.com$'
  AND u."emailVerifiedAt" IS NULL;
