-- CreateEnum
CREATE TYPE "CallDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "CallOutcome" AS ENUM ('ACTIVE', 'SELF_SERVICE', 'ANSWERED', 'NO_ANSWER', 'BUSY', 'REJECTED', 'ABANDONED', 'VOICEMAIL', 'ERROR', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "CallHandling" AS ENUM ('NONE', 'PENDING', 'IN_PROGRESS', 'DONE');

-- CreateEnum
CREATE TYPE "CallUserMatch" AS ENUM ('MATCHED', 'UNREGISTERED', 'AMBIGUOUS', 'NO_NUMBER');

-- CreateTable
CREATE TABLE "CallLog" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerCallId" TEXT NOT NULL,
    "direction" "CallDirection" NOT NULL DEFAULT 'INBOUND',
    "callerPhone" TEXT,
    "callerLast9" TEXT,
    "dialedNumber" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "durationSec" INTEGER,
    "outcome" "CallOutcome" NOT NULL DEFAULT 'ACTIVE',
    "agentRequested" BOOLEAN NOT NULL DEFAULT false,
    "waitSec" INTEGER,
    "talkSec" INTEGER,
    "agentName" TEXT,
    "agentPhone" TEXT,
    "topics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "recordingRef" TEXT,
    "userId" TEXT,
    "userMatch" "CallUserMatch" NOT NULL DEFAULT 'NO_NUMBER',
    "handling" "CallHandling" NOT NULL DEFAULT 'NONE',
    "handlingManual" BOOLEAN NOT NULL DEFAULT false,
    "handledById" TEXT,
    "handledByName" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CallLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CallEvent" (
    "id" TEXT NOT NULL,
    "callId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "data" JSONB,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CallEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CallNote" (
    "id" TEXT NOT NULL,
    "callId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "text" TEXT,
    "fromStatus" "CallHandling",
    "toStatus" "CallHandling",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CallNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CallLog_startedAt_idx" ON "CallLog"("startedAt");

-- CreateIndex
CREATE INDEX "CallLog_userId_startedAt_idx" ON "CallLog"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "CallLog_callerLast9_idx" ON "CallLog"("callerLast9");

-- CreateIndex
CREATE INDEX "CallLog_handling_startedAt_idx" ON "CallLog"("handling", "startedAt");

-- CreateIndex
CREATE INDEX "CallLog_outcome_startedAt_idx" ON "CallLog"("outcome", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CallLog_provider_providerCallId_key" ON "CallLog"("provider", "providerCallId");

-- CreateIndex
CREATE UNIQUE INDEX "CallEvent_callId_dedupeKey_key" ON "CallEvent"("callId", "dedupeKey");

-- CreateIndex
CREATE INDEX "CallNote_callId_createdAt_idx" ON "CallNote"("callId", "createdAt");

-- AddForeignKey
ALTER TABLE "CallLog" ADD CONSTRAINT "CallLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallEvent" ADD CONSTRAINT "CallEvent_callId_fkey" FOREIGN KEY ("callId") REFERENCES "CallLog"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallNote" ADD CONSTRAINT "CallNote_callId_fkey" FOREIGN KEY ("callId") REFERENCES "CallLog"("id") ON DELETE CASCADE ON UPDATE CASCADE;

