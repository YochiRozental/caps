-- מחיר שעה פרטני לחדר. תוספת בלבד: טבלה ריקה, ולכן המחירים הקיימים ממשיכים לחול עד שמנהל מגדיר מחיר לחדר.
CREATE TABLE "RoomPrice" (
    "id" TEXT NOT NULL,
    "roomKey" "RoomKey" NOT NULL,
    "hourlyAgorot" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RoomPrice_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RoomPrice_positive" CHECK ("hourlyAgorot" > 0)
);
CREATE UNIQUE INDEX "RoomPrice_roomKey_key" ON "RoomPrice"("roomKey");
