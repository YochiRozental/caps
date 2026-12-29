import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { CallsScreen } from "@/components/admin/calls/calls-screen";

export const metadata: Metadata = { title: "יומן שיחות" };

export default function AdminCallsPage() {
  return (
    <div className="admin-wide">
      <PageHeader eyebrow="ניהול" title="יומן שיחות" subtitle="שיחות נכנסות למספר הקפסולה" />
      <CallsScreen />
    </div>
  );
}
