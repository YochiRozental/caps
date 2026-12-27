"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Loading } from "@/components/ui";
import { api, shekel, useSingleFlight } from "@/lib/payments/client";
import type { CatalogCard } from "@/lib/payments/catalog";
import {
  MAX_DISCOUNT_LABEL,
  MAX_PROMOTION_DESCRIPTION,
  MAX_PROMOTION_TITLE,
  validatePromotion,
  type Promotion,
  type PromotionInput,
} from "@/lib/payments/promotions";

/** בעריכה הערך נשמר כמחרוזת (אחוזים, או שקלים), כדי שאפשר יהיה להקליד בחופשיות לפני האימות */
type Draft = Omit<PromotionInput, "discountValue"> & { key: string; value: string };

const fromPromotion = (p: Promotion): Draft => {
  const { discountValue, ...rest } = p;
  return { ...rest, key: p.id, value: String(p.discountType === "AMOUNT" ? discountValue / 100 : discountValue) };
};

const toInput = ({ key, value, ...d }: Draft): PromotionInput => ({
  id: key.startsWith("new-") ? undefined : key,
  ...d,
  discountValue: !/^\d+(\.\d{1,2})?$/.test(value.trim()) ? NaN : d.discountType === "AMOUNT" ? Math.round(Number(value) * 100) : Number(value),
});

const emptyDraft = (key: string): Draft => ({
  key,
  title: "",
  badge: "",
  description: "",
  discountLabel: "הנחת מבצע",
  discountType: "PERCENT",
  value: "",
  appliesToBooking: true,
  cardIds: [],
  usageLimit: "ONCE",
  startDate: null,
  endDate: null,
  active: false,
  published: false,
});

let newCounter = 0;

export function PromotionsManager() {
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [cards, setCards] = useState<CatalogCard[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api<{ promotions: Promotion[]; cards: CatalogCard[] }>("/api/admin/promotions");
    if (!res.ok) return setError(res.data.error ?? "שגיאה בטעינת המבצעים");
    const data = res.data as { promotions: Promotion[]; cards: CatalogCard[] };
    setCards(data.cards);
    setDrafts(data.promotions.map(fromPromotion));
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת המבצעים מהשרת
    void load();
  }, [load]);

  if (error) return <Alert tone="error">{error}</Alert>;
  if (!drafts) return <Loading />;

  return (
    <section className="space-y-4" data-testid="promotions-manager">
      <p className="text-sm text-stone-600">
        <strong>המבצע פעיל</strong> - ההנחה ניתנת בפועל. <strong>הצגת המבצע באתר</strong> - המלל מופיע במחירון (רק כשהמבצע גם פעיל). מבצעים אינם מצטברים: בכל
        רכישה חל המבצע המשתלם ביותר ללקוח. שינוי חל על רכישות חדשות; תשלומים שכבר בוצעו אינם משתנים.
      </p>
      {drafts.map((d) => (
        <PromotionForm
          key={d.key}
          draft={d}
          cards={cards}
          onChange={(patch) => setDrafts((all) => all!.map((x) => (x.key === d.key ? { ...x, ...patch } : x)))}
          onRemove={() => setDrafts((all) => all!.filter((x) => x.key !== d.key))}
          onSaved={(saved) =>
            // טיוטות אחרות שטרם נשמרו נשארות כמו שהן
            setDrafts((all) => {
              const known = new Set(all!.map((x) => x.id));
              return all!.flatMap((x) => {
                if (x.key !== d.key) return [x];
                const mine = saved.find((p) => p.id === d.id) ?? saved.find((p) => !known.has(p.id));
                return mine ? [fromPromotion(mine)] : [];
              });
            })
          }
        />
      ))}
      <button type="button" className="btn btn-secondary" onClick={() => setDrafts([...drafts, emptyDraft(`new-${++newCounter}`)])}>
        מבצע חדש
      </button>
    </section>
  );
}

function PromotionForm({
  draft: d,
  cards,
  onChange,
  onRemove,
  onSaved,
}: {
  draft: Draft;
  cards: CatalogCard[];
  onChange: (patch: Partial<Draft>) => void;
  onRemove: () => void;
  onSaved: (promotions: Promotion[]) => void;
}) {
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [touched, setTouched] = useState(false);
  const { busy, run } = useSingleFlight();
  const input = toInput(d);
  const problem = validatePromotion(input);
  const change = (patch: Partial<Draft>) => {
    setNotice(null);
    setTouched(true);
    onChange(patch);
  };

  async function save() {
    await run(async () => {
      const res = await api<{ promotions: Promotion[] }>("/api/admin/promotions", { method: "PUT", body: { promotion: input } });
      if (res.ok) {
        setNotice({ tone: "success", text: "המבצע נשמר." });
        setTouched(false);
        onSaved((res.data as { promotions: Promotion[] }).promotions);
      } else setNotice({ tone: "error", text: res.data.error ?? "לא ניתן לשמור" });
    });
  }

  const toggle = (label: string, checked: boolean, onToggle: (v: boolean) => void) => (
    <label className="flex items-center gap-2 text-sm font-semibold">
      <input type="checkbox" className="w-5 h-5" checked={checked} onChange={(e) => onToggle(e.target.checked)} />
      {label}
    </label>
  );
  const text = (label: string, value: string, max: number, onText: (v: string) => void) => (
    <label className="block text-sm">
      {label}
      <input className="field mt-1" maxLength={max} value={value} onChange={(e) => onText(e.target.value)} />
    </label>
  );

  return (
    <div className="card p-5 space-y-4" data-testid="promotion-form">
      <div className="flex flex-wrap gap-6">
        {toggle("המבצע פעיל", d.active, (active) => change({ active }))}
        {toggle("הצגת המבצע באתר", d.published, (published) => change({ published }))}
      </div>
      <div className="grid sm:grid-cols-2 gap-3">
        {text("כותרת", d.title, MAX_PROMOTION_TITLE, (title) => change({ title }))}
        {text("תגית (למשל: 25% הנחה)", d.badge, MAX_PROMOTION_TITLE, (badge) => change({ badge }))}
      </div>
      <label className="block text-sm">
        מלל ללקוחות
        <textarea className="field mt-1" rows={3} maxLength={MAX_PROMOTION_DESCRIPTION} value={d.description} onChange={(e) => change({ description: e.target.value })} />
      </label>
      {text("שם ההנחה בפירוט המחיר", d.discountLabel, MAX_DISCOUNT_LABEL, (discountLabel) => change({ discountLabel }))}
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block text-sm">
          סוג ההנחה
          <select className="field mt-1" value={d.discountType} onChange={(e) => change({ discountType: e.target.value as Draft["discountType"] })}>
            <option value="PERCENT">אחוז</option>
            <option value="AMOUNT">סכום בשקלים</option>
          </select>
        </label>
        <label className="block text-sm">
          {d.discountType === "PERCENT" ? "אחוז ההנחה" : "סכום ההנחה (₪)"}
          <input className="field mt-1" inputMode="decimal" dir="ltr" value={d.value} onChange={(e) => change({ value: e.target.value })} />
        </label>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold mb-1">תנאי זכאות - על מה המבצע חל</legend>
        {toggle("הזמנה בודדת בתשלום מלא בכסף (ללא שימוש ביתרה)", d.appliesToBooking, (appliesToBooking) => change({ appliesToBooking }))}
        {cards.map((c) => (
          <div key={c.id}>
            {toggle(`רכישת כרטיסייה: ${c.name} (${c.hours} שעות, ${shekel(c.priceAgorot)})${c.active ? "" : " - מושבתת"}`, d.cardIds.includes(c.id), (on) =>
              change({ cardIds: on ? [...d.cardIds, c.id] : d.cardIds.filter((x) => x !== c.id) })
            )}
          </div>
        ))}
      </fieldset>
      <label className="block text-sm">
        הגבלת מימוש
        <select className="field mt-1" value={d.usageLimit} onChange={(e) => change({ usageLimit: e.target.value as Draft["usageLimit"] })}>
          <option value="INTRO">מבצע היכרות - הטבת היכרות אחת ללקוח, משותפת לכל מבצעי ההיכרות</option>
          <option value="ONCE">פעם אחת לכל לקוח במבצע הזה</option>
          <option value="UNLIMITED">ללא הגבלה</option>
        </select>
      </label>
      <div className="grid sm:grid-cols-2 gap-3">
        {(["startDate", "endDate"] as const).map((key) => (
          <label key={key} className="block text-sm">
            {key === "startDate" ? "תאריך התחלה (לא חובה)" : "תאריך סיום (לא חובה)"}
            <input type="date" className="field mt-1" value={d[key] ?? ""} onChange={(e) => change({ [key]: e.target.value || null })} />
          </label>
        ))}
      </div>
      <p className="text-xs text-stone-500">התאריכים כוללים את היום עצמו (שעון ישראל), ונבדקים לפי מועד הרכישה ולא לפי מועד ההזמנה.</p>
      {touched && problem && <Alert tone="error">{problem}</Alert>}
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <div className="flex gap-2">
        <button type="button" className="btn btn-primary" onClick={save} disabled={busy || problem !== null}>
          {busy ? "שומר..." : "שמירה"}
        </button>
        {!d.id && (
          <button type="button" className="btn btn-secondary" onClick={onRemove} disabled={busy}>
            ביטול
          </button>
        )}
      </div>
    </div>
  );
}
