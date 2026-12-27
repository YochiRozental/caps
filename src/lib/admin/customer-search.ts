import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { unverifiedNewUserWhere } from "@/lib/unverified-signup";

/**
 * רשימת הלקוחות לשדה בחירת הלקוח בניהול. הזכאות לפי הפעולה (השרת אוכף אותה שוב בכל פעולה):
 *  ORDER    - הזמנה, כרטיסייה או משמרת: לקוח מאושר בלבד
 *  TRANSFER - יעד להעברת יתרת שעות: כל לקוח
 */
export type CustomerScope = "ORDER" | "TRANSFER";

export async function listSelectableCustomers({ q = "", scope }: { q?: string; scope: CustomerScope }) {
  const text = q.trim();
  const where: Prisma.UserWhereInput[] = [{ role: "CLIENT", NOT: unverifiedNewUserWhere }];
  if (scope === "ORDER") where.push({ status: "APPROVED" });
  if (text) {
    const contains = { contains: text, mode: "insensitive" as const };
    const match: Prisma.UserWhereInput[] = [{ name: contains }, { firstName: contains }, { lastName: contains }, { email: contains }, { phone: contains }, { idNumber: contains }];
    // טלפון ות"ז שמורים כספרות בלבד: גם הקלדה עם מקפים או רווחים נמצאת
    const digits = /^[\d\s-]+$/.test(text) ? text.replace(/\D/g, "") : "";
    if (digits && digits !== text) match.push({ phone: { contains: digits } }, { idNumber: { contains: digits } });
    where.push({ OR: match });
  }
  // תעודת הזהות משמשת לחיפוש בלבד ואינה מוחזרת לדפדפן
  const rows = await prisma.user.findMany({ where: { AND: where }, select: { id: true, name: true, email: true, phone: true, status: true } });
  return rows.sort((a, b) => a.name.localeCompare(b.name, "he"));
}
