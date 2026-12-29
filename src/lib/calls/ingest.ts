import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { last9Digits } from "@/ivr/phone";
import { normalizeCallerPhone } from "@/ivr/identify";
import { cleanData, summarizeCall, type CallEventInput } from "@/lib/calls/summary";

export type CallInput = {
  provider: string;
  providerCallId: string;
  direction?: "INBOUND" | "OUTBOUND";
  callerPhone?: string | null;
  dialedNumber?: string | null;
  events: CallEventInput[];
};

/** שיוך לפי 9 הספרות האחרונות. משתמש אחד בדיוק = שיוך, יותר מאחד = לא משייכים */
export async function matchUser(db: PrismaClient | Prisma.TransactionClient, last9: string | null) {
  if (!last9) return { userId: null, userMatch: "NO_NUMBER" as const };
  // הטלפון במסד עשוי להכיל מקפים או רווחים, ולכן משווים אחרי ניקוי
  const users = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM "User" WHERE right(regexp_replace(phone, '[^0-9]', '', 'g'), 9) = ${last9} LIMIT 2`;
  if (users.length === 1) return { userId: users[0].id, userMatch: "MATCHED" as const };
  return { userId: null, userMatch: users.length ? ("AMBIGUOUS" as const) : ("UNREGISTERED" as const) };
}

/**
 * קליטה אידמפוטנטית: אותה שיחה ואותם אירועים אפשר לקלוט שוב ושוב, גם במקביל, בלי כפילויות.
 * נעילת השורה מסדרת קליטות מקבילות של אותה שיחה, והסיכום מחושב מחדש מכל האירועים השמורים.
 */
export async function ingestCall(db: PrismaClient, input: CallInput): Promise<string> {
  if (!input.providerCallId || input.events.length === 0) throw new Error("call without id or events");
  // מספר שאינו ישראלי תקין (למשל קידומת מיוחדת) נשמר כספרות, ולא מוצג כחסוי
  const digits = input.callerPhone?.trim() ?? "";
  const phone = normalizeCallerPhone(digits) ?? (/^\d{7,15}$/.test(digits) ? digits : null);
  const key = { provider_providerCallId: { provider: input.provider, providerCallId: input.providerCallId } };

  // createMany עם skipDuplicates = ON CONFLICT DO NOTHING: מרוץ על יצירת השיחה לא נכשל
  await db.callLog.createMany({
    data: [{ provider: input.provider, providerCallId: input.providerCallId, direction: input.direction ?? "INBOUND", startedAt: input.events[0].occurredAt }],
    skipDuplicates: true,
  });

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CallLog" WHERE provider = ${input.provider} AND "providerCallId" = ${input.providerCallId} FOR UPDATE`;
    const call = await tx.callLog.findUniqueOrThrow({ where: key });
    // אירוע קיים מתעדכן (למשל תוצאת חיוג שהגיעה באיחור), ואף פעם לא נוצר פעמיים
    for (const e of input.events) {
      const dedupeKey = `${e.source}:${e.type}:${e.key ?? e.occurredAt.toISOString()}`;
      const data = cleanData(e.data);
      // יומן ניתוב שהתקצר לא מוריד שיחה שכבר ידועה במלואה
      const existing = data.complete === false ? await tx.callEvent.findUnique({ where: { callId_dedupeKey: { callId: call.id, dedupeKey } }, select: { data: true } }) : null;
      if ((existing?.data as { complete?: boolean } | null)?.complete) continue;
      await tx.callEvent.upsert({
        where: { callId_dedupeKey: { callId: call.id, dedupeKey } },
        create: { callId: call.id, source: e.source, type: e.type, occurredAt: e.occurredAt, data, dedupeKey },
        update: e.source === "yemot" ? { data } : {},
      });
    }
    // דוח שנקרא באמצע שיחה מדווח ניתוק בסוף המקטע שכבר הסתיים. הניתוק העדכני מחליף אותו
    const hangups = input.events.filter((e) => e.source === "yemot" && e.type === "HANGUP").map((e) => `yemot:HANGUP:${e.key ?? e.occurredAt.toISOString()}`);
    if (hangups.length) await tx.callEvent.deleteMany({ where: { callId: call.id, source: "yemot", type: "HANGUP", dedupeKey: { notIn: hangups } } });
    const events = await tx.callEvent.findMany({ where: { callId: call.id } });
    const { handling, ...summary } = summarizeCall(events);
    const callerPhone = call.callerPhone ?? phone;
    const callerLast9 = callerPhone ? last9Digits(callerPhone) : null;
    await tx.callLog.update({
      where: { id: call.id },
      data: {
        ...summary,
        callerPhone,
        callerLast9,
        dialedNumber: call.dialedNumber ?? (input.dialedNumber?.slice(0, 30) || null),
        ...(call.userId ? {} : await matchUser(tx, callerLast9)),
        ...(call.handlingManual ? {} : { handling }),
      },
    });
    return call.id;
  });
}

/** אירוע שהמקור משייך עכשיו לשיחה אחרת (למשל הודעה קולית) מוסר מהשיחה הקודמת, והסיכום שלה מחושב מחדש */
export async function detachMovedEvents(db: PrismaClient, provider: string, owners: { providerCallId: string; dedupeKey: string }[]) {
  for (const { providerCallId, dedupeKey } of owners) {
    const stale = await db.callEvent.findMany({ where: { dedupeKey, call: { provider, providerCallId: { not: providerCallId } } }, select: { id: true, callId: true } });
    for (const { id, callId } of stale) {
      await db.$transaction(async (tx) => {
        await tx.callEvent.delete({ where: { id } });
        const call = await tx.callLog.findUniqueOrThrow({ where: { id: callId }, select: { handlingManual: true } });
        const { handling, ...summary } = summarizeCall(await tx.callEvent.findMany({ where: { callId } }));
        await tx.callLog.update({ where: { id: callId }, data: { ...summary, ...(call.handlingManual ? {} : { handling }) } });
      });
    }
  }
}

/** שיחה שנשארה "פעילה" זמן רב בלי אירוע ניתוק: התוצאה לא ידועה */
export async function expireStaleCalls(db: PrismaClient, now = new Date()) {
  await db.callLog.updateMany({ where: { outcome: "ACTIVE", updatedAt: { lt: new Date(now.getTime() - 6 * 3600_000) } }, data: { outcome: "UNKNOWN" } });
}

/** לקוח שנרשם אחרי שהתקשר: שיוך השיחות הקודמות שלו, רק כשהמספר שייך למשתמש אחד */
export async function relinkUser(db: PrismaClient, userId: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { phone: true } });
  const last9 = user?.phone ? last9Digits(user.phone) : null;
  if (!last9) return;
  const match = await matchUser(db, last9);
  if (match.userId !== userId) return;
  await db.callLog.updateMany({ where: { callerLast9: last9, userMatch: "UNREGISTERED" }, data: match });
}
