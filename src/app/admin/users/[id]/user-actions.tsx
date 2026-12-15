"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Status = "PENDING" | "APPROVED" | "BLOCKED";

export function UserActions({
  id,
  name,
  status,
  isSelf,
  gender,
  namePending,
  role,
}: {
  id: string;
  name: string;
  status: Status;
  isSelf: boolean;
  gender: "MALE" | "FEMALE" | null;
  /** נרשם בטלפון: השם מוקלד באזור הפרטים מתוך ההקלטות ונשמר שם, ובלעדיו אין אישור */
  namePending: boolean;
  role: "ADMIN" | "CLIENT";
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // הפרטים (שם, מגדר) נערכים ונשמרים באזור הפרטים. אישור לקוח מחייב אותם שמורים, וגם השרת בודק זאת
  const genderMissing = role === "CLIENT" && !gender;
  const approvalBlocker = namePending ? "יש להשלים ולשמור שם פרטי ושם משפחה לפני האישור" : genderMissing ? "יש לבחור ולשמור מגדר לפני האישור" : "";

  async function setStatus(next: Status) {
    setBusy(true);
    const res = await fetch(`/api/admin/users/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: next }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      alert(data?.error ?? "שגיאה בעדכון הסטטוס");
    }
    setBusy(false);
    router.refresh();
  }

  async function remove() {
    if (
      !confirm(
        `למחוק את ${name}? יימחקו גם כל ההזמנות שלו/שלה. פעולה זו בלתי הפיכה.`,
      )
    )
      return;
    setBusy(true);
    const res = await fetch(`/api/admin/users/${id}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      alert(data?.error ?? "שגיאה במחיקת המשתמש");
      setBusy(false);
      return;
    }
    router.push("/admin/users");
    router.refresh();
  }

  return (
    <div className="flex flex-wrap gap-2 items-center">
      {status !== "APPROVED" && (
        <button
          onClick={() => setStatus("APPROVED")}
          disabled={busy || approvalBlocker !== ""}
          className="btn btn-primary btn-sm"
        >
          {status === "BLOCKED" ? "ביטול חסימה" : "אישור"}
        </button>
      )}
      {status !== "BLOCKED" && (
        <button
          onClick={() => setStatus("BLOCKED")}
          disabled={busy || isSelf}
          className="btn btn-danger btn-sm"
        >
          חסימה
        </button>
      )}
      <button
        onClick={remove}
        disabled={busy || isSelf}
        className="btn btn-ghost btn-sm text-red-700! hover:bg-red-50!"
      >
        מחיקה
      </button>
      {status !== "APPROVED" && approvalBlocker && <p className="basis-full text-xs text-stone-500">{approvalBlocker}</p>}
    </div>
  );
}
