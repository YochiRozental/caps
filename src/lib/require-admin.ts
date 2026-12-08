import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";

/**
 * מנהל מחובר. התפקיד והסטטוס נבדקים מול המסד בכל קריאה (לא מול ה-JWT): מנהל שהורד מתפקידו או נחסם מאבד גישה מיד,
 * גם אם עוגיית ה-Session הישנה עדיין בידיו.
 */
export async function requireAdmin() {
  const session = await auth();
  if (!session?.user?.id) return null;
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true, status: true } });
  if (!user || user.role !== "ADMIN" || user.status === "BLOCKED") return null;
  return session;
}

/** שער לעמודי ניהול בצד שרת: בדיקה מול המסד (לא רק ה-middleware, שמסתמך על ה-JWT). לא מנהל = הפניה */
export async function assertAdminPage(): Promise<void> {
  const { redirect } = await import("next/navigation");
  if (await requireAdmin()) return;
  redirect((await auth())?.user ? "/booking" : "/login");
}
