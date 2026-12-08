import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { AuthShell } from "@/components/ui";
import { VerifyEmailClient } from "./verify-email-client";

export const dynamic = "force-dynamic";

/** אימות כתובת מייל למשתמש מחובר (למשל כניסה עם Google מכתובת שאינה Gmail/Workspace, ש-Google אינה מהווה לגביה הוכחת בעלות) */
export default async function VerifyEmailPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=/verify-email");
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { email: true, emailVerifiedAt: true } });
  if (!user) redirect("/login");
  if (!user.email || user.emailVerifiedAt) redirect("/booking");
  return (
    <AuthShell title="אימות כתובת המייל" subtitle="לפני המשך השימוש יש לאמת את כתובת המייל (פעם אחת בלבד).">
      <VerifyEmailClient email={user.email} />
    </AuthShell>
  );
}
