import Link from "next/link";
import { RecordingPlayer } from "@/components/recording-player";

export type MatchedUser = { id: string; name: string; phone: string | null; signupPending: boolean };

type Row = {
  id: string;
  recordingPath: string | null;
  secondRecordingPath: string | null;
  phoneMatchUserId: string | null;
  idMatchUserId: string | null;
};

/** הרשמה טלפונית שנכשלה בגלל כפילות: הסיבה, החשבונות התואמים והקלטות השמות. מוצג למנהל בלבד */
export function DuplicateDetails({ row, matched, recordingsAvailable }: { row: Row; matched: MatchedUser[]; recordingsAvailable: boolean }) {
  const { phoneMatchUserId: byPhone, idMatchUserId: byId } = row;
  const reason = byPhone && byId ? "מספר הזהות ומספר הטלפון כבר קיימים" : byId ? "מספר הזהות כבר קיים" : byPhone ? "מספר הטלפון כבר קיים" : "לא נשמרה בפנייה";
  const links: [string, string][] =
    byPhone && byPhone === byId
      ? [["חשבון עם אותה זהות ואותו טלפון", byPhone]]
      : [...(byId ? [["חשבון עם אותה זהות", byId] as [string, string]] : []), ...(byPhone ? [["חשבון עם אותו טלפון", byPhone] as [string, string]] : [])];
  const recordings = [
    { label: "שם פרטי", path: row.recordingPath, part: undefined },
    { label: "שם משפחה", path: row.secondRecordingPath, part: 2 as const },
  ].filter((r) => r.path);

  return (
    <div className="flex flex-col gap-2 text-sm text-stone-700">
      <p>
        <span className="font-semibold">סיבת הכשל:</span> {reason}
      </p>
      {links.map(([label, id]) => {
        const user = matched.find((u) => u.id === id);
        return (
          <p key={label}>
            {label}:{" "}
            {user ? (
              <Link href={`/admin/users/${user.id}`} className="underline">
                {user.name}
              </Link>
            ) : (
              "החשבון כבר לא קיים"
            )}
            {user?.phone ? ` · ${user.phone}` : ""}
            {user?.signupPending ? " · הרשמה שלא הושלמה" : ""}
          </p>
        );
      })}
      {recordings.map((r) => (
        <div key={r.label}>
          <p className="text-stone-500">{r.label}</p>
          {recordingsAvailable ? (
            <RecordingPlayer inquiryId={row.id} part={r.part} label={`הקלטת ${r.label}`} />
          ) : (
            <p className="text-stone-500">
              להאזנה כאן חסר חיבור לימות המשיח. הקובץ בימות: <span dir="ltr">{r.path}</span>
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
