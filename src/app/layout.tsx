import type { Metadata } from "next";
import Link from "next/link";
import { LEGAL_DOCUMENTS, LEGAL_FOOTER_ORDER } from "@/content/legal";
import { Assistant, Frank_Ruhl_Libre } from "next/font/google";
import "./globals.css";
import { Providers } from "@/components/providers";
import { Sidebar } from "@/components/sidebar";
import { ContactBanner } from "@/components/contact-banner";
import { AnnouncementBar } from "@/components/announcement-bar";
import { ClosureWatcher } from "@/components/closure-watcher";
import { SkipLink } from "@/components/a11y/skip-link";
import { AccessibilityMenu } from "@/components/a11y/accessibility-menu";
import { A11Y_BOOT_SCRIPT } from "@/lib/a11y/boot-script";
import { SITE_URL, SITE_NAME, SITE_TITLE, SITE_DESCRIPTION, isIndexableSite } from "@/lib/site";
import { getShiftsProvider } from "@/lib/shifts/gate";
import { getFinanceProvider } from "@/lib/finance/gate";

const assistant = Assistant({
  variable: "--font-assistant",
  subsets: ["hebrew", "latin"],
});

const frankRuhl = Frank_Ruhl_Libre({
  variable: "--font-frank",
  subsets: ["hebrew", "latin"],
  weight: ["500", "700"],
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_TITLE, template: `%s | ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  robots: isIndexableSite() ? { index: true, follow: true } : { index: false, follow: false },
  openGraph: {
    type: "website",
    locale: "he_IL",
    siteName: SITE_NAME,
    url: "/",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
  twitter: { card: "summary_large_image", title: SITE_TITLE, description: SITE_DESCRIPTION },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  const showShifts = getShiftsProvider() !== null;
  const showFinance = getFinanceProvider() !== null;

  return (
    <html
      lang="he-IL"
      dir="rtl"
      suppressHydrationWarning
      className={`${assistant.variable} ${frankRuhl.variable} h-full antialiased`}
    >
      <head>
        {/* מחיל העדפות נגישות לפני הציור הראשון (מונע הבהוב). ראו src/lib/a11y */}
        <script dangerouslySetInnerHTML={{ __html: A11Y_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-full text-stone-800 font-sans">
        <SkipLink />
        <Providers>
          <AnnouncementBar />
          <Sidebar showShifts={showShifts} showFinance={showFinance}>
            <main id="main-content" tabIndex={-1} className="flex-1 w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10">
              {children}
            </main>
            <section id="contact" className="scroll-mt-24">
              <ContactBanner />
            </section>
            <footer className="border-t border-cream-200/80 bg-white/40">
              <div className="w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-stone-400">
                <span className="font-display text-sm text-stone-600">
                  הקפסולה
                </span>
                <span>הבית שלך לפגישות עסקיות · מערכת ניהול קליניקות</span>
              </div>
              <nav aria-label="מידע משפטי" className="w-full mx-auto px-4 sm:px-6 lg:px-8 pb-6 -mt-2">
                <ul className="flex flex-wrap items-center justify-center sm:justify-start gap-x-5 gap-y-2 text-xs">
                  {LEGAL_FOOTER_ORDER.map((k) => (
                    <li key={k}>
                      <Link href={LEGAL_DOCUMENTS[k].path} className="text-stone-500 hover:text-brand-700 hover:underline underline-offset-2">
                        {LEGAL_DOCUMENTS[k].footerLabel}
                      </Link>
                    </li>
                  ))}
                  <li>
                    <Link href="/cancel-transaction" className="font-semibold text-brand-700 hover:underline underline-offset-2">
                      ביטול עסקה
                    </Link>
                  </li>
                </ul>
              </nav>
            </footer>
          </Sidebar>
        </Providers>
        <AccessibilityMenu />
        <ClosureWatcher />
      </body>
    </html>
  );
}
