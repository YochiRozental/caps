# Legal documents

Each `*.ts` file in this folder holds one legal document as plain text. To update a document, edit
its text only. The pages, footer and notices pick the new version up without any code changes.

Text format (parsed by `src/lib/legal-documents.ts`):

- `# ` title line (first line).
- `עדכון אחרון: <date>` last-updated line.
- `## ` section heading. A leading number (`## 2. ...`) becomes the section number and its anchor
  (`#section-2`), which the booking and purchase notices use to quote sections.
- `1. ` numbered clause. The number is kept exactly as written.
- `* ` bullet.
- Any other line is its own paragraph. A blank line ends a list.
- Emails, `https://` links and phone numbers like `053-4841223` become links automatically.

Do not use the backtick character or the sequence dollar sign plus opening brace in the text.

`notices.ts` holds the short UI notices (acknowledgment checkbox, privacy collection notice, booking
and purchase notices). Those are interface text, not part of the supplied legal documents.
`index.ts` lists the documents, their routes and footer labels, and which sections each notice quotes.
