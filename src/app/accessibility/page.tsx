import { LegalDocumentPage, legalDocumentMetadata } from "@/components/legal/legal-document-page";

export const metadata = legalDocumentMetadata("accessibility");

export default function Page() {
  return <LegalDocumentPage docKey="accessibility" />;
}
