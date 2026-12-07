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
}: {
  id: string;
  name: string;
  status: Status;
  isSelf: boolean;
  gender: "MALE" | "FEMALE" | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  /** מגדר שנבחר בתהליך האישור, בלי ברירת מחדל */
  const [pickedGender, setPickedGender] = useState<"MALE" | "FEMALE" | "">("");

  async function setStatus(next: Status) {
    setBusy(true);
    const res = await fetch(`/api/admin/users/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: next, ...(next === "APPROVED" && !gender && pickedGender ? { gender: pickedGender } : {}) }),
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
    <div className="flex flex-wrap gap-2">
      {status !== "APPROVED" && !gender && (
        <select
          value={pickedGender}
          onChange={(e) => setPickedGender(e.target.value as "MALE" | "FEMALE")}
          aria-label="מגדר לאישור"
          className="field py-1 text-sm"
        >
          <option value="" disabled>בחר מגדר לאישור</option>
          <option value="MALE">זכר</option>
          <option value="FEMALE">נקבה</option>
        </select>
      )}
      {status !== "APPROVED" && (
        <button
          onClick={() => setStatus("APPROVED")}
          disabled={busy || (!gender && !pickedGender)}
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
    </div>
  );
}
