import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import { PageHeader } from "@/components/ui";
import { UserCard } from "@/components/user-card";
import { UserActions } from "./user-actions";
import { CustomerTools } from "./customer-tools";
import { getFinanceProvider } from "@/lib/finance/gate";
import { NAME_PENDING } from "@/lib/name-pending";

export default async function AdminUserCardPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdmin();
  if (!session) notFound();

  const { id } = await params;
  const user = await prisma.user.findUnique({
    where: { id },
    include: {
      appointments: {
        orderBy: { startTime: "desc" },
        include: { room: { select: { key: true, name: true } } },
      },
      lineInquiries: { where: { kind: "REGISTRATION_NAME" }, orderBy: [{ createdAt: "asc" }, { detail: "desc" }], select: { id: true, detail: true, recordingPath: true } },
    },
  });
  if (!user) notFound();
  const recordingsAvailable = !!process.env.YEMOT_API_TOKEN?.trim();

  return (
    <div>
      <PageHeader
        eyebrow="כרטיס משתמש"
        title={user.name}
        actions={
          <>
            {/* כרטיס כספי: מופיע רק כשהשער FINANCE_ADMIN_ENABLED פתוח */}
            {user.role === "CLIENT" && getFinanceProvider() && (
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
        user={user}
        // eslint-disable-next-line react-hooks/purity -- server component, rendered once per request
        now={Date.now()}
        actions={<UserActions id={user.id} name={user.name} status={user.status} gender={user.gender} isSelf={user.id === session.user.id} namePending={user.name === NAME_PENDING} />}
      />
      {user.lineInquiries.length > 0 && (
        <section className="card p-5 mt-6 flex flex-col gap-3">
          <h2 className="font-bold text-stone-900">הקלטות השם מההרשמה בטלפון</h2>
          {user.lineInquiries.map((recording) => (
            <div key={recording.id} className="flex flex-col gap-1 text-sm">
              <span>{recording.detail}</span>
              {recordingsAvailable ? (
                <audio controls preload="none" src={`/api/admin/inquiries/${recording.id}/recording`} />
              ) : (
                <span className="text-stone-500">
                  להאזנה כאן חסר חיבור לימות המשיח. הקובץ בימות: <span dir="ltr">{recording.recordingPath}</span>
                </span>
              )}
            </div>
          ))}
        </section>
      )}
      {user.role === "CLIENT" && (
        <CustomerTools
          id={user.id}
          signupPending={user.signupPending}
          firstName={user.firstName}
          lastName={user.lastName}
          phone={user.phone}
          idNumber={user.idNumber}
          email={user.email}
        />
      )}
    </div>
  );
}
