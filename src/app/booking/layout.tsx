import type { Metadata } from "next";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getMissingBookingDetails, splitMissingForClient } from "@/lib/profile";
import { PendingApprovalProvider, SignedOutProvider } from "./pending-approval";

export const metadata: Metadata = { title: "הזמנת קליניקה", alternates: { canonical: "/booking" } };

export default async function Layout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  // הסטטוס נקרא ממסד הנתונים: ה-session (JWT) עלול להיות ישן אחרי אישור של מנהל
  const user = session?.user ? await prisma.user.findUnique({ where: { id: session.user.id } }) : null;
  const pending =
    user?.role === "CLIENT" && user.status === "PENDING"
      ? { missingDetails: splitMissingForClient(getMissingBookingDetails(user)).clientMissing.length > 0 }
      : null;

  return (
    <SignedOutProvider value={!session?.user}>
      <PendingApprovalProvider value={pending}>{children}</PendingApprovalProvider>
    </SignedOutProvider>
  );
}
