import { PageHeader } from "@/components/ui";
import { PromotionsManager } from "@/components/admin/promotions-manager";
import { assertAdminPage } from "@/lib/require-admin";

export const dynamic = "force-dynamic";

export default async function AdminPromotionsPage() {
  await assertAdminPage();
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="תפעול" title="ניהול מבצעים" subtitle="הנחות, תנאי זכאות והמלל שמוצג ללקוחות" />
      <PromotionsManager />
    </div>
  );
}
