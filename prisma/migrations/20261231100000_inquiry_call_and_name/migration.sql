-- Additive only: the call a message was left in, and the recording of the caller's full name
ALTER TABLE "LineInquiry" ADD COLUMN "callId" TEXT,
ADD COLUMN "nameRecordingPath" TEXT;
