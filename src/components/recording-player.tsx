"use client";

import { useState } from "react";

/** נגן הקלטה מהקו. הקובץ מגיע דרך השרת (מנהלים בלבד); בכשל מוצגת הודעה במקום נגן שבור */
export function RecordingPlayer({ inquiryId, label, part }: { inquiryId: string; label: string; part?: 2 | "name" }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="text-xs text-red-700">לא ניתן לטעון את ההקלטה. אפשר להאזין לה בממשק של ימות המשיח.</p>;
  return <audio controls preload="none" aria-label={label} className="w-full max-w-xs h-9" src={`/api/admin/inquiries/${inquiryId}/recording${part ? `?part=${part}` : ""}`} onError={() => setFailed(true)} />;
}
