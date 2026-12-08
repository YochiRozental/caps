import type { ReactNode } from "react";
import { assertAdminPage } from "@/lib/require-admin";

export const dynamic = "force-dynamic";

/** כל אזור הניהול: התפקיד נבדק מול המסד בכל טעינה (ה-middleware מסתמך על ה-JWT ועלול לפגר אחרי הסרת הרשאה) */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  await assertAdminPage();
  return <>{children}</>;
}
