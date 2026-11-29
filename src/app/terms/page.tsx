import { LegalDocumentPage, legalDocumentMetadata } from "@/components/legal/legal-document-page";

export const metadata = legalDocumentMetadata("terms");

export default function Page() {
  return <LegalDocumentPage docKey="terms" />;
}
