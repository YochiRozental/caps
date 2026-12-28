"use client";

import { useEffect, useState } from "react";
import { Alert, Loading } from "@/components/ui";
import { api, useSingleFlight } from "@/lib/payments/client";
import { ENTRY_CODE_HINT, ENTRY_CODE_MAX_LENGTH, entryCodeProblem } from "@/lib/entry-code-format";

export function EntryCodeSettings() {
  const [code, setCode] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const { busy, run } = useSingleFlight();

  useEffect(() => {
    void api<{ code: string | null }>("/api/admin/settings/entry-code").then((res) => {
      if (res.ok) setCode((res.data as { code: string | null }).code ?? "");
      else setNotice({ tone: "error", text: res.data.error ?? "לא ניתן לטעון את הקוד" });
    });
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const problem = entryCodeProblem((code ?? "").trim());
    if (problem) return setNotice({ tone: "error", text: problem });
    await run(async () => {
      setNotice(null);
      const res = await api<{ code: string | null }>("/api/admin/settings/entry-code", { method: "PUT", body: { code } });
      if (!res.ok) return setNotice({ tone: "error", text: res.data.error ?? "השמירה נכשלה" });
      const saved = (res.data as { code: string | null }).code;
      setCode(saved ?? "");
      setNotice({ tone: "success", text: saved ? "הקוד נשמר. הוא חל מיד באתר ובקו הטלפון." : "הקוד נמחק. לא יוצג ולא יוקרא קוד עד שיוגדר חדש." });
    });
  }

  return (
    <section className="card p-5 sm:p-8 max-w-xl space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {code === null ? (
        !notice && <Loading />
      ) : (
        <form onSubmit={save} className="space-y-4">
          <div>
            <label className="field-label" htmlFor="entry-code">קוד הכניסה לקפסולה</label>
            <input id="entry-code" className="field font-mono" dir="ltr" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={ENTRY_CODE_MAX_LENGTH} value={code} onChange={(e) => setCode(e.target.value)} aria-describedby="entry-code-hint" />
            <p id="entry-code-hint" className="text-sm text-stone-500 mt-1">{ENTRY_CODE_HINT} בלבד, עד {ENTRY_CODE_MAX_LENGTH} תווים. יש הבדל בין אות גדולה לקטנה, ואפסים בתחילת הקוד נשמרים. שדה ריק מוחק את הקוד.</p>
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "שומר..." : "שמירה"}</button>
        </form>
      )}
    </section>
  );
}
