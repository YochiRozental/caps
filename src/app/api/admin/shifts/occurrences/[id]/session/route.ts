import { NextResponse } from "next/server";
import { cancelSessionByCapsule, recordSessionAttendance, scheduleReplacementSession } from "@/lib/shifts/sessions12";
import { gateProvider, mutationGuard, notFound, readJson, requireAdminUser, shiftErrorResponse, str } from "@/lib/shifts/http";
import { CONFLICTING_ROOM_KEYS } from "@/lib/rooms";
import type { RoomKey } from "@/generated/prisma/client";

/**
 * פעולות מנהל על מפגש במשמרת (מודל 12 המפגשים):
 *  - action "attendance": attendance = ATTENDED | ABSENT (נחשב כמנוצל) | ABSENT_EXCUSED (חריג מנהל, סיבה חובה, מתואם חלופי)
 *  - action "capsule-cancel": ביטול ע"י הקפסולה (סיבה חובה); המפגש אינו נחשב ומתואם חלופי
 *  - action "replacement": תיאום מפגש חלופי (חדר, התחלה, סיום) בבדיקת זמינות והתנגשויות
 * הרשאה נבדקת בשרת מול המסד, וכל פעולה נרשמת ביומן הביקורת. אין השפעה על תשלומים.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!gateProvider()) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const { id } = await params;
  const body = await readJson(request);
  const action = str(body?.action);
  try {
    if (action === "attendance") return NextResponse.json(await recordSessionAttendance({ occurrenceId: id, adminId: admin.user.id, attendance: body?.attendance, note: body?.note }));
    if (action === "capsule-cancel") return NextResponse.json(await cancelSessionByCapsule({ occurrenceId: id, adminId: admin.user.id, reason: body?.reason }));
    if (action === "replacement") {
      const roomKey = str(body?.roomKey) as RoomKey | undefined;
      const start = new Date(str(body?.startTime) ?? "");
      const end = new Date(str(body?.endTime) ?? "");
      if (!roomKey || !CONFLICTING_ROOM_KEYS[roomKey] || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return NextResponse.json({ error: "חסרים פרטי מפגש חלופי" }, { status: 400 });
      return NextResponse.json(await scheduleReplacementSession({ occurrenceId: id, adminId: admin.user.id, roomKey, startTime: start, endTime: end }), { status: 201 });
    }
    return NextResponse.json({ error: "פעולה לא תקינה" }, { status: 400 });
  } catch (err) {
    return shiftErrorResponse(err);
  }
}
