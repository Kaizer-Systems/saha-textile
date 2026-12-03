---
title: Settings › Document formats
wide: true
description: How every printable document is laid out — one active format per document, the format builder, the renderer that turns a format and a document into HTML and PDF, and which screens print on it.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-03'
source_of_truth:
    - packages/contracts/src/document-formats.ts
    - packages/core-domain/src/documents/specs.ts
    - packages/core-domain/src/documents/formats.ts
    - packages/adapters-db-mongo/src/models/purchasing.model.ts
    - packages/adapters-db-mongo/src/repositories/document-format.repository.ts
    - packages/adapters-db-mongo/src/migrations/document-formats.ts
    - packages/adapters-db-mongo/src/migrations/document-formats-signatures.ts
    - packages/adapters-db-mongo/src/models/bank.model.ts
    - apps/api/src/documents
    - packages/core-domain/src/documents/words.ts
    - apps/admin/src/app/features/setting/document-formats
---

# Settings › Document formats

A **document format** is the layout one kind of document prints with: its blocks in order, each block showing only fields that document has, plus the paper (A4, A5 or an 80 mm counter roll). Formats are data in the `documentFormats` collection (`DocumentFormatModel` in `models/purchasing.model.ts`), so the same record feeds the builder's preview, the PDF and every print.

## Documents

Twenty documents, in five groups:

| Group              | Documents                                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Sales              | Tax invoice, Credit note, Debit note, Receipt voucher, Refund voucher, Delivery challan                              |
| Orders and parcels | Packing slip, Return note                                                                                            |
| Purchases          | Purchase order, Goods receipt (purchase entry), Purchase return note, Self-invoice (reverse charge), Payment voucher |
| Stock and accounts | Stock adjustment, Stock count sheet, Opening stock, Journal voucher                                                  |
| Payroll            | Payslip, Salary revision letter, Form 16 Part B                                                                      |

`DOCUMENT_SPECS` in core lists, for each document, the blocks it may hold and each block's fields. **Locked fields** are the ones the law needs (GSTIN, HSN, the tax split, place of supply, the document number and date); they stay ticked. **Required blocks** (seller, details, lines, totals, signature on GST documents) can't be hidden. A block type appears once per format, except text blocks.

Block types: logo and seller, title and copy label, document details, addresses, e-invoice (IRN, ack, QR), e-way bill, items table, HSN summary, totals and round off, amount in words, payment, notes (a field of the document such as its reason), text (words the shop types), letter wording (the salary revision letter's own words), declaration and signature, footer and page numbers, and the payslip's own tables.

## Contact details, letters and signatures

- **Phone and email in the heading.** Every document's logo-and-seller block has a **Phone** and an **Email** tick, each with the format's own value. Left empty, they print the shop's (Settings › Shop details); a payroll document's email starts as `accounts@` at the shop's email domain, since payslips and letters are for staff, not customers. Untick both and the line goes.
- **The payslip's income tax rows.** Each row has its own tick: salary for the year, exemptions and deductions, taxable income, tax by the slabs, the rebate under section 87A, the surcharge, marginal relief, the cess, the tax for the year, what was deducted before this month and the months left. The slab tax, rebate, surcharge, relief and cess print only when not nil; when the year's tax is nil, "No income tax this year" stands in their place. The run keeps these figures, so a reprint never changes. The ESI number prints only for someone who pays ESI that month.
- **The salary revision letter.** Its title prints "With effect from 1 Apr 2027" (the letter's own date when ticked), the table's new column is headed with that date, and the **Letter wording** block holds the greeting and the sentence before the table, with `{name}` and `{date}` filled in, and the closing printed above the signature.
- **Signatures.** A document whose type has an authorised signatory place (the tax invoice, the notes and vouchers, the purchase order and return note, the payslip, the letter and Form 16) has the switch **Signed by an authorised signatory**. On, the block takes the signatory's name and designation, a signature image and its size on paper (Small 36 × 12 mm, Standard 45 × 15 mm, Large 54 × 18 mm; four-fifths of that on the 80 mm roll). The image is stamped over the line; without one, a blank line prints to sign by hand. Where the law needs a signature, the switch stays on. Off, the format prints the **computer-made line**, ticked by default, in its own words or ours ("This is a computer-generated document and needs no signature."; "This is a computer-generated document." where people still sign lines by hand). Lines a person signs by hand (Packed by, Received by, Counted by, Checked by, Prepared by, Approved by) never take an image. The return note has a signature block for its computer-made line. The footer prints no sentence of its own.
- **Saving a signature.** **Upload signature** opens the picker in the browser: the scan never leaves the device. A wide 3 : 1 box sits over the picture; drag the picture, drag the box, or click to centre the box; zoom with the buttons, the slider, the wheel or two fingers. Confirm cuts out only the box at 900 × 300 px with the near-white paper made clear and saves that PNG in private storage (`document-signatures/<id>.png`, collection `documentSignatures`). **Use a saved signature** lists every saved signature with the formats using it, and points this format at the same file. **Remove** takes it off this format only.
- **Who and when.** Only a super admin (the Administrator role) saves, uses or removes a signature (`document_signature_super_admin_only`), and each change goes in the audit log (`document_format.signature.save`, `.use`, `.remove`). Saving a format keeps its stored signature whatever the builder sends. Each signature block keeps when each signature began, so a reprint uses the signature its document was issued with; a document with no issue date prints today's.
- **Endpoints.** `GET /admin/document-formats/signatures` (the list, signed 10-minute image addresses and `mayChange`), `POST /admin/document-formats/signatures` (`{ png, name, title }`, refused unless it is a 900 × 300 PNG of 600 KB or less), `PUT /admin/document-formats/:id/signature` (`{ blockId, signatureId | null }`).
- **Stored formats.** The release step `0020-document-formats-signatures` adds to a stored format the phone and email ticks, the payslip's tax row ticks, the computer-made line's tick, the letter's wording block and the return note's signature block, keeping everything else they chose.

## One active format per document

Exactly one format per document is active. A partial unique index on `doc` where `active: true` enforces it, and switching runs in one transaction: the old format goes off, the new one on.

- **Switch on** (`POST /admin/document-formats/:id/switch-on`) answers with the format that went off, and the page says "Tax invoice now prints with "Compact". "Saha Textile standard" was switched off."
- **Delete** (`DELETE /admin/document-formats/:id`) removes a format that is not in use. It is refused with `document_format_delete_active` for the active format, `document_format_delete_seeded` for a format Saha Textile seeds (copy it instead) and `document_format_delete_only_format` for the last format a document has. The row's delete icon shows only for a switched-off, non-seeded format on a document with more than one format.
- **Switch off** (`POST …/switch-off`) is always refused with a reason the page shows under that document's table: `document_format_only_format` (make another layout first) or `document_format_switch_another`.

The release step `0016-document-formats` seeds **Saha Textile standard** for every document (switched on) and, for the tax invoice, **Compact** (A5) and **Counter receipt** (80 mm roll), and for the payslip **Compact** (A5), all switched off. It never overwrites a stored format and never takes "active" from a document that already has one.

Every document has a saved format: no format prints from code alone. When a document type has no format on a set of books, **Saha Textile standard** is saved and switched on, made from its type as the release step makes the others, the first time Settings › Document formats is opened or the document is printed. Two requests doing this at the same moment save it once. A document that still has no format to print from is refused as `document_format_missing` (503).

## The page (`/setting/document-formats`)

One table per document under its group, with "numbers like TI/26-27/000001" from Settings › Document numbers and "N formats · exactly one active". Each row: name, paper, about, last changed, the switch with an Active or Off pill, and four actions — preview the example as a PDF, edit (opens the builder), make a copy (switched off) and download the example PDF.

**Make New Layout** asks which document (the Payroll group included) and whether to start from our format or blank, then opens the builder on the new, inactive layout. A blank start holds only the required blocks with their locked fields; the builder offers the rest under **More blocks**.

Reading needs `setting.index`; every change needs `setting.edit`.

## The format builder (`/setting/document-formats/:id`)

- **Left:** the layout's blocks. Drag to reorder (CDK drag and drop), the eye hides or shows a block, a lock marks a block the document needs. **Add a text block** inserts one above the signature; text blocks can be removed.
- **Middle:** the page as it prints. After each change the builder posts the unsaved blocks, and the block chosen, to `POST /admin/document-formats/:id/preview`; the server draws the document's worked example and the builder shows that HTML in a frame where no scripts run. A chosen signature block shows its box outlined at the size it prints, with the size beside it; clicking the signature area on the page chooses that block.
- **Right:** the chosen block's settings — its fields in the document's own order (locked ones ticked and disabled), and for the items table of a document that prints sets, the fixed set rows and text sizes for heading rows, piece rows and free items. With no block chosen: the layout's name, about and paper.
- **Draft / Saved**, **Preview PDF** (the unsaved layout as a PDF) and **Save format** (`PUT /admin/document-formats/:id` with the version it opened; a clash answers `document_format_changed`).

The server checks every save and preview with `checkFormatBlocks`: unknown blocks, fields the document doesn't have, a locked field left off, a required block hidden or missing, a block twice, an id twice.

## The renderer

`apps/api/src/documents/document-html.ts` turns a format and a document's data (`DocumentData`: values, address boxes, rows, totals, signatures) into one HTML page:

- the paper as a CSS `@page` rule; page numbers ("Page 1 of 2") and, on pages after the first, a running header with the document, its number and the shop;
- a set as a heading row with no amount or tax and its price in words, its pieces indented with their own HSN and tax ("share of set"), free items in green italics at ₹0 with the printed price struck, extras tagged;
- totals closing with the total, round off just above it;
- every value escaped; the running header escapes quotes, backslashes and `<` for CSS.

PDFs go through `DocumentRendererPort` (the Chromium adapter) with the Brand Kit logo and the shop's fonts as in-memory files. The shop's own name, address and GSTIN come from Settings › Shop details.

## What prints on it

Each print asks `DocumentFormatsService.renderActive` (or `renderActiveCopies`) for the document's active format.

| Document                                            | Where                                                                        | Endpoint                                                                 |
| --------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Tax invoice                                         | The order's invoice card, the invoice page and the counter                   | `GET /admin/orders/:id/invoices/:invoiceId/pdf`                          |
| Credit note, return note                            | The Accounts lists, and the return's own page                                | `GET /admin/accounts/credit-notes/:id/pdf`, `GET /admin/returns/:id/pdf` |
| Refund voucher                                      | Accounts › Vouchers, refund vouchers tab                                     | `GET /admin/accounts/refund-vouchers/:id/pdf`                            |
| Self-invoice                                        | Accounts › Vouchers                                                          | `GET /admin/accounts/self-invoices/:id/pdf`                              |
| Payment voucher                                     | Accounts › Vouchers                                                          | `GET /admin/accounts/payment-vouchers/:id/pdf`                           |
| Packing slip                                        | Orders › Order › Pack list › **Print pack list**                             | `GET /admin/orders/:id/packing-slip`                                     |
| Purchase order                                      | Purchases › Purchase order PDF                                               | `GET /admin/purchase-orders/:id/pdf`                                     |
| Goods receipt                                       | Purchase entry PDF                                                           | purchasing prints                                                        |
| Debit note, delivery challan                        | Purchase return PDFs, and a debit note on the Accounts lists                 | purchasing prints, `GET /admin/accounts/debit-notes/:id/pdf`             |
| Receipt voucher (order)                             | Orders › Order › Payments, the printer beside the receipt number             | `GET /admin/orders/:id/payments/:paymentId/receipt`                      |
| Receipt voucher, journal voucher (business account) | Businesses › Business › Customer account, the printer beside an RC or JV row | `GET /admin/businesses/:id/documents/:documentId/pdf`                    |
| Stock adjustment                                    | Stock adjustment page                                                        | `GET /admin/stock/adjustments/:id/pdf`                                   |
| Stock count sheet                                   | Stock › Counts › Count, the printer beside the count number                  | `GET /admin/stock-counts/:id/sheet-pdf`                                  |
| Opening stock                                       | Stock › Opening stock › Posted loads, the printer beside each number         | `GET /admin/opening-stock/:id/pdf`                                       |
| Payslip                                             | Payroll › Runs                                                               | `GET /admin/payroll/runs/:month/payslips.pdf`                            |
| Salary revision letter                              | The employee's revisions                                                     | `GET /admin/payroll/employees/:id/revision/letter/:from`                 |
| Form 16 Part B                                      | The employee's Form 16 for a year                                            | `GET /admin/payroll/employees/:id/form16/:year`                          |

The accounts lists' picks bar prints the picked documents of one tab in one PDF, each from a new page, on that tab's format. A salary revision letter is kept as issued: it prints on the format it was issued with, which `activeFormat` and `renderWith` keep with the letter.

The packing slip prints the Pack list flat: every piece with a tick box and where it came from ("Peacock Blue set, piece 1", "Free with piece 1 of …", "Line 2"), and no prices.

## Limitations

- A receipt voucher prints the place of supply from the delivery State (outside India: 96) and the amount in words (`rupeesInWords`, core documents). A count sheet follows the count's blind rule: a counter who may not see expected figures gets none on paper. Opening stock prints cost and value only for `stock.cost`.
- No document type lets more than one format be switched on at once (`MULTI_ACTIVE_DOCS` is empty).
- The theme's invoice template remains in `purchasing/` as the fallback when no formats are present.
- HSN codes, rates and the GSTIN in the worked examples are examples.
