import type { PrismaClient } from "@/generated/prisma/client";
import { ingestCall } from "@/lib/calls/ingest";

export type IvrCallEvent = { type: "start" | "hangup"; callId: string; phone?: string; did?: string; extension?: string };

/** כמה כתיבות יומן ממתינות מותרות. מעבר לזה מוותרים על תיעוד כדי לא להכביד על הקו */
const MAX_PENDING = 50;

/**
 * תיעוד אירועי שרת ה-IVR. לא חוסם את השיחה ולעולם לא זורק: תקלה ביומן לא משפיעה על הקו.
 * לכל שיחה הכתיבות נעשות לפי הסדר, כך שניתוק לא נקלט לפני תחילת השיחה.
 */
export function createIvrCallRecorder(db: PrismaClient) {
  const chains = new Map<string, Promise<void>>();
  let pending = 0;
  return function record(event: IvrCallEvent): Promise<void> {
    if (!event.callId || pending >= MAX_PENDING) return Promise.resolve();
    const occurredAt = new Date();
    pending++;
    const next = (chains.get(event.callId) ?? Promise.resolve()).then(async () => {
      try {
        await ingestCall(db, {
          provider: "yemot",
          providerCallId: event.callId,
          callerPhone: event.phone,
          dialedNumber: event.did,
          events: [{ source: "ivr", type: event.type === "start" ? "CALL_START" : "HANGUP", occurredAt, key: "once", data: { extension: event.extension } }],
        });
      } catch {
        console.error(`[ivr] call log write failed for call ${event.callId}`);
      } finally {
        pending--;
        if (chains.get(event.callId) === next) chains.delete(event.callId);
      }
    });
    chains.set(event.callId, next);
    return next;
  };
}
