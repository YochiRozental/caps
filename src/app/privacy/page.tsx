import { LegalDocumentPage, legalDocumentMetadata } from "@/components/legal/legal-document-page";

export const metadata = legalDocumentMetadata("privacy");

export default function Page() {
  return <LegalDocumentPage docKey="privacy" />;
}
