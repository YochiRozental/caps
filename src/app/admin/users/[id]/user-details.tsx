"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { RecordingPlayer } from "@/components/recording-player";

type Gender = "MALE" | "FEMALE";

type Props = {
  id: string;
  signupPending: boolean;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  idNumber: string | null;
  email: string | null;
  gender: Gender | null;
  joined: string;
  /** הקלטות שם מההרשמה בטלפון. חסר = אין הקלטה, ואז אין נגן */
  firstNameRecording?: { id: string; path: string };
  lastNameRecording?: { id: string; path: string };
  recordingsAvailable: boolean;
};

/**
 * כל פרטי הלקוח במקום אחד: עריכת פרטים, הקלטות השם בסמוך לשדות, אימות מייל, סיסמה זמנית ושחרור מספר.
 * כל הפעולות עוברות דרך /api/admin/users/[id]/tools ונרשמות ביומן הביקורת. להפעלה רק אחרי אימות זהות הלקוח
 */
export function UserDetails(props: Props) {
  const router = useRouter();
  const initial = {
    firstName: props.firstName ?? "",
    lastName: props.lastName ?? "",
    phone: props.phone ?? "",
    idNumber: props.idNumber ?? "",
    gender: (props.gender ?? "") as Gender | "",
  };
  const [details, setDetails] = useState(initial);
  const [email, setEmail] = useState(props.email ?? "");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [message, setMessage] = useState("");
  const [verification, setVerification] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = (Object.keys(initial) as (keyof typeof initial)[]).some((key) => details[key] !== initial[key]);
  const identityChanged = details.phone !== initial.phone || details.idNumber !== initial.idNumber;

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
    const { gender, ...rest } = details;
    if (await run({ action: "details", ...rest, ...(gender ? { gender } : {}), ...(identityChanged ? { verification } : {}) }, "הפרטים עודכנו")) setVerification("");
  }

  async function temporaryPassword() {
    if (!confirm("להגדיר סיסמה זמנית? הסיסמה הנוכחית תפסיק לפעול.")) return;
    const data = await run({ action: "temporaryPassword" }, "");
    if (data) setMessage(`סיסמה זמנית (מוצגת פעם אחת): ${data.temporaryPassword}`);
  }

  const player = (recording: Props["firstNameRecording"], label: string): ReactNode =>
    recording &&
    (props.recordingsAvailable ? (
      <RecordingPlayer inquiryId={recording.id} label={label} />
    ) : (
      <p className="text-xs text-stone-500">
        האזנה כאן דורשת חיבור לימות המשיח. הקובץ בימות: <span dir="ltr">{recording.path}</span>
      </p>
    ));

  const field = (key: "firstName" | "lastName" | "phone" | "idNumber", label: string, extra?: ReactNode) => (
    <div className="flex flex-col gap-1.5">
      <label className="flex flex-col gap-1 text-sm">
        {label}
        <input
          className="field"
          dir={key === "phone" || key === "idNumber" ? "ltr" : undefined}
          value={details[key]}
          onChange={(e) => setDetails({ ...details, [key]: e.target.value })}
        />
      </label>
      {extra}
    </div>
  );

  return (
    <div className="flex flex-col gap-5">
      {props.signupPending && props.firstNameRecording && <p className="text-sm text-stone-500">נרשם בטלפון. את השם יש להקליד לפי ההקלטות ולשמור לפני האישור.</p>}
      {message && (
        <p role="status" className="text-sm font-semibold text-brand-700">
          {message}
        </p>
      )}
      <form onSubmit={saveDetails} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {field("firstName", "שם פרטי", player(props.firstNameRecording, "הקלטת שם פרטי"))}
        {field("lastName", "שם משפחה", player(props.lastNameRecording, "הקלטת שם משפחה"))}
        {field("idNumber", "מספר זהות")}
        {field("phone", "פלאפון")}
        <label className="flex flex-col gap-1 text-sm">
          מגדר
          <select className="field" value={details.gender} onChange={(e) => setDetails({ ...details, gender: e.target.value as Gender | "" })}>
            <option value="" disabled>
              יש לבחור
            </option>
            <option value="MALE">זכר</option>
            <option value="FEMALE">נקבה</option>
          </select>
        </label>
        <div className="flex flex-col gap-1 text-sm">
          תאריך הצטרפות
          <span className="font-semibold text-stone-800 py-2">{props.joined}</span>
        </div>
        {identityChanged && (
          <label className="flex flex-col gap-1 text-sm sm:col-span-2 lg:col-span-3">
            כיצד אומת הלקוח (חובה לשינוי טלפון או מספר זהות, נשמר ביומן הפעולות)
            <input className="field" required minLength={3} maxLength={200} value={verification} onChange={(e) => setVerification(e.target.value)} />
          </label>
        )}
        <div className="sm:col-span-2 lg:col-span-3">
          <button type="submit" disabled={busy || !dirty} className="btn btn-primary btn-sm">
            שמירת פרטים
          </button>
        </div>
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
    </div>
  );
}
