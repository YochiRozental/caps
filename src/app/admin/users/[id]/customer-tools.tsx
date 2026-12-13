"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

type Props = {
  id: string;
  signupPending: boolean;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  idNumber: string | null;
  email: string | null;
};

/** כלי ההנהלה ללקוח: עדכון פרטים, סיסמה זמנית, אימות מייל ושחרור מספר. להפעלה רק אחרי אימות זהות */
export function CustomerTools(props: Props) {
  const router = useRouter();
  const [details, setDetails] = useState({
    firstName: props.firstName ?? "",
    lastName: props.lastName ?? "",
    phone: props.phone ?? "",
    idNumber: props.idNumber ?? "",
  });
  const [email, setEmail] = useState(props.email ?? "");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(body: object, success: string) {
    setBusy(true);
    setMessage("");
    const res = await fetch(`/api/admin/users/${props.id}/tools`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok) {
      setMessage(data?.error ?? "אירעה תקלה");
      return null;
    }
    setMessage(success);
    router.refresh();
    return data;
  }

  async function saveDetails(event: FormEvent) {
    event.preventDefault();
    await run({ action: "details", ...details }, "הפרטים עודכנו");
  }

  async function temporaryPassword() {
    if (!confirm("להגדיר סיסמה זמנית? הסיסמה הנוכחית תפסיק לפעול.")) return;
    const data = await run({ action: "temporaryPassword" }, "");
    if (data) setMessage(`סיסמה זמנית (מוצגת פעם אחת): ${data.temporaryPassword}`);
  }

  const field = (key: keyof typeof details, label: string) => (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <input className="field" value={details[key]} onChange={(e) => setDetails({ ...details, [key]: e.target.value })} />
    </label>
  );

  return (
    <section className="card p-5 mt-6 flex flex-col gap-5">
      <div>
        <h2 className="font-bold text-stone-900">כלי ניהול ללקוח</h2>
        <p className="text-sm text-stone-500">להפעלה רק אחרי אימות זהות הלקוח. כל פעולה נרשמת ביומן.</p>
      </div>
      {message && (
        <p role="status" className="text-sm font-bold text-brand-700">
          {message}
        </p>
      )}
      <form onSubmit={saveDetails} className="grid gap-3 sm:grid-cols-2">
        {field("firstName", "שם פרטי")}
        {field("lastName", "שם משפחה")}
        {field("phone", "טלפון")}
        {field("idNumber", "מספר זהות")}
        <button type="submit" disabled={busy} className="btn btn-primary btn-sm justify-self-start">
          שמירת פרטים
        </button>
      </form>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm">
          דואר אלקטרוני (נשמר רק אחרי אימות)
          <input type="email" dir="ltr" className="field" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <button
          type="button"
          disabled={busy || !email}
          className="btn btn-secondary btn-sm"
          onClick={async () => setCodeSent(!!(await run({ action: "emailCode", email }, "נשלח קוד לכתובת. יש לבקש מהלקוח להקריא אותו")))}
        >
          שליחת קוד
        </button>
        {codeSent && (
          <>
            <label className="flex flex-col gap-1 text-sm">
              הקוד שהלקוח קיבל
              <input inputMode="numeric" dir="ltr" className="field" value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
            <button type="button" disabled={busy || !code} className="btn btn-primary btn-sm" onClick={() => run({ action: "emailConfirm", email, code }, "הכתובת אומתה ונשמרה")}>
              אימות
            </button>
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={temporaryPassword}>
          סיסמה זמנית בספרות
        </button>
        {props.signupPending && props.phone && (
          <button type="button" disabled={busy} className="btn btn-danger btn-sm" onClick={() => run({ action: "releasePhone" }, "המספר שוחרר")}>
            שחרור מספר הטלפון
          </button>
        )}
      </div>
    </section>
  );
}
