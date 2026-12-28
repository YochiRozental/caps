-- קוד הכניסה לקפסולה: הגדרת מערכת, הרשאות חשיפה חד-פעמיות, ומועד האישור של הזמנה ומשמרת

CREATE TABLE "SystemSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SystemSetting_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "EntryCodeGrant" (
    "id" TEXT NOT NULL,
    "orderKind" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "viewerId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "sendCount" INTEGER NOT NULL DEFAULT 0,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastSentAt" TIMESTAMP(3),
    "sendingAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EntryCodeGrant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EntryCodeGrant_orderKind_orderId_audience_key" ON "EntryCodeGrant"("orderKind", "orderId", "audience");

ALTER TABLE "Appointment" ADD COLUMN "confirmedAt" TIMESTAMP(3);
ALTER TABLE "Shift" ADD COLUMN "activatedAt" TIMESTAMP(3);

-- מועד האישור נקבע במסד, כך שכל מסלול אישור (קיים או עתידי) מכוסה. שורות קיימות נשארות NULL: להזמנות ישנות אין חשיפת קוד.
-- העמודות הן timestamp ללא אזור זמן ו-Prisma שומר בהן UTC
CREATE FUNCTION set_appointment_confirmed_at() RETURNS trigger AS $$
BEGIN
  IF NEW."status" = 'CONFIRMED' THEN
    IF TG_OP = 'INSERT' THEN
      NEW."confirmedAt" := timezone('UTC', clock_timestamp());
    ELSIF OLD."status" <> 'CONFIRMED' THEN
      NEW."confirmedAt" := timezone('UTC', clock_timestamp());
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Appointment_confirmedAt" BEFORE INSERT OR UPDATE OF "status" ON "Appointment"
FOR EACH ROW EXECUTE FUNCTION set_appointment_confirmed_at();

-- משמרת "מושלמת" כשהיא נפתחת פעילה, או עוברת מהמתנה (או משחרור עקב פקיעה) לפעילה. חידוש פעילות אחרי השעיה אינו הזמנה חדשה
CREATE FUNCTION set_shift_activated_at() RETURNS trigger AS $$
BEGIN
  IF NEW."status" = 'ACTIVE' THEN
    IF TG_OP = 'INSERT' THEN
      NEW."activatedAt" := timezone('UTC', clock_timestamp());
    ELSIF OLD."status" IN ('PENDING', 'CANCELLED') THEN
      NEW."activatedAt" := timezone('UTC', clock_timestamp());
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Shift_activatedAt" BEFORE INSERT OR UPDATE OF "status" ON "Shift"
FOR EACH ROW EXECUTE FUNCTION set_shift_activated_at();
