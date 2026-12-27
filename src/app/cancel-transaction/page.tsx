import Link from "next/link";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { BrandHeader, SectionTitle } from "@/components/ui";
import { LegalNoticeText, LegalSectionView } from "@/components/legal/legal-text";
import { LEGAL_DOCUMENTS } from "@/content/legal";
import { pickSections } from "@/lib/legal-documents";
import { getFlowProvider } from "@/lib/payments/flow";
import { getShiftsProvider } from "@/lib/shifts/gate";
import { CancelRequestForm } from "./cancel-request-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "ביטול עסקה", alternates: { canonical: "/cancel-transaction" } };

/**
 * "ביטול עסקה": עמוד ציבורי (גם ללא התחברות) למסירת הודעת ביטול. למשתמש מחובר מוצגים גם מנגנוני הביטול הקיימים באתר.
 * אין כאן לוגיקת ביטול או החזר חדשה: הטופס רק מוסר את הבקשה להנהלה.
 */
export default async function CancelTransactionPage() {
  const session = await auth().catch(() => null);
  const user =
    session?.user?.id && session.user.role !== "ADMIN"
      ? await prisma.user.findUnique({ where: { id: session.user.id }, select: { firstName: true, lastName: true, name: true, phone: true, email: true } })
      : null;
  const channels = pickSections(LEGAL_DOCUMENTS.cancellation.doc, ["9"]);

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <BrandHeader eyebrow="ביטולים" title="ביטול עסקה" />

      <p className="text-stone-600 leading-relaxed">
        <LegalNoticeText notice="cancellationIntro" />
      </p>

      {user ? (
        <section className="card p-5 sm:p-6 space-y-3" data-testid="cancel-existing-options">
          <SectionTitle>ביטול ישיר מהחשבון</SectionTitle>
          <ul className="flex flex-wrap gap-2">
            <li>
              <Link href="/booking/my" className="btn btn-secondary btn-sm">ביטול הזמנת חדר (ההזמנות שלי)</Link>
            </li>
            {getFlowProvider() && (
              <li>
                <Link href="/profile/hours" className="btn btn-secondary btn-sm">בקשת ביטול כרטיסייה</Link>
              </li>
            )}
            {getShiftsProvider() && (
              <li>
                <Link href="/profile/shifts" className="btn btn-secondary btn-sm">בקשת ביטול מסלול משמרות</Link>
              </li>
            )}
          </ul>
        </section>
      ) : (
        <p className="text-sm text-stone-500">
          לקוחות רשומים יכולים גם לבטל הזמנה ישירות מהחשבון:{" "}
          <Link href="/login?callbackUrl=/booking/my" className="text-brand-700 font-semibold hover:underline">
            התחברות להזמנות שלי
          </Link>
        </p>
      )}

      <section className="card p-5 sm:p-8">
        <SectionTitle>טופס בקשת ביטול</SectionTitle>
        <CancelRequestForm
          defaults={{
            name: user ? [user.firstName, user.lastName].filter(Boolean).join(" ") || user.name : "",
            phone: user?.phone ?? "",
            email: user?.email ?? "",
          }}
        />
      </section>

      {channels.length > 0 && (
        <section className="card p-5 sm:p-8 text-stone-700 leading-relaxed">
          <p className="text-xs text-stone-400 mb-2">{LEGAL_DOCUMENTS.cancellation.doc.title}</p>
          {channels.map((s) => (
            <LegalSectionView key={s.id} section={s} />
          ))}
        </section>
      )}
    </div>
  );
}
