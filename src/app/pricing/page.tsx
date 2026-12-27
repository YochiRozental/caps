import Link from "next/link";
import { BrandHeader, Icon, SectionTitle } from "@/components/ui";
import { formatAgorot, regularPriceAgorot } from "@/lib/payments/pricing";
import { getRegularPricing, hourlyAgorotFor } from "@/lib/payments/pricing-db";
import { listCatalog } from "@/lib/payments/catalog-db";
import { discountFor } from "@/lib/payments/promotions";
import { listPromotions } from "@/lib/payments/promotions-db";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import { listShiftWindows } from "@/lib/shifts/windows-db";
import { hhmm, shiftHourlyAgorot } from "@/lib/shifts/windows";

export const dynamic = "force-dynamic";
export const metadata = { title: "מחירון",
  alternates: { canonical: "/pricing" } };

/** מחיר שעתי של משמרת להצגה: שקלים שלמים, ואם יש אגורות — עם שתי ספרות */
const shiftHourly = (monthlyAgorot: number, w: { startMinutes: number; endMinutes: number }) => {
  const agorot = shiftHourlyAgorot(monthlyAgorot, w);
  return agorot % 100 === 0 ? String(agorot / 100) : formatAgorot(agorot);
};

/** מחיר לשעה בודדת בתוך כרטיסייה: שקלים שלמים, ואם יש אגורות — עם שתי ספרות */
const perHour = (p: { hours: number; priceAgorot: number }) => {
  const agorot = Math.round(p.priceAgorot / p.hours);
  return agorot % 100 === 0 ? String(agorot / 100) : formatAgorot(agorot);
};

export default async function PricingPage() {
  const [shiftWindowsAll, pricing, cards, promotions] = await Promise.all([
    listShiftWindows({ activeOnly: true }),
    getRegularPricing(),
    listCatalog({ activeOnly: true }),
    listPromotions({ activeOnly: true, publishedOnly: true }),
  ]);
  const shiftWindows = shiftWindowsAll.filter((w) => w.active);
  const packages = cards.filter((c) => !c.workshop);
  const workshopPackages = cards.filter((c) => c.workshop);
  const singleHourAgorot = regularPriceAgorot(60, pricing.hourlyAgorot);
  const workshopSingleHourAgorot = regularPriceAgorot(60, hourlyAgorotFor(pricing, "WORKSHOP"));
  // קפסולות עם מחיר פרטני שונה מברירת המחדל
  const ownPriceRooms = ROOM_KEYS.filter((key) => key !== "ROOM1_2" && key !== "WORKSHOP" && pricing.roomHourlyAgorot?.[key] !== undefined);
  const comboSingleHourAgorot = regularPriceAgorot(60, hourlyAgorotFor(pricing, "ROOM1_2"));
  // המחיר שמוצג עם ההנחה: שעה בודדת, ובמבצע לכרטיסיות בלבד - הכרטיסייה הראשונה שהוא חל עליה
  const offers = promotions.map((p) => {
    const base = p.appliesToBooking ? singleHourAgorot : packages.find((c) => p.cardIds.includes(c.id))?.priceAgorot;
    return { ...p, base, price: base === undefined ? undefined : base - discountFor(p, base) };
  });
  // מספור הסעיפים: כשאין מבצע מוצג, הסעיפים הבאים מתחילים מ-1
  const first = offers.length > 0 ? 2 : 1;

  return (
    <div className="w-full">
      <BrandHeader
        eyebrow="מחירון"
        title="המחירים שלנו"
        subtitle="כל מסלולי התמחור של הקפסולה — משמרות קבועות, כרטיסיות שעות והזמנה בודדת"
      >
        <Link href="/booking" className="btn btn-bronze">
          הזמנת קליניקה
          <Icon name="arrowLeft" className="w-4 h-4" />
        </Link>
      </BrandHeader>

      {/* מבצעים שמנהל סימן להצגה באתר */}
      {offers.length > 0 && (
        <section className="mb-10" data-testid="promotions">
          <SectionTitle index="1">{offers.length === 1 ? offers[0].title : "מבצעים"}</SectionTitle>
          <div className="flex flex-wrap gap-4">
            {offers.map((o) => (
              <div key={o.id} className="card p-6 sm:p-7 w-full max-w-md ring-1 ring-bronze-200 relative overflow-hidden">
                <span aria-hidden="true" className="absolute top-0 inset-x-6 hairline-bronze" />
                {offers.length > 1 && <h3 className="font-display text-lg font-bold text-stone-900 mb-2">{o.title}</h3>}
                {o.badge && (
                  <span className="badge bg-linear-to-b from-bronze-50 to-bronze-100 text-bronze-700 ring-1 ring-bronze-200">
                    <Icon name="sparkle" className="w-3.5 h-3.5" />
                    {o.badge}
                  </span>
                )}
                {o.base !== undefined && o.price !== undefined && (
                  <div className="mt-4 flex items-baseline gap-3">
                    <span className="text-stone-400 line-through text-lg tabular-nums">{formatAgorot(o.base)} ₪</span>
                    <span className="font-display text-4xl font-bold text-brand-700 tabular-nums">{formatAgorot(o.price)} ₪</span>
                  </div>
                )}
                {o.description && <p className="text-sm text-stone-500 mt-2 whitespace-pre-line">{o.description}</p>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* משמרות קבועות */}
      <section className="mb-10">
        <SectionTitle index={String(first)} hint="יום קבוע בחדר קבוע, פעם בשבוע — 12 מפגשים בעסקה אחת באתר, תשלום אחד, ובסכומים מעל 500 ₪ אפשר לפרוס לתשלומים">
          משמרות קבועות
        </SectionTitle>
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th scope="col">שעות המשמרת</th>
                  <th scope="col">מחיר לקפסולה</th>
                  <th scope="col">מחיר לחדר סדנאות</th>
                </tr>
              </thead>
              <tbody>
                {shiftWindows.map((w) => (
                  <tr key={w.id}>
                    <td className="tabular-nums" dir="ltr">
                      {hhmm(w.startMinutes)}–{hhmm(w.endMinutes)}
                    </td>
                    <td className="tabular-nums">
                      <strong>{shiftHourly(w.monthlyPriceAgorot, w)} ₪</strong> <span className="text-xs text-stone-500">לשעה</span>
                    </td>
                    <td className="tabular-nums">
                      <strong>{shiftHourly(w.workshopMonthlyPriceAgorot, w)} ₪</strong> <span className="text-xs text-stone-500">לשעה</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <p className="text-xs text-stone-500 mt-2">המחיר לשעה מחושב לפי ארבעה מפגשים לכל תשלום. התשלום קבוע לכל קבוצה של 4 מפגשים, גם בחודש עם חמישה מועדים. בקפסולה 1+2 המחיר כפול.</p>
      </section>

      {/* כרטיסיות לקפסולות */}
      <section className="mb-10">
        <SectionTitle index={String(first + 1)} hint="יתרת שעות לניצול גמיש, ללא התחייבות למשמרת קבועה">
          כרטיסיות לקפסולות
        </SectionTitle>
        <div className="grid sm:grid-cols-3 gap-4">
          {packages.map((p) => (
            <div key={p.id} className="card card-hover p-6 text-center">
              <p className="font-display text-lg font-bold text-stone-900">{p.name}</p>
              {p.name !== `${p.hours} שעות` && <p className="text-sm text-stone-500">{p.hours} שעות</p>}
              <p className="font-display text-3xl font-bold text-brand-700 mt-2 tabular-nums">{perHour(p)} ₪</p>
              <p className="text-sm text-stone-500 mt-1">לשעה</p>
            </div>
          ))}
        </div>
        <h3 className="font-display text-lg font-bold text-stone-900 mt-6 mb-3">כרטיסיות לחדר סדנאות</h3>
        <p className="text-sm text-stone-500 mb-3">כרטיסיית חדר סדנאות מנוצלת רק להזמנות בחדר סדנאות, וכרטיסייה רגילה אינה מנוצלת בו.</p>
        <div className="grid sm:grid-cols-3 gap-4" data-testid="workshop-packages">
          {workshopPackages.map((p) => (
            <div key={p.id} className="card card-hover p-6 text-center">
              <p className="font-display text-lg font-bold text-stone-900">{p.name}</p>
              {p.name !== `${p.hours} שעות` && <p className="text-sm text-stone-500">{p.hours} שעות</p>}
              <p className="font-display text-3xl font-bold text-brand-700 mt-2 tabular-nums">{perHour(p)} ₪</p>
              <p className="text-sm text-stone-500 mt-1">לשעה</p>
            </div>
          ))}
        </div>
      </section>

      {/* הזמנה בודדת */}
      <section>
        <SectionTitle index={String(first + 2)} hint="תשלום לפי שעה: 1 עד 4 שעות רצופות, ללא רכישת כרטיסייה או משמרת">
          הזמנה בודדת
        </SectionTitle>
        <div className="grid sm:grid-cols-3 gap-4">
          <div className="card p-6 flex items-center justify-between gap-4 sm:flex-col sm:text-center">
            <p className="font-display text-lg font-bold text-stone-900">שעה אחת בקפסולה</p>
            <p className="font-display text-2xl font-bold text-brand-700 tabular-nums whitespace-nowrap">{singleHourAgorot / 100} ₪</p>
          </div>
          <div className="card p-6 flex items-center justify-between gap-4 sm:flex-col sm:text-center" data-testid="combo-hour">
            <p className="font-display text-lg font-bold text-stone-900">שעה אחת בקפסולה 1+2</p>
            <p className="font-display text-2xl font-bold text-brand-700 tabular-nums whitespace-nowrap">{comboSingleHourAgorot / 100} ₪</p>
          </div>
          <div className="card p-6 flex items-center justify-between gap-4 sm:flex-col sm:text-center" data-testid="workshop-hour">
            <p className="font-display text-lg font-bold text-stone-900">שעה אחת בחדר סדנאות</p>
            <p className="font-display text-2xl font-bold text-brand-700 tabular-nums whitespace-nowrap">{workshopSingleHourAgorot / 100} ₪</p>
          </div>
          {ownPriceRooms.map((key) => (
            <div key={key} className="card p-6 flex items-center justify-between gap-4 sm:flex-col sm:text-center" data-testid="room-hour">
              <p className="font-display text-lg font-bold text-stone-900">שעה אחת ב{ROOM_LABELS[key]}</p>
              <p className="font-display text-2xl font-bold text-brand-700 tabular-nums whitespace-nowrap">{hourlyAgorotFor(pricing, key) / 100} ₪</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
