import { NextResponse } from "next/server";
import { messageBody } from "@/lib/booking-messages";
import { prisma } from "@/lib/prisma";
import { CONFLICTING_ROOM_KEYS } from "@/lib/rooms";
import { blockingAppointmentWhere, ownHoldWhere } from "@/lib/booking";
import { auth } from "@/auth";
import type { RoomKey } from "@/generated/prisma/client";

export async function GET(request: Request) {
  // זמינות החדרים ציבורית (ללא פרטי משתמשים), כדי שמבקרים יוכלו לראות שעות פנויות לפני התחברות
  const { searchParams } = new URL(request.url);
  const date = searchParams.get("date");
  const roomKey = searchParams.get("roomKey") as RoomKey | null;

  // בלי roomKey: תפוסת כל הקליניקות באותו יום (מסך ההזמנה בודק כך משכים בכל החדרים בבקשה אחת)
  if (!date || (roomKey !== null && !CONFLICTING_ROOM_KEYS[roomKey])) {
    return NextResponse.json(messageBody("BAD_REQUEST"), { status: 400 });
  }

  const dayStart = new Date(`${date}T00:00:00`);
  const dayEnd = new Date(`${date}T23:59:59`);

  // השמירה הזמנית של המשתמש המחובר אינה תפוסה עבורו (לאחרים היא כן)
  const userId = (await auth())?.user?.id;
  const now = new Date();

  const appointments = await prisma.appointment.findMany({
    where: {
      ...blockingAppointmentWhere(now),
      NOT: userId ? ownHoldWhere(userId, now) : undefined,
      room: roomKey ? { key: { in: CONFLICTING_ROOM_KEYS[roomKey] } } : undefined,
      startTime: { lte: dayEnd },
      endTime: { gte: dayStart },
    },
    select: { startTime: true, endTime: true, room: { select: { key: true, name: true } } },
    orderBy: { startTime: "asc" },
  });

  return NextResponse.json(appointments);
}
