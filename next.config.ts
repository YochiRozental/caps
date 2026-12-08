import type { NextConfig } from "next";

/**
 * CSP במצב Report-Only בלבד (לא חוסם דבר): מדווח הפרות ל-/api/csp-report כדי לאמת תאימות עם Google OAuth, Grow (iframe התשלום),
 * Cloudinary והגלריה לפני אכיפה. 'unsafe-inline' בסקריפטים נדרש כרגע ע"י סקריפט ה-boot של הנגישות והסקריפטים של Next; מעבר ל-nonce
 * הוא שלב נפרד. לאחר תקופת מעקב נקייה מדווחים: מעבר ל-Content-Security-Policy (אכיפה) ושיפור script-src.
 */
const isDev = process.env.NODE_ENV !== "production";
const cspReportOnly = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://res.cloudinary.com",
  "font-src 'self' data:",
  "media-src 'self' https://res.cloudinary.com",
  "connect-src 'self' https://api.cloudinary.com https://res.cloudinary.com",
  // דף התשלום של Grow בתוך iframe (החי והסנדבוקס)
  "frame-src 'self' https://*.grow.link https://*.meshulam.co.il https://*.grow.website",
  "form-action 'self' https://accounts.google.com",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "report-uri /api/csp-report",
].join("; ");

const securityHeaders = [
  // HTTPS בלבד לשנה. בכוונה בלי includeSubDomains/preload: תת-דומיינים אחרים של caps.co.il (מייל, שירותים) לא נבדקו
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // SAMEORIGIN ולא DENY: עמוד החזרה מהתשלום נטען בתוך ה-iframe של האתר עצמו
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  // בלי payment: דף התשלום של Grow ב-iframe נשען על allow="payment"
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), usb=(), interest-cohort=()" },
  { key: "Content-Security-Policy-Report-Only", value: cspReportOnly },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  images: {
    // תמונות גלריית הקליניקות מאוחסנות ב-Cloudinary
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
        pathname: "/**",
      },
    ],
  },
};

export default nextConfig;
