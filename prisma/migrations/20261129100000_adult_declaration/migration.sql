-- הצהרת גיל 18+ (תוספת בלבד, לא הרסנית): משתמשים קיימים נשארים עם null ואינם נחסמים בהתחברות
ALTER TABLE "User" ADD COLUMN "adultDeclaredAt" TIMESTAMP(3),
ADD COLUMN "adultDeclarationSource" TEXT;
