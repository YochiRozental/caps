import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { auth } from "@/auth";
import { SITE_URL, SITE_NAME, SITE_DESCRIPTION, SITE_TITLE } from "@/lib/site";
import { Icon, type IconName } from "@/components/ui";

const FEATURES: { icon: IconName; title: string; text: string; href: string }[] = [
  {
    icon: "door",
    href: "/gallery",
    title: "מגוון חדרים",
    text: "",
  },
  {
    icon: "calendar",
    href: "/booking",
    title: "הליך הזמנת קליניקה בקלות",
    text: "בוחרים חדר, תאריך ושעה - ויש לכם קליניקה מאובזרת ונעימה .",
  },
  {
    icon: "calendarCheck",
    href: "/booking/my",
    title: "ההזמנות שלך במקום אחד",
    text: "צפייה בהזמנות הקרובות וביטול בלחיצה.",
  },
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

export default async function Home() {
  const session = await auth().catch(() => null);
  const isLoggedIn = !!session?.user;

  return (
    <div className="space-y-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD).replace(/</g, "\\u003c") }}
      />
      <section className="relative -mx-4 sm:-mx-6 lg:-mx-8 -mt-6 sm:-mt-10 bg-hero-wall">
        <div className="grid lg:grid-cols-[5fr_7fr] lg:min-h-[40rem] xl:min-h-[44rem]">
          <div className="relative z-10 order-2 lg:order-1 px-6 sm:px-10 lg:ps-10 lg:pe-6 pt-4 pb-14 lg:py-20 flex flex-col justify-center">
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
                להזמנת קליניקה
                <Icon name="arrowLeft" className="w-4 h-4" />
              </Link>
              {isLoggedIn ? (
                <Link
                  href="/booking/my"
                  className="btn px-7! py-3! text-base! border-2 border-brand-700 text-brand-800 bg-white/60 hover:bg-white"
                >
                  ההזמנות שלי
                </Link>
              ) : (
                <Link
                  href="/register"
                  className="btn px-7! py-3! text-base! border-2 border-brand-700 text-brand-800 bg-white/60 hover:bg-white"
                >
                  הרשמה
                </Link>
              )}
            </div>
          </div>

          <div className="relative order-1 lg:order-2 h-72 sm:h-96 lg:h-auto">
            <Image
              src="/brand/hero-clinic.webp"
              alt="פינת ישיבה בקליניקה בהקפסולה: שלוש כורסאות וליד שולחן קפה מעץ"
              fill
              priority
              sizes="(min-width: 1024px) 50vw, 100vw"
              className="hero-photo object-cover object-[50%_62%]"
            />
            <svg
              aria-hidden="true"
              viewBox="0 0 200 800"
              preserveAspectRatio="none"
              className="hidden lg:block absolute inset-y-0 start-[-1px] h-full w-16 text-hero-wall"
            >
              <path d="M200 0H0C70 150 20 290 60 420 100 560 40 680 0 800H200Z" fill="currentColor" />
            </svg>
            <div
              aria-hidden="true"
              className="lg:hidden absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-hero-wall to-transparent"
            />
          </div>
        </div>
      </section>

      <section className="grid sm:grid-cols-3 gap-4">
        {FEATURES.map((f) => (
          <Link
            key={f.title}
            href={f.href}
            className="group card card-hover block cursor-pointer p-7 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400"
          >
            <span className="w-12 h-12 rounded-2xl bg-linear-to-b from-bronze-50 to-bronze-100 text-bronze-600 ring-1 ring-bronze-200 shadow-sm flex items-center justify-center mb-5">
              <Icon name={f.icon} className="w-6 h-6" />
            </span>
            <h2 className="font-display text-lg font-bold text-stone-900 mb-1.5 transition-colors group-hover:text-brand-700">
              {f.title}
            </h2>
            <p className="text-sm text-stone-500 leading-relaxed">{f.text}</p>
          </Link>
        ))}
      </section>
    </div>
  );
}
