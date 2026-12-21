import type { Metadata } from "next";
import Link from "next/link";
import { auth } from "@/auth";
import { Alert } from "@/components/ui";
import { prisma } from "@/lib/prisma";
import { getMissingBookingDetails, splitMissingForClient } from "@/lib/profile";

export const metadata: Metadata = { title: "הזמנת קליניקה", alternates: { canonical: "/booking" } };

export default async function Layout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  // הסטטוס נקרא ממסד הנתונים: ה-session (JWT) עלול להיות ישן אחרי אישור של מנהל
  const user = session?.user ? await prisma.user.findUnique({ where: { id: session.user.id } }) : null;
  const pending = user?.role === "CLIENT" && user.status === "PENDING" ? user : null;
  const missingDetails = pending ? splitMissingForClient(getMissingBookingDetails(pending)).clientMissing.length > 0 : false;

  return (
    <>
      {pending && (
        <div className="mb-6" data-testid="pending-approval-banner">
          <Alert variant="soft" tone="warning">
            <strong className="block">החשבון שלך ממתין לאישור מנהל, ולכן עדיין אי אפשר להזמין תורים.</strong>
            {missingDetails ? (
              <>
                כדי שנוכל לאשר אותו, יש{" "}
                <Link href="/complete-profile?next=%2Fbooking" className="underline font-semibold">
                  להשלים את פרטי החשבון
                </Link>
                .
              </>
            ) : (
              "נעדכן אותך ברגע שהחשבון יאושר."
            )}
          </Alert>
        </div>
      )}
      {children}
    </>
  );
}
