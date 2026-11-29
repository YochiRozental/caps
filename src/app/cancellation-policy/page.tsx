import { LegalDocumentPage, legalDocumentMetadata } from "@/components/legal/legal-document-page";

export const metadata = legalDocumentMetadata("cancellation");

export default function Page() {
  return <LegalDocumentPage docKey="cancellation" />;
}
