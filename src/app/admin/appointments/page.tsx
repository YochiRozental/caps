import { PageHeader } from "@/components/ui";
import { BookingsScreen } from "@/components/admin/bookings-screen";
import { assertAdminPage } from "@/lib/require-admin";
import { getFinanceProvider } from "@/lib/finance/gate";
import { getShiftsProvider } from "@/lib/shifts/gate";

export const dynamic = "force-dynamic";

export default async function AdminAppointmentsPage() {
  await assertAdminPage();
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="תפעול" title="ניהול הזמנות" subtitle="כל ההזמנות של כל הלקוחות: עתידיות, היסטוריות ומבוטלות" />
      <BookingsScreen financeEnabled={getFinanceProvider() !== null} shiftsEnabled={getShiftsProvider() !== null} />
    </div>
  );
}
