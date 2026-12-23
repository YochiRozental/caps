import { PageHeader } from "@/components/ui";
import { CardsManager } from "@/components/admin/cards-manager";
import { assertAdminPage } from "@/lib/require-admin";
import { getFinanceProvider } from "@/lib/finance/gate";

export const dynamic = "force-dynamic";

export default async function AdminCardsPage() {
  await assertAdminPage();
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="תפעול" title="ניהול כרטיסיות" subtitle="כל הכרטיסיות של כל הלקוחות: פעילות, שנוצלו, שפגו ושבוטלו" />
      <CardsManager financeEnabled={getFinanceProvider() !== null} />
    </div>
  );
}
