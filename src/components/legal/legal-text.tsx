import Link from "next/link";
import { Fragment } from "react";
import { LEGAL_DOCUMENTS, LEGAL_EXCERPTS, type LegalDocKey } from "@/content/legal";
import { LEGAL_NOTICES, type LegalNoticeKey } from "@/content/legal/notices";
import { linkifyLegalText, pickSections, type LegalBlock, type LegalSection } from "@/lib/legal-documents";

/**
 * רכיבי תצוגה למסמכים המשפטיים. ללא hooks, ולכן ניתנים לשימוש גם ברכיבי שרת וגם בתוך רכיבי לקוח.
 * הנוסח עצמו מגיע מ-src/content/legal; כאן רק מבנה ועיצוב.
 */

const linkClass = "text-brand-700 font-semibold underline underline-offset-2 hover:text-brand-800";

export function LegalRichText({ text }: { text: string }) {
  return (
    <>
      {linkifyLegalText(text).map((p, i) =>
        p.kind === "text" ? (
          <Fragment key={i}>{p.text}</Fragment>
        ) : (
          <a
            key={i}
            href={p.href}
            className={linkClass}
            dir="ltr"
            {...(p.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          >
            {p.text}
          </a>
        ),
      )}
    </>
  );
}

export function LegalBlocks({ blocks }: { blocks: LegalBlock[] }) {
  return (
    <>
      {blocks.map((b, i) =>
        b.kind === "p" ? (
          <p key={i}>
            <LegalRichText text={b.text} />
          </p>
        ) : b.kind === "ol" ? (
          <ol key={i} className="space-y-2 list-none ps-0">
            {b.items.map((item) => (
              <li key={item.n} className="flex gap-2.5">
                <span className="shrink-0 min-w-6 font-semibold text-bronze-600 tabular-nums" aria-hidden="true">
                  {item.n}.
                </span>
                <span>
                  <span className="sr-only">{item.n}. </span>
                  <LegalRichText text={item.text} />
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <ul key={i} className="space-y-1.5 list-disc ps-5 marker:text-bronze-400">
            {b.items.map((item, j) => (
              <li key={j}>
                <LegalRichText text={item} />
              </li>
            ))}
          </ul>
        ),
      )}
    </>
  );
}

export function LegalSectionView({ section, headingLevel = 2 }: { section: LegalSection; headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section id={section.id} aria-labelledby={`${section.id}-title`} className="scroll-mt-24">
      <Heading
        id={`${section.id}-title`}
        className={headingLevel === 2 ? "font-display text-xl sm:text-2xl font-bold text-stone-900 mb-3" : "font-semibold text-stone-800 mb-1.5"}
      >
        {section.heading}
      </Heading>
      <div className="space-y-3">
        <LegalBlocks blocks={section.blocks} />
      </div>
    </section>
  );
}

/** קישור למסמך משפטי בתוך משפט. ברירת מחדל: נפתח בכרטיסייה חדשה, כדי לא לאבד הזמנה או תשלום שבתהליך */
export function LegalDocLink({ doc, newTab = true, className = linkClass }: { doc: LegalDocKey; newTab?: boolean; className?: string }) {
  const d = LEGAL_DOCUMENTS[doc];
  return (
    <Link href={d.path} className={className} {...(newTab ? { target: "_blank", rel: "noopener" } : {})}>
      {d.inlineLabel}
      {newTab && <span className="sr-only"> (נפתח בכרטיסייה חדשה)</span>}
    </Link>
  );
}

const TOKEN_RE = /\{(terms|privacy|cancellation|accessibility)\}/g;

/** הודעה מ-notices.ts, עם קישורים במקום מצייני המקום */
export function LegalNoticeText({ notice, linkClassName }: { notice: LegalNoticeKey; linkClassName?: string }) {
  const text: string = LEGAL_NOTICES[notice];
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    const start = m.index ?? 0;
    if (start > last) out.push(text.slice(last, start));
    out.push(<LegalDocLink key={start} doc={m[1] as LegalDocKey} className={linkClassName} />);
    last = start + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** הודעה לפני הזמנה/רכישה, עם הסעיפים הרלוונטיים כלשונם (נפתחים בלחיצה) */
export function LegalPolicyNotice({ kind, className = "" }: { kind: keyof typeof LEGAL_EXCERPTS; className?: string }) {
  const excerpts = LEGAL_EXCERPTS[kind].flatMap((e) => pickSections(LEGAL_DOCUMENTS[e.doc].doc, e.sections).map((s) => ({ doc: e.doc, section: s })));
  return (
    <div className={`rounded-xl bg-cream-50 ring-1 ring-cream-200 px-4 py-3 text-sm text-stone-600 ${className}`} data-testid={`legal-notice-${kind}`}>
      <p className="flex gap-2">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" aria-hidden="true" className="w-4 h-4 mt-0.5 shrink-0 text-bronze-500">
          <path d="M12 11v5M12 8h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
        </svg>
        <span>
          <LegalNoticeText notice={kind} />
        </span>
      </p>
      {excerpts.length > 0 && (
        <details className="mt-2 group">
          <summary className="cursor-pointer select-none text-brand-700 font-semibold text-xs hover:underline">{LEGAL_NOTICES.excerptsToggle}</summary>
          <div className="mt-3 space-y-4 text-stone-600 leading-relaxed">
            {excerpts.map(({ doc, section }) => (
              <div key={`${doc}-${section.id}`}>
                <p className="text-xs text-stone-400 mb-1">{LEGAL_DOCUMENTS[doc].doc.title}</p>
                <LegalSectionView section={section} headingLevel={3} />
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/** הודעת איסוף מידע קצרה ליד טפסים שאוספים פרטים אישיים */
const PRIVACY_NOTICE_BY_VARIANT = { account: "accountPrivacy", contact: "contactPrivacy", cancellation: "cancellationPrivacy" } as const;

export function PrivacyCollectionNotice({ variant, tone = "light" }: { variant: keyof typeof PRIVACY_NOTICE_BY_VARIANT; tone?: "light" | "dark" }) {
  const dark = tone === "dark";
  return (
    <p className={`text-xs leading-relaxed ${dark ? "text-white/60" : "text-stone-500"}`} data-testid={`privacy-notice-${variant}`}>
      <LegalNoticeText
        notice={PRIVACY_NOTICE_BY_VARIANT[variant]}
        linkClassName={dark ? "underline underline-offset-2 text-bronze-200 hover:text-bronze-100" : linkClass}
      />
    </p>
  );
}
