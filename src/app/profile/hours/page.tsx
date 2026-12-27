import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { PageHeader } from "@/components/ui";
import { HoursCenter } from "@/components/payments/hours-center";
import { AdultDeclarationGate } from "@/components/adult-declaration-gate";
import { getFlowProvider } from "@/lib/payments/flow";
import { isPackagePingAvailable } from "@/lib/payments/make-diagnostics";
import { packageSavingsAgorot } from "@/lib/payments/pricing";
import { isOnlinePackageAllowed } from "@/lib/payments/online-scope";
import { previewCardDiscount } from "@/lib/payments/packages";
import { getRegularPricing } from "@/lib/payments/pricing-db";
import { listCatalog } from "@/lib/payments/catalog-db";
import { purchaseIdFromSearch, purchaseStatusHref } from "@/lib/payments/embedded-checkout";

/**
 * יתרת שעות, רכישת חבילות והיסטוריית תשלומים. חלק מ"הכרטיס שלי". קיים רק כשזרימת התשלום פעילה (סביבת פיתוח);
 * בכל סביבה אחרת 404. הנתונים עצמם נטענים מהשרת ב-API ומוגבלים למשתמש המחובר.
 */
// השער נקרא ממשתני סביבה בזמן ריצה, ולכן העמוד אסור שיוכן מראש בזמן build (אחרת ייקבע 404 לצמיתות)
export const dynamic = "force-dynamic";

export default async function HoursPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // חזרה מדף התשלום של Grow: מזהה הרכישה (מאומת בתבנית בלבד). הסטטוס עצמו נקרא מהשרת, רק לבעל התשלום
  const sp = await searchParams;
  const returnedPurchaseId = typeof sp.purchase === "string" ? purchaseIdFromSearch(`purchase=${encodeURIComponent(sp.purchase)}`) : null;
  // בדיקת התקשורת ל-Make (Staging בלבד) פותחת את העמוד גם בלי ספק תשלום פעיל. ב-Render ההכרעה לפי RENDER_EXTERNAL_HOSTNAME
  if (!getFlowProvider() && !isPackagePingAvailable("")) notFound();
  const session = await auth();
  if (!session?.user) redirect(`/login?callbackUrl=${encodeURIComponent(purchaseStatusHref(returnedPurchaseId))}`);
  if (session.user.role === "ADMIN") redirect("/admin");

  // הרשאת הרכישה נקבעת לפי המסד ולא לפי ה-session; השרת אוכף אותה שוב בכל רכישה
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { status: true, role: true, adultDeclaredAt: true } });
  if (!user) redirect("/login");

  const pricing = await getRegularPricing();
  const provider = getFlowProvider();
  // כרטיסיות פעילות מהקטלוג, בהיקף התשלום המקוון. השרת אוכף שוב בכל רכישה
  const cards = (await listCatalog({ activeOnly: true })).filter((c) => !provider || isOnlinePackageAllowed(provider, c.workshop));
  const packages = cards.map((c) => ({
    name: c.name,
    hours: c.hours,
    priceAgorot: c.priceAgorot,
    workshop: c.workshop,
    savingsAgorot: packageSavingsAgorot(c, c.workshop ? pricing.workshopHourlyAgorot : pricing.hourlyAgorot),
    discountAgorot: undefined as number | undefined,
    discountLabel: undefined as string | undefined,
  }));

  // הנחת מבצע לכרטיסיות (תצוגה; השרת אוכף את הזכאות שוב ברכישה)
  for (const [i, c] of cards.entries()) {
    if (!c.workshop && user.role === "CLIENT") {
      const discount = await previewCardDiscount(session.user.id, c);
      if (discount.discountAgorot > 0) Object.assign(packages[i], { discountAgorot: discount.discountAgorot, discountLabel: discount.discountLabel });
    }
  }

  // משתמש ותיק שטרם הצהיר 18+: היתרה וההיסטוריה זמינות; רכישה חדשה רק אחרי ההצהרה (נאכף גם בשרת)
  const needsAdult = user.role === "CLIENT" && !user.adultDeclaredAt;

  return (
    <div className="w-full">
      <PageHeader eyebrow="האזור האישי" title="חבילות שעות ויתרה" subtitle="יתרת הדקות שלכם, רכישת חבילות והיסטוריית תשלומים" />
      {needsAdult && <AdultDeclarationGate />}
      <HoursCenter returnedPurchaseId={returnedPurchaseId} canPurchase={user.status === "APPROVED" && user.role === "CLIENT" && !needsAdult} packages={packages} />
    </div>
  );
}
