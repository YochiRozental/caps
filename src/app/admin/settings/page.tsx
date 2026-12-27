import { PageHeader } from "@/components/ui";
import { EntryCodeSettings } from "@/components/admin/entry-code-settings";
import { assertAdminPage } from "@/lib/require-admin";

export const dynamic = "force-dynamic";

/** הקוד נטען בדפדפן מנתיב למנהל בלבד, ואינו מוטמע ב-HTML של העמוד */
export default async function AdminSettingsPage() {
  await assertAdminPage();
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="תפעול" title="הגדרות מערכת" subtitle="קוד הכניסה לקפסולה" />
      <EntryCodeSettings />
    </div>
  );
}
