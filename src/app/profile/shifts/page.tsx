import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { PageHeader } from "@/components/ui";
import { ShiftsCenter } from "@/components/shifts/shifts-center";
import { getShiftsProvider } from "@/lib/shifts/gate";
import { ShiftWindowsProvider } from "@/components/shifts/windows-provider";
import { listShiftWindows } from "@/lib/shifts/windows-db";

// השער נקרא ממשתני סביבה בזמן ריצה: אסור להכין את העמוד מראש בזמן build
export const dynamic = "force-dynamic";

/** "המשמרות שלי". קיים רק כשהשער פתוח (SHIFTS_ENABLED + ספק תשלום תקף); אחרת 404. הנתונים נטענים מהשרת וממוקדים במשתמש */
export default async function ShiftsPage() {
  if (!getShiftsProvider()) notFound();
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=/profile/shifts");
  if (session.user.role === "ADMIN") redirect("/admin/shifts");
  if (session.user.mustChangePassword) redirect("/change-password");

  const windows = await listShiftWindows();
  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader eyebrow="האזור האישי" title="הססיות שלי" subtitle="ססיות של 12 מפגשים, רכישה ותשלום, ובקשות שינוי וביטול" />
      <ShiftWindowsProvider windows={windows}>
        <ShiftsCenter windows={windows} />
      </ShiftWindowsProvider>
    </div>
  );
}
