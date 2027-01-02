---
title: Document formats
wide: true
description: How every printable document is laid out — one active format per document, the format builder, the renderer that turns a format and a document into HTML and PDF, and which screens print on it.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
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

# Document formats

A **document format** is the layout one kind of document prints with: its blocks in order, each block showing only fields that document has, plus the paper (A4, A5 or an 80 mm counter roll). Formats are data in the `documentFormats` collection (`DocumentFormatModel` in `models/purchasing.model.ts`), so the same record feeds the builder's preview, the PDF and every print. Each format makes one output, set when the format is made: a PDF or, for a financial statement only, an Excel workbook (`output`: `pdf` or `xlsx`; a format stored without one makes a PDF). Formats are listed and built on **Settings › Document formats** (`/setting/document-formats`).

## Documents

There are twenty-seven documents, in six groups:

| Group               | Documents                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Sales               | Tax invoice, Credit note, Debit note, Supplementary invoice, Commercial credit or debit note, Receipt voucher, Refund voucher, Delivery challan |
| Orders and parcels  | Stock-out note, Packing slip, Return note                                                                                                       |
| Purchases           | Purchase order, Goods receipt (purchase entry), Purchase return note, Self-invoice (reverse charge), Payment voucher                            |
| Stock and accounts  | Stock adjustment, Stock count sheet, Opening stock, Journal voucher                                                                             |
| Payroll             | Payslip, Salary revision letter, Form 16 Part B, Sales commission statement                                                                     |
| Accounts statements | Profit and loss, Balance sheet, P&L by location (each with a PDF format and an Excel format)                                                    |

`DOCUMENT_SPECS` in core lists, for each document, the blocks it may hold and each block's fields. **Locked fields** are the ones the law needs (GSTIN, HSN, the tax split, place of supply, the document number and date); they stay ticked. **Required blocks** (seller, details, lines, totals, signature on GST documents) can't be hidden. A block type appears once per format, except text blocks.

The block types are logo and seller, title and copy label, document details, addresses, e-invoice (IRN, ack, QR), e-way bill, items table, HSN summary, totals and round off, amount in words, payment (on a tax invoice, [how it was paid](../accounts/tax-invoices.md#the-payment-line)), notes (a field of the document such as its reason), text (words the shop types), letter wording (the salary revision letter's own words), declaration and signature, footer and page numbers, and the payslip's own tables.

## Each document's own location

A document prints the details of the location it belongs to, never a fixed text in its format and never the location of the person printing it. The seller block (logo and seller) has a tick for each line, each filled when the document prints from its source:

| Line                                                 | Source                                                                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Legal name, with the former one under it             | the company (Settings › Company); the former name by the rules below                                                                    |
| Name (as the location says, or always the company's) | the location's **Name on its documents**: the company's trade name, or its own name under the company's                                 |
| Address, city, PIN; State and State code             | the location                                                                                                                            |
| GSTIN and its registered name                        | the location's GST registration; a location without one bills under the principal place's (the GST registration of Shop details' GSTIN) |
| Phone, Email                                         | the location; a location without its own prints the company's (Shop details)                                                            |
| Shops & Establishment no.                            | the location                                                                                                                            |
| PAN                                                  | the company; when none is saved, the PAN inside the GSTIN printed                                                                       |

On a GST document (tax invoice, credit and debit notes, receipt, refund voucher, delivery challan, self-invoice) the lines the law needs stay ticked, and the seeded **Saha Textile standard** format also ticks the PAN. Which lines those are is dated rule data, not code: the document-line rule set `RS-DOC-FIELDS`, kept under Settings › Accounts templates. Each entry names a line, the days it applies and one of two states:

- **locked**: always printed and never unticked. The legal name, address, State and GSTIN are locked under CGST rule 46, from 1 July 2017.
- **ticked**: on in the standard format, and may be unticked. The PAN is ticked.

One entry names its own papers: a private limited or one person company that changed its name prints "formerly …" under the legal name for two years (Companies Act s.12(3)), on the commercial note, return note, packing slip, purchase order, purchase return note, payment voucher, salary revision letter, payslip and commission statement ([When a detail changes](./detail-changes.md#which-detail-a-paper-reads)).

Core `specOn(doc, rules)` lays the entries over the seller block for one day. The builder, a save (`checkFormatBlocks`), a format being made (`ourBlocks`, `blankBlocks`) and the starter formats read the rules of the current day. A document prints by its own issue day (`printedBlocks`): a line the rules lock from a later day prints on every document issued from that day, whatever the stored format ticks, and a document issued earlier prints as the format was saved. The release steps that write formats (`0016-document-formats`, `0025-documents-at-their-own-location`) read the rule set as the API does, through `documentLineRules`: the installed version, else the library's newest. Without the rule set, nothing in the seller block is locked by law.

A payroll document keeps its own phone and email; other documents print their location's. The footer's **Subject to … jurisdiction** tick prints the location's jurisdiction when it has one. A location that names a saved signature in **Signs its documents** stamps it on a signed format, with that signature's name and title.

Which location a document takes:

| Document                                                                                       | Location                                                  |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Tax invoice (and the counter's), credit and debit note, supplementary invoice, commercial note | the invoice's or note's own location and GST registration |
| Receipt, packing slip, dispute receipt                                                         | the order's ship-from location; a counter sale's store    |
| Return note                                                                                    | its invoice's location                                    |
| Refund voucher, self-invoice, payment voucher                                                  | their own location (where the bill is booked)             |
| Purchase order                                                                                 | the Deliver-to location                                   |
| Goods receipt; purchase return and its challan                                                 | received at; sent from                                    |
| Stock adjustment, count, opening stock                                                         | their own location                                        |
| Transfer challan and branch invoice                                                            | the sender (the receiver prints in the address box)       |
| Payslip, salary revision letter                                                                | the person's work location                                |
| Form 16 Part B                                                                                 | the company (under the TAN)                               |
| Sales commission statement                                                                     | the person's work location, as it is on the day of print  |
| Business receipts and journals, anything that records no location                              | the default stock location                                |

**Kept as issued.** The names of the company and of each registration, and each location's name, address, State and registration, are kept with the day they held from ([When a detail changes](./detail-changes.md)); a location's phone, email, jurisdiction and signature follow its saved versions (`locationVersions`). A document reads what held on the day it carries, as it was known when it was issued: a document dated before it was typed, such as a leaf of a bill book, takes the details of its own day. The first print after the issue keeps them in `documentIssuers` (key `<document>:<id>`), and later prints use that copy, so no later change reaches an issued document. A draft's print keeps nothing. A purchase entry's goods receipt and a purchase return's papers are issued when the entry is posted and the return sent. A purchase paper also keeps the supplier as it was issued to them ([Purchases and stock](./purchases-and-stock.md#purchase-papers-keep-their-parties-as-issued)). A document never issued (a draft purchase order, a builder preview) and a working paper (the packing slip, Form 16) print the details of the day they print. The builder's **Preview as** picks the location whose details fill the preview (empty: the default stock location).

The location form (Settings › Locations › a location, Address and contact) holds **Email on its documents** (blank: the company's), **Jurisdiction** (printed "Subject to Kolkata jurisdiction"), **Signs its documents** (a saved signature, or the company's) and **Name on its documents**.

Release step `0025-documents-at-their-own-location` converts a stored format's single seller tick into the seller lines, keeps its logo, phone and email ticks, and adds the jurisdiction tick. It also stores each location's details as that location's first version, so a document issued before the step prints as it did.

## Contact details, letters and signatures

- **Phone and email in the heading.** Every document's logo-and-seller block has a **Phone** and an **Email** tick. They print the document's location's (else the company's); a payroll document's format may hold its own, and its email starts as `accounts@` at the shop's email domain, since payslips and letters are for staff, not customers. With both unticked, the line is left out.
- **The payslip's income tax rows.** Each row has its own tick: salary for the year, exemptions and deductions, taxable income, tax by the slabs, the rebate under section 87A, the surcharge, marginal relief, the cess, the tax for the year, what was deducted before this month and the months left. The slab tax, rebate, surcharge, relief and cess print only when not nil; when the year's tax is nil, "No income tax this year" stands in their place. The run keeps these figures, and the salary, designation, department, workplace, leaving date and account beside them, so a reprint never changes. The ESI number prints only for someone who pays ESI that month.
- **The salary revision letter.** Its title prints "With effect from 1 Apr 2027" (the letter's own date when ticked), the table's new column is headed with that date, and the **Letter wording** block holds the greeting and the sentence before the table, with `{name}` and `{date}` filled in, and the closing printed above the signature.
- **Signatures.** A document whose type has an authorised signatory place (the tax invoice, the notes and vouchers, the purchase order and return note, the payslip, the letter and Form 16) has the switch **Signed by an authorised signatory**. On, the block takes the signatory's name and designation, a signature image and its size on paper (Small 36 × 12 mm, Standard 45 × 15 mm, Large 54 × 18 mm; four-fifths of that on the 80 mm roll). The image is stamped over the line; without one, a blank line prints to sign by hand. Where the law needs a signature, the switch stays on. Off, the format prints the **computer-made line**, ticked by default, in the format's own words or the standard ones ("This is a computer-generated document and needs no signature."; "This is a computer-generated document." on a document with lines that people sign by hand). Lines a person signs by hand (Packed by, Received by, Counted by, Checked by, Prepared by, Approved by) never take an image. The return note has a signature block for its computer-made line. The footer prints no sentence of its own.
- **Saving a signature.** **Upload signature** opens the picker in the browser: the scan never leaves the device. A wide 3 : 1 box sits over the picture; drag the picture, drag the box, or click to centre the box; zoom with the buttons, the slider, the wheel or two fingers. Confirm cuts out only the box at 900 × 300 px with the near-white paper made clear and saves that PNG in private storage (`document-signatures/<id>.png`, collection `documentSignatures`). The file is there before its record; saved twice at the same moment, it is the same file. **Use a saved signature** lists every saved signature with the formats using it, and points this format at the same file. **Remove** takes it off this format only.
- **Who and when.** Only a super admin (the Administrator role) saves, uses or removes a signature (`document_signature_super_admin_only`), and each change goes in the audit log (`document_format.signature.save`, `.use`, `.remove`). Saving a format keeps its stored signature whatever the builder sends. Each signature block keeps when each signature began, so a reprint uses the signature its document was issued with; a document with no issue date prints the current signature. Switching on another format takes that history along, so an old document printed on the new layout still carries its own signature.
- **Endpoints.** `GET /admin/document-formats/signatures` (the list, signed 10-minute image addresses and `mayChange`), `POST /admin/document-formats/signatures` (`{ png, name, title }`, refused unless it is a 900 × 300 PNG of 600 KB or less), `PUT /admin/document-formats/:id/signature` (`{ blockId, signatureId | null }`).
- **Stored formats.** The release step `0020-document-formats-signatures` adds to a stored format the phone and email ticks, the payslip's tax row ticks, the computer-made line's tick, the letter's wording block and the return note's signature block. Every other choice in the format stays as it is.

## One active format per document and output

Exactly one format per document and output is active: one PDF format for every document, and for a financial statement one PDF format and one Excel format. A partial unique index on `doc` and `output` where `active: true` enforces it, and switching runs in one transaction: the old format of the same output goes off, the new one on.

- **Switch on** (`POST /admin/document-formats/:id/switch-on`) answers with the format that went off, and the page names both: "Tax invoice now prints with "Compact". "Saha Textile standard" was switched off."
- **Delete** (`DELETE /admin/document-formats/:id`) removes a format that is not in use. It is refused with `document_format_delete_active` for the active format, `document_format_delete_seeded` for a format Saha Textile seeds (copy it instead) and `document_format_delete_only_format` for the last format a document has. The row's delete icon shows only for a switched-off, non-seeded format on a document with more than one format.
- **Switch off** (`POST …/switch-off`) is always refused with a reason the page shows under that document's table: `document_format_only_format` (make another layout first) or `document_format_switch_another`.

The release step `0016-document-formats` seeds **Saha Textile standard** for every document (switched on) and, for the tax invoice, **Compact** (A5) and **Counter receipt** (80 mm roll), and for the payslip **Compact** (A5), all switched off. It never overwrites a stored format and never takes "active" from a document that has an active format.

Every document has a saved format: no format prints from code alone. When a document type has no format on a set of books, **Saha Textile standard** is saved and switched on, made from its type as the release step makes the others, the first time Settings › Document formats is opened or the document is printed. Two requests doing this at the same moment save it once. A document left with no format to print from is refused as `document_format_missing` (503).

### How a refusal is said

Every refusal of the formats and their signatures travels as a code in the answer's `issues`, and the admin says it once, in the reader's language (`DOCUMENT_FORMATS_PAGES` in `core/accounts/page-refusals.ts`, words `docf_problem_<code>`). A layout refused by its own check answers one issue per mistake, each with its field, and the builder lists them above the page; any other refusal of a save, a copy, a signature or a PDF is said in the notice. A page that prints a document says `documents_unavailable` and `document_format_missing` in the same words. `pnpm check:refusal-words` fails when a code has no words.

## The page (`/setting/document-formats`)

One table per document under its group, with "numbers like TI/26-27/000001" from Settings › Document numbers and "N formats · exactly one active". Each row: name, paper, about, last changed, the switch with an Active or Off pill, and four actions — preview the example as a PDF, edit (opens the builder), make a copy (switched off) and download the example PDF.

**Make New Layout** asks which document (the Payroll and Accounts statements groups included), for a statement whether it **Makes** a PDF or an Excel workbook, and whether to start from **Our format** or from blank, then opens the builder on the layout it made, switched off. A blank start holds only the required blocks with their locked fields; the builder offers the rest under **More blocks**. Making an Excel format of any other document is refused (`document_format_output_unknown`).

The Accounts statements group is one table: each statement's name on its first row, the format's name with a **PDF** or **Excel** badge. The eye and download of an Excel format save the workbook.

Reading needs `setting.index`; every change needs `setting.edit`. Making, saving, switching on and deleting a format each write a line to the audit trail in the same transaction (`settings.document_format.create`, `.update`, `.switch_on`, `.remove`).

## The format builder (`/setting/document-formats/:id`)

- **Left:** the layout's blocks. Drag to reorder (CDK drag and drop), the eye hides or shows a block, a lock marks a block the document needs. **Add a text block** inserts one above the signature; text blocks can be removed.
- **Middle:** the page as it prints. After each change the builder posts the unsaved blocks, and the block chosen, to `POST /admin/document-formats/:id/preview`; the server draws the document's worked example and the builder shows that HTML in a frame where no scripts run. A chosen signature block shows its box outlined at the size it prints, with the size beside it; clicking the signature area on the page chooses that block.
- **Right:** the chosen block's settings — its fields in the document's own order (locked ones ticked and disabled), and for the items table of a document that prints sets, the fixed set rows and text sizes for heading rows, piece rows and free items. With no block chosen: the layout's name, about and paper.
- **Draft / Saved**, **Preview PDF** (the unsaved layout as a PDF) and **Save format** (`PUT /admin/document-formats/:id` with the version it opened; a clash answers `document_format_changed`).

The server checks every save and preview with `checkFormatBlocks`: unknown blocks, fields the document doesn't have, a locked field left off, a required block hidden or missing, a block twice, an id twice, a block of the other output (`wrong_output`), and for a workbook the column headings sitting on or above the header rows (`heading_row_overlaps`) and columns that don't start with Particulars or name a thing twice (`columns_invalid`).

### Statements: PDF and Excel formats

A statement's format names what it **Makes** above the chosen block's settings. Its middle shows the real statement (this financial year to today, the year as Settings › Company sets it; a balance sheet as at today; the whole business): the PDF's first page, or a live preview of the sheet drawn from the same workbook the file is saved from (column letters, row numbers, merged header rows, fill, lines, the frozen row and the filter buttons, and a strip naming the sheets). **Preview Excel** saves the workbook.

- **PDF blocks:** Company header (the trade name always; the owner line — proprietor and PAN, a firm's partners, a company's CIN, an LLP's LLPIN —, the address with PIN, every GSTIN with its State or only the chosen location's, phone and email; centred or left), Title, period and unit, Statement table, Notes (from a new page), Partners' accounts (firms), Signatures: CA and business (each block and the place line ticked), Footer and page numbers. The notes and partners' accounts always follow the statement's own page.
- **Excel blocks:** Header rows (any number, each showing the trade name, the owner line, the address, the GSTINs, phone and email, a blank line, the title and period, or the unit, in its style; merged across the data columns or not; centred or left), Column headings (the row, the fill, filters on that row, everything up to it frozen, bold/wrap/lines, each column's width), Data rows (1,234.50 · (1,234.50) · – or a minus for a loss, indented sub-lines, totals bold with a line above, a double line under the final line), Notes sheet (each row carries its note number), Print setup (A4, portrait or landscape — P&L by location: landscape past four locations —, one page wide, the headings repeated).
- **Conditions** are a fixed list of ticks: leave "Year before" blank in the first year of the books; a notes sheet only when Show notes is on (P&L by location: every line only when Show notes is on).

Each statement has two starter formats, `dfm_<statement>_standard` for the PDF and `dfm_<statement>_excel` for Excel. Release step `0024-statements-in-document-formats` installs them, switched on, and marks the formats stored before it as PDF formats.

## The renderer

`apps/api/src/documents/document-html.ts` turns a format and a document's data (`DocumentData`: values, address boxes, rows, totals, signatures) into one HTML page:

- the paper as a CSS `@page` rule; page numbers ("Page 1 of 2") and, on pages after the first, a running header with the document, its number and the shop;
- number columns (quantity, rate, taxable value, tax, amount) with their headings and their figures both on the right;
- a set as a heading row with no amount or tax and its price in words, its pieces indented with their own HSN and tax ("share of set"), free items in green italics at ₹0 with the printed price struck, extras tagged;
- totals closing with the total, round off just above it;
- every value escaped; the running header escapes quotes, backslashes and `<` for CSS.

PDFs go through `DocumentRendererPort` (the Chromium adapter) with the Brand Kit logo and the shop's fonts (`document-fonts.ts`) as in-memory files. The seller's details come from the document's own location (see above).

## What prints on it

Each print asks `DocumentFormatsService.renderActive` (or `renderActiveCopies`, or `renderEachActive` for documents of more than one kind in one file) for the document's active format.

| Document                                            | Where                                                                                                | Endpoint                                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Tax invoice                                         | The order's invoice card, the invoice page and the counter                                           | `GET /admin/orders/:id/invoices/:invoiceId/pdf`                                                       |
| Credit note, return note                            | The Accounts lists, and the return's own page                                                        | `GET /admin/accounts/credit-notes/:id/pdf`, `GET /admin/returns/:id/pdf`                              |
| Refund voucher                                      | Accounts › Vouchers, refund vouchers tab                                                             | `GET /admin/accounts/refund-vouchers/:id/pdf`                                                         |
| Self-invoice                                        | Accounts › Vouchers                                                                                  | `GET /admin/accounts/self-invoices/:id/pdf`                                                           |
| Payment voucher                                     | Accounts › Vouchers                                                                                  | `GET /admin/accounts/payment-vouchers/:id/pdf`                                                        |
| Stock-out note                                      | Orders › Order › Stock-out note › **Print**                                                          | `GET /admin/orders/:id/stock-out-notes/:noteId/pdf`                                                   |
| Packing slip                                        | The Documents card of an order with parcels and no stock-out note                                    | `GET /admin/orders/:id/packing-slip`                                                                  |
| Purchase order                                      | Purchases › Purchase order PDF                                                                       | `GET /admin/purchase-orders/:id/pdf`                                                                  |
| Goods receipt                                       | Purchase entry PDF                                                                                   | purchasing prints                                                                                     |
| Debit note, delivery challan                        | Purchase return PDFs, and a debit note on the Accounts lists                                         | purchasing prints, `GET /admin/accounts/debit-notes/:id/pdf`                                          |
| Supplementary invoice                               | An extra charge's debit note: the order's Documents card, the Accounts lists                         | `GET /admin/accounts/debit-notes/:id/pdf`                                                             |
| Commercial credit or debit note                     | A credit note issued after the last day to lower GST, and the debit note undoing one                 | `GET /admin/accounts/credit-notes/:id/pdf`, `GET /admin/accounts/debit-notes/:id/pdf`                 |
| Receipt voucher (order)                             | Orders › Order › Payments, the printer beside the receipt number                                     | `GET /admin/orders/:id/payments/:paymentId/receipt`                                                   |
| Receipt voucher, journal voucher (business account) | Businesses › Business › Customer account, the printer beside an RC or JV row                         | `GET /admin/businesses/:id/documents/:documentId/pdf`                                                 |
| Stock adjustment                                    | Stock adjustment page                                                                                | `GET /admin/stock/adjustments/:id/pdf`                                                                |
| Stock count sheet                                   | Stock › Counts › Count, the printer beside the count number                                          | `GET /admin/stock-counts/:id/sheet-pdf`                                                               |
| Opening stock                                       | Stock › Opening stock › Posted loads, the printer beside each number                                 | `GET /admin/opening-stock/:id/pdf`                                                                    |
| Payslip                                             | Payroll › Runs                                                                                       | `GET /admin/payroll/runs/:month/payslips.pdf`                                                         |
| Salary revision letter                              | The employee's revisions                                                                             | `GET /admin/payroll/employees/:id/revision/letter/:from`                                              |
| Form 16 Part B                                      | The employee's Form 16 for a year                                                                    | `GET /admin/payroll/employees/:id/form16/:year`                                                       |
| Sales commission statement                          | Payroll › Sales commission › **Print**; a person's statement and My commission › **Print statement** | `GET /admin/payroll/commission/statements.pdf`, `…/:employeeId/statement.pdf`, `…/mine/statement.pdf` |

The accounts lists' picks bar prints the picked documents of one tab in one PDF, each from a new page on its own document's format: on the debit notes tab an extra charge prints on the Supplementary invoice format and the other notes on the Debit note format, and on both notes tabs a commercial note prints on its own. In every file of several papers, each paper looks as it does printed alone: its name above its later pages, its own "Page 1 of 3", its size, its signature, its e-invoice band and the seller lines the law asks for on its own day (`pdfPages`; the worker draws each paper by itself and joins them, see [Queues and the worker](../backend/queues-and-worker.md#a-paper-too-long-for-one-go)). That holds for the copies of one tax invoice and for a month's payslips as well. The file's own title names its first and its last paper. A salary revision letter is kept as issued: it prints on the format it was issued with, which `activeFormat` and `renderWith` keep with the letter.

The supplementary invoice (Sales group) is the paper of a debit note that bills an extra charge on an issued tax invoice, such as a later parcel's extra delivery: it keeps the debit note's DN number (its "numbers like" example is the debit note's) and books. Its starter format holds the tax invoice's blocks that apply: seller lines, the title with the copy label, Invoice no., Invoice date, Order, **For tax invoice** (that invoice's number and date, locked, CGST rule 53(1A)), Place of supply and Reverse charge, Billed to and Shipped to, the lines, the HSN summary, the totals, the amount in words, payment, the declaration (offered, switched off in the starter format) and the signature, and the footer. See [Returns and credit notes](../accounts/returns-and-credit-notes.md#an-extra-charge-on-an-earlier-invoice).

The commercial credit or debit note (Sales group) is the paper of a credit note issued after the last day it can lower GST, and of the debit note undoing one ([the rule](../accounts/returns-and-credit-notes.md#a-credit-note-after-the-gst-deadline)). It is not a GST document: no GSTIN, tax column or HSN summary is asked of it. Its starter format holds the seller lines, the title, the note's and the invoice's number and date, the buyer, the pieces at what was paid, the total, the amount in words, the locked line **What it does to GST**, the reason and where the refund goes. Its "numbers like" example is the commercial credit note's series.

The sales commission statement (Payroll group) is one person's commission for a payroll month. Its starter format holds the seller lines, the title with the payroll month and the day of print, the person (name, code, designation, location, the shop's commission rule set), a line per sale (Sale, Bill, Item, Taxable value, Rule, Amount, Pay date, Payroll, Status; Bill and Amount are locked), the figures closing with what is due in the month, and the computer-made line. It has no number of its own and is not kept as issued: each print shows what the books hold that day. See [Sales commission](../accounts/sales-commission.md#statements).

The stock-out note (Orders and parcels group) prints a place's pieces one per row, with a Good box, a Can't go box and a line to write what is wrong, in rows tall enough to write in by hand; its header prints that place's name, address and GSTIN, and "Take from" names it. A note printed after pieces were marked on screen shows those marks.

The packing slip prints the Pack list flat: every piece with a tick box and where it came from ("Peacock Blue set, piece 1", "Free with piece 1 of …", "Line 2"), and no prices.

A receipt voucher prints the place of supply from the delivery State, or "Outside India (96)" for a delivery outside the company's own country (`homeCountry` of the shipping settings; an address with no country is at home), and the amount in words (`rupeesInWords`, core documents). A count sheet follows the count's blind rule: a counter who may not see expected figures gets none on paper. Opening stock prints cost and value only for someone holding `stock.cost`.

## Limitations

- No document allows two formats of the same output to be switched on at once: `MULTI_ACTIVE_DOCS`, the list of documents that may, is empty.
- A document's kept details are written at its first print, not when the document is saved. Names, addresses and registrations are those of the document's own day; the company's phone and email, used as a fallback, are as at that first print. When one of these records can't be read at that moment, the paper prints with what can be read and nothing is kept; the next print keeps the details.
- The purchase order and the other purchasing prints fall back to the theme's invoice template (`theme-invoice-1`, in `apps/api/src/purchasing`) when the API runs without `DocumentFormatsService`.
- HSN codes, rates and the GSTIN in the worked examples are examples.
