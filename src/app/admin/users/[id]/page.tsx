import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import { PageHeader } from "@/components/ui";
import { UserCardTabs } from "@/components/admin/calls/user-card-tabs";
import { UserCard } from "@/components/user-card";
import { UserActions } from "./user-actions";
import { UserDetails } from "./user-details";
import { recordingsAvailable } from "@/lib/yemot-recording";
import { getFinanceProvider } from "@/lib/finance/gate";
import { NAME_PENDING } from "@/lib/name-pending";
import { CustomerSections } from "@/components/admin/customer-sections";
import { ShiftWindowsProvider } from "@/components/shifts/windows-provider";
import { getShiftsProvider } from "@/lib/shifts/gate";
import { listShiftWindows } from "@/lib/shifts/windows-db";

export default async function AdminUserCardPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdmin();
  if (!session) notFound();

  const { id } = await params;
  const user = await prisma.user.findUnique({
    where: { id },
    include: {
      lineInquiries: { where: { kind: "REGISTRATION_NAME" }, orderBy: [{ createdAt: "asc" }, { detail: "desc" }], select: { id: true, detail: true, recordingPath: true } },
    },
  });
  if (!user) notFound();
  // הקלטות שם מההרשמה בטלפון, לפי השדה שהן שייכות אליו. בלי הקלטות אין אזור הקלטות
  const recording = (detail: string) => {
    const row = user.lineInquiries.find((item) => item.detail === detail && item.recordingPath);
    return row?.recordingPath ? { id: row.id, path: row.recordingPath } : undefined;
  };

  const financeEnabled = getFinanceProvider() !== null;
  const shiftsEnabled = getShiftsProvider() !== null;
  const windows = shiftsEnabled ? await listShiftWindows() : [];

  return (
    <div className="space-y-10">
      <div>
      <PageHeader
        eyebrow="כרטיס משתמש"
        title={user.name}
        actions={
          <>
            {/* כרטיס כספי: מופיע רק כשהשער FINANCE_ADMIN_ENABLED פתוח */}
            {user.role === "CLIENT" && financeEnabled && (
              <Link href={`/admin/finance/customers/${user.id}`} className="btn btn-primary btn-sm">
                כרטיס כספי
              </Link>
            )}
            <Link href="/admin/users" className="btn btn-secondary btn-sm">
              חזרה לרשימה
            </Link>
          </>
        }
      />
      <UserCard
        showGender
        showHistory={false}
        user={{ ...user, appointments: [] }}
        details={
          user.role === "CLIENT" ? (
            <UserDetails
              id={user.id}
              signupPending={user.signupPending}
              firstName={user.firstName}
              lastName={user.lastName}
              phone={user.phone}
              idNumber={user.idNumber}
              email={user.email}
              gender={user.gender}
              joined={new Intl.DateTimeFormat("he-IL", { dateStyle: "medium", timeZone: "Asia/Jerusalem" }).format(user.createdAt)}
              firstNameRecording={recording("שם פרטי")}
              lastNameRecording={recording("שם משפחה")}
              recordingsAvailable={recordingsAvailable()}
            />
          ) : undefined
        }
        // eslint-disable-next-line react-hooks/purity -- server component, rendered once per request
        now={Date.now()}
        actions={<UserActions id={user.id} name={user.name} status={user.status} gender={user.gender} isSelf={user.id === session.user.id} namePending={user.name === NAME_PENDING} role={user.role} />}
      />
      </div>
      <UserCardTabs userId={user.id}>
      <ShiftWindowsProvider windows={windows}>
        {/* Suspense: רשימת המשמרות קוראת פרמטרים מהכתובת */}
        <Suspense>
          <CustomerSections
            key={`${user.id}:${user.status}`}
            customer={{ id: user.id, name: user.name, status: user.status }}
            financeEnabled={financeEnabled}
            shiftsEnabled={shiftsEnabled}
          />
        </Suspense>
      </ShiftWindowsProvider>
      </UserCardTabs>
    </div>
  );
}
