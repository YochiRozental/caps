import type { Metadata } from "next";
import Link from "next/link";
import { LEGAL_DOCUMENTS, LEGAL_FOOTER_ORDER, type LegalDocKey } from "@/content/legal";
import { BrandHeader } from "@/components/ui";
import { LegalBlocks, LegalSectionView } from "@/components/legal/legal-text";

export function legalDocumentMetadata(key: LegalDocKey): Metadata {
  const d = LEGAL_DOCUMENTS[key];
  return { title: d.metaTitle, alternates: { canonical: d.path } };
}

/** עמוד מסמך משפטי: כותרת, תוכן עניינים, הסעיפים כלשונם וקישורים לשאר המסמכים */
export function LegalDocumentPage({ docKey }: { docKey: LegalDocKey }) {
  const { doc } = LEGAL_DOCUMENTS[docKey];
  const others = LEGAL_FOOTER_ORDER.filter((k) => k !== docKey);

  return (
    <div className="max-w-3xl mx-auto">
      <BrandHeader eyebrow="מידע משפטי" title={doc.title} subtitle={doc.updated ? `עדכון אחרון: ${doc.updated}` : undefined} />

      <article className="card p-5 sm:p-10 text-stone-700 leading-relaxed text-[0.95rem] sm:text-base">
        {doc.intro.length > 0 && (
          <div className="space-y-3 mb-8">
            <LegalBlocks blocks={doc.intro} />
          </div>
        )}

        {doc.sections.length > 3 && (
          <nav aria-label="תוכן העניינים" className="mb-8 rounded-2xl bg-cream-50 ring-1 ring-cream-200 p-4 sm:p-5">
            <p className="text-xs font-semibold tracking-wide text-bronze-600 mb-2">תוכן העניינים</p>
            <ol className="grid gap-x-6 gap-y-1 sm:grid-cols-2 text-sm list-none ps-0">
              {doc.sections.map((s) => (
                <li key={s.id}>
                  <a href={`#${s.id}`} className="text-brand-700 hover:underline">
                    {s.heading}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        )}

        <div className="space-y-8">
          {doc.sections.map((s) => (
            <LegalSectionView key={s.id} section={s} />
          ))}
        </div>
      </article>

      <nav aria-label="מסמכים נוספים" className="mt-6 flex flex-wrap gap-2">
        {others.map((k) => (
          <Link key={k} href={LEGAL_DOCUMENTS[k].path} className="btn btn-secondary btn-sm">
            {LEGAL_DOCUMENTS[k].footerLabel}
          </Link>
        ))}
      </nav>
    </div>
  );
}
