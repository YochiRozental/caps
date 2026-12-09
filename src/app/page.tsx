import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { SITE_URL, SITE_NAME, SITE_DESCRIPTION, SITE_TITLE } from "@/lib/site";
import { Icon, type IconName } from "@/components/ui";
import { prisma } from "@/lib/prisma";
import { cloudinaryLoader } from "@/lib/gallery/cloudinary-loader";

// התמונה בחלק "אודות" נלקחת מהגלריה הקיימת, ולכן הדף נטען בכל בקשה (כמו דף הגלריה)
export const dynamic = "force-dynamic";

const HIGHLIGHTS: { icon: IconName; title: string }[] = [
  { icon: "armchair", title: "4 חדרי קליניקה" },
  { icon: "clock", title: "השכרה לפי שעה" },
  { icon: "users", title: "חדר סדנאות" },
  { icon: "coffee", title: "מטבחון מאובזר" },
  { icon: "pin", title: "במודיעין עילית" },
];

const BENEFITS: { icon: IconName; title: string }[] = [
  { icon: "shield", title: "מרחב דיסקרטי ושקט" },
  { icon: "armchair", title: "נוחות מלאה לך וללקוחותיך" },
  { icon: "gem", title: "עיצוב מוקפד ומקצועי" },
  { icon: "heart", title: "אווירה נעימה ומזמינה" },
];

export const metadata: Metadata = {
  title: { absolute: SITE_TITLE },
  alternates: { canonical: "/" },
};

const JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      url: SITE_URL,
      name: SITE_NAME,
      inLanguage: "he-IL",
      description: SITE_DESCRIPTION,
    },
    {
      "@type": "LocalBusiness",
      "@id": `${SITE_URL}/#business`,
      name: SITE_NAME,
      url: SITE_URL,
      logo: `${SITE_URL}/brand/logo-full.png`,
      image: `${SITE_URL}/opengraph-image.png`,
      description: SITE_DESCRIPTION,
      email: "hakapsula@gmail.com",
      telephone: "083130541",
      address: { "@type": "PostalAddress", addressLocality: "מודיעין עילית", addressCountry: "IL" },
    },
  ],
};

/** עלה קווי בהשראת סמל הלוגו — אלמנט עיטורי בלבד */
function LeafOutline({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 140" fill="none" aria-hidden="true" className={className}>
      <path
        d="M60 6C26 38 14 78 60 134 106 78 94 38 60 6Z"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <path d="M60 30v104" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

async function getAboutImage() {
  try {
    return await prisma.galleryImage.findFirst({
      orderBy: { sortOrder: "asc" },
      select: { url: true, title: true },
    });
  } catch {
    // אם אין גישה לנתונים, החלק מוצג ללא תמונה (לא מייצרים תמונה חלופית)
    return null;
  }
}

export default async function Home() {
  const aboutImage = await getAboutImage();

  return (
    <div className="home-page overflow-x-clip">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD).replace(/</g, "\\u003c") }}
      />

      {/* ---------- Hero ---------- */}
      <section className="relative bg-cream-50">
        <div className="grid lg:grid-cols-2 lg:min-h-[34rem]">
          <div className="relative z-10 order-2 lg:order-1 px-6 sm:px-10 lg:ps-[max(3rem,calc((100vw-80rem)/2+2rem))] lg:pe-8 pt-4 pb-24 lg:py-20 flex flex-col justify-center">
            <h1 className="font-display text-6xl sm:text-7xl font-bold leading-none text-brand-800 mb-5">
              הקפסולה
            </h1>
            <p className="font-display text-2xl sm:text-3xl font-bold leading-snug text-bronze-700 max-w-md">
              קליניקות מעוצבות להשכרה לפי שעה במודיעין עילית
            </p>
            <div aria-hidden="true" className="my-6 h-0.5 w-20 rounded-full bg-bronze-400" />
            <p className="text-lg leading-relaxed text-stone-700 max-w-md mb-8">
              מרחב מקצועי, נעים ומעורר השראה לטיפולים, ייעוץ, אימון, סדנאות ופגישות עסקיות.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Link href="/booking" className="btn btn-primary px-7! py-3! text-base!">
                <Icon name="calendar" className="w-5 h-5" />
                הזמנת חדר עכשיו
              </Link>
              <Link
                href="/gallery"
                className="btn px-7! py-3! text-base! border-2 border-brand-700 text-brand-800 bg-white/60 hover:bg-white"
              >
                צפייה בחדרים
                <Icon name="chevronLeft" className="w-4 h-4" />
              </Link>
            </div>
          </div>

          <div className="relative order-1 lg:order-2 h-64 sm:h-80 lg:h-auto">
            <Image
              src="/images/hero-clinic.webp"
              alt="פינת ישיבה בקליניקה בהקפסולה: שלוש כורסאות וליד שולחן קפה מעץ"
              fill
              priority
              sizes="(min-width: 1280px) 640px, (min-width: 1024px) 50vw, 100vw"
              className="hero-photo object-cover object-[50%_62%]"
            />
            {/* מעבר אורגני רך בין התמונה לרקע הטקסט */}
            <svg
              aria-hidden="true"
              viewBox="0 0 200 800"
              preserveAspectRatio="none"
              className="hidden lg:block absolute inset-y-0 start-[-1px] h-full w-28 text-cream-50"
            >
              <path d="M200 0H0C70 150 20 290 60 420 100 560 40 680 0 800H200Z" fill="currentColor" />
            </svg>
            <div
              aria-hidden="true"
              className="lg:hidden absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-cream-50 to-transparent"
            />
          </div>
        </div>
      </section>

      {/* ---------- רצועת יתרונות ---------- */}
      <section aria-label="יתרונות הקפסולה" className="relative z-10 -mt-12 px-4 sm:px-8">
        <ul className="mx-auto grid max-w-6xl grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-y-6 rounded-3xl border border-bronze-200/60 bg-white px-4 py-7 shadow-deep">
          {HIGHLIGHTS.map((h, i) => (
            <li
              key={h.title}
              className={`flex flex-col items-center gap-3 px-3 text-center ${
                i > 0 ? "lg:border-s lg:border-bronze-200" : ""
              }`}
            >
              <Icon name={h.icon} className="w-9 h-9 text-bronze-500" strokeWidth={1.4} />
              <span className="font-semibold text-stone-800">{h.title}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* ---------- אודות ---------- */}
      <section className="mx-auto max-w-6xl px-4 sm:px-8 py-20 sm:py-24">
        <div className={`grid items-center gap-12 ${aboutImage ? "lg:grid-cols-2" : ""}`}>
          <div className="relative">
            <LeafOutline className="absolute -top-10 -start-6 h-24 w-20 text-bronze-300/60 hidden sm:block" />
            <h2 className="font-display text-3xl sm:text-4xl font-bold leading-tight text-brand-800 mb-5">
              מרחב עבודה מקצועי, בדיוק בשבילך
            </h2>
            <div aria-hidden="true" className="mb-6 h-0.5 w-16 rounded-full bg-bronze-400" />
            <p className="text-lg leading-loose text-stone-700 max-w-xl">
              הקפסולה מציעה קליניקות מעוצבות, מאובזרות ונוחות, המותאמות למטפלים, מאמנים, יועצים, מדריכים
              ומנחים. המקום מאפשר להעניק ללקוחות חוויה מקצועית ואיכותית – בגמישות ובהתאם לצורך.
            </p>
          </div>

          {aboutImage && (
            <div className="relative aspect-[4/3] overflow-hidden rounded-s-[5rem] rounded-e-3xl rounded-tl-[5rem] rounded-br-[5rem] shadow-deep ring-1 ring-bronze-200/60">
              <Image
                loader={cloudinaryLoader}
                src={aboutImage.url}
                alt={aboutImage.title ?? "אחד מחדרי הקליניקה בהקפסולה"}
                fill
                sizes="(min-width: 1024px) 560px, 100vw"
                className="object-cover"
                loading="lazy"
              />
            </div>
          )}
        </div>
      </section>

      {/* ---------- רצועת קריאה לפעולה ---------- */}
      <section className="px-4 sm:px-8 pb-20 sm:pb-24">
        <div className="relative mx-auto max-w-6xl overflow-hidden rounded-[2.5rem] bg-linear-to-l from-bronze-100 via-cream-100 to-bronze-50 border border-bronze-200/60 px-6 py-10 sm:px-12 sm:py-12">
          <LeafOutline className="absolute -bottom-6 start-6 h-40 w-32 text-bronze-300/40" />
          <div className="relative flex flex-col items-center gap-6 text-center md:flex-row md:text-start md:gap-8">
            <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-white text-bronze-600 shadow-soft ring-1 ring-bronze-200">
              <Icon name="calendarCheck" className="w-8 h-8" />
            </span>
            <div className="flex-1">
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-brand-800 mb-2">
                צמיחה לעסק שלך מתחילה במקום הנכון
              </h2>
              <p className="text-stone-700">הזמנה פשוטה, גמישה ונוחה – אונליין.</p>
            </div>
            <Link href="/booking" className="btn btn-primary px-8! py-3! text-base!">
              הזמנת חדר אונליין
              <Icon name="arrowLeft" className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* ---------- יתרונות המתחם ---------- */}
      <section aria-label="יתרונות המתחם" className="relative bg-brand-800 text-white">
        <svg
          aria-hidden="true"
          viewBox="0 0 1440 70"
          preserveAspectRatio="none"
          className="absolute inset-x-0 top-0 h-10 sm:h-16 w-full text-background -translate-y-px"
        >
          <path d="M0 0H1440V20C1180 80 880 0 600 32 340 62 140 56 0 12Z" fill="currentColor" />
        </svg>
        <ul className="mx-auto grid max-w-6xl grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-10 px-4 sm:px-8 pt-24 pb-16 sm:pt-32 sm:pb-20">
          {BENEFITS.map((b, i) => (
            <li
              key={b.title}
              className={`flex flex-col items-center gap-4 px-2 text-center ${
                i > 0 ? "lg:border-s lg:border-white/15" : ""
              }`}
            >
              <Icon name={b.icon} className="w-10 h-10 text-bronze-300" strokeWidth={1.4} />
              <span className="text-lg font-semibold leading-snug">{b.title}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
