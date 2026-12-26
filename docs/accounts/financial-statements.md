---
title: Financial statements
description: The profit and loss account for a period, the balance sheet as at a day and profit and loss by location; how their lines, notes and checks are worked out, the bank overdraft rule, and the PDF and Excel files.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-26'
search_keywords: profit and loss account balance sheet statement of profit and loss notes to accounts prior-period items contingent liabilities bank overdraft overdrawn borrowings capital account balanced opening balance difference compare year before whole business location PDF Excel workbook CA signature UDIN
source_of_truth:
    - packages/contracts/src/reports.ts
    - packages/core-domain/src/templates/report-rules.ts
    - packages/core-domain/src/reports/statement-view.ts
    - apps/api/src/reports/statements.service.ts
    - apps/api/src/reports/statement-documents.ts
    - apps/api/src/reports/statement-files.service.ts
    - apps/admin/src/app/features/accounts/reports/statement-page.ts
    - apps/admin/src/app/features/accounts/reports/pl-by-location-page.ts
    - packages/core-domain/src/gov-corrections/gov-correction-rules.ts
    - apps/api/src/reports/statements.controller.ts
    - apps/api/src/reports/customer-money.service.ts
---

# Financial statements

Accounts › Reports opens three statements: **Profit and loss account** (`/accounts/reports/statement/profitLoss`),
**Balance sheet** (`/accounts/reports/statement/balanceSheet`) and **Profit and loss by location**
(`/accounts/reports/pl-by-location`). They need `accounts.index`. Each reads the report layout installed for the kind
of business (see [Accounts templates](./accounts-templates.md)); the layout stays data, and the rules below apply to
any layout.

## The screens

Each page is titled with the statement's name (a company's or an LLP's profit and loss is the **Statement of profit
and loss**), with a line under it: the trade name, the location when one is chosen, the period or the day, and
"amounts in ₹". **PDF** and **Excel** sit top right.

The tool row holds:

- **Period** (profit and loss) or **As at** (balance sheet): the theme's period picker. Profit and loss takes a period
  (the presets or a custom range); the balance sheet picks one day. Profit and loss opens on this financial year to
  today, the balance sheet on today. A period that is exactly the company's financial year, as the API sends it with
  the statement, reads "FY 2025-26 · 1 Apr 2025 – 31 Mar 2026" ("FY 2026 · …" for a year starting in January).
- **Compare with**: the year before (for a balance sheet, last year-end by its date, "The year before" until the
  statement has loaded), or nothing.
- **Location**: **Whole business** is the statutory statement; a location gives that location's own figures.
- **Show notes**: the Note column and the notes.

Figures have Indian grouping and two decimals, without ₹; a loss is in brackets, and a column with no figure reads a
dash. A section's heading has no figures; its total follows its lines, ruled above. The final line of each side of a
balance sheet ("Total"), and the profit and loss account's result, are ruled above and twice below. The result is
named by its sign and span ("Loss for the year", "Profit for the period") and, for a proprietor, "taken to the capital
account"; a loss is red.

A line with a note shows its number and opens, under it, to its ledgers, each a link to its ledger statement
(`/accounts/ledgers/:id`). When the compared period lies before the books start (`booksStartOn` in Settings ›
Company), the compared column is blank and an info line says so ("The first year of these books (they start on 1 Apr
2025), so the year before is blank.").

The balance sheet states its checks in words above the table: "Balanced: … on both sides.", or how far apart the sides
are in a column, and any difference in the opening balances in a column, with the line it sits in, marked in that
column, and whether it was cleared by the statement's day.

Profit and loss by location heads each location's column with its short code and its name under it, keeps the label
column fixed while the figures scroll sideways (`.table-sticky-first`), writes a dash where a location has nothing,
and adds a Total column, which is the company's profit and loss. **Show notes** there adds the lines under each
section.

## How the lines are worked out

`reportRows` adds each layout line up (each ledger once): income and expense ledgers count their movement over the
period (the balance on its last day less the balance on the day before it starts); every other ledger counts its
balance on the day. A balance sheet's own column counts from the start of its financial year, so earlier years'
profit sits in the profit and loss account.

**The financial year.** Every year boundary comes from the company's own setting, Settings › Company › **Financial
year starts** (`financialYearStartMonth`; the setting's default applies until the profile is saved), through the
shared core helper `financialYearOfDay` (`packages/core-domain/src/purchasing/fiscal-year.ts`, which also names the
year: `2025-26`, or `2026` for a year starting in January). No statement code holds a start month of its own. From
it come: profit and loss's opening period when no `from` is given, a balance sheet's own column start and its compared
day (the day before the year starts), the PDF and Excel footer's "FY 2025-26" when the period is exactly that year,
and the builder preview's P&L by location period (this financial year to today, India's day). Whether a period is a
whole year ("for the year ended") is any twelve months to its last day. The year before starts twelve months before the
first day and ends on the last day a year earlier, a February always at its end: 1 March 2028 to 28 February 2029 stands
beside 1 March 2027 to 29 February 2028. The compared column is blank when it lies before the books start, whatever month
the year starts in.

**Bank overdraft rule.** A ledger under the cash in hand or bank accounts groups with a credit balance on a column's
day is a bank overdraft, never negative money. For that column it leaves the line that reads it and is counted on
the first line that reads the bank overdraft group (Borrowings; Short-term borrowings in a company's layout), and
that line and the lines above it read credit as positive. In the note it reads "Bank overdraft: HDFC CA (overdrawn)"
and comes first. A layout with no line for the overdraft group leaves the ledger where it is. The rule applies
wherever a layout is worked out, including the template preview.

`statementView` turns the rows into what every view shows:

- A top-level line with lines under it is a heading, its lines, then its total: "Total" (ruled twice) for a balance
  sheet's side, "Total income" (ruled once) for a profit and loss account's section.
- The profit and loss account's last top-level line, when it has nothing under it, is its result.
- A line with nothing in any column shown is left out.
- A proprietor's capital account takes the place of the year's profit line under the owner's funds, as a note.

## Notes

Every line left with ledgers gets a note, numbered in the order the lines read. A balance sheet's notes are numbered
after those of the profit and loss account for its year. A note lists the line's ledgers with a figure for the
statement's own column (the period for profit and loss, the day for the balance sheet), overdrafts first, then the
largest figure first. On a balance sheet a line holding the year's income and expense (a firm's profit after
appropriation) lists them as one row, "Profit for the year" or "Loss for the year".

**Prior-period items.** A layout line marked `noteRows: 'periods'` (the profit and loss layouts' Prior-period items
line, from version 2 of `RP-NCE-PL` and `RP-LLP-PL` and version 3 of `RP-SCH3-PL`) notes what it holds by the period
each amount belongs to, from the [government corrections](./government-corrections.md) posted in the statement's
period at the locations it covers: one row per correction ("Oct 2025 · GSTR-1 · GC/26-27/0002"), and anything else its
ledgers hold (an entry typed by hand) as Other entries. A line can leave ledgers to another line that its sources also
reach (`except`): Other expenses reads Indirect expenses but leaves Prior-period items to their own line, so nothing is
counted twice.

**Contingent liabilities.** A balance sheet layout with a `contingentNote` title (version 6 of every balance sheet)
adds a note after the lines' notes: each demand under appeal on the statement's day, less what was paid towards it and
under protest, from the day the appeal was filed until its decision, largest first ("GC/26-27/0001 · Income tax, FY
2023-24: assessment order of 12 Nov 2026, under appeal"), and their total. It sits under no line and changes no figure;
it prints in the PDF and the Excel file like every note, and on screen below the statement when Show notes is on.

**What the year's close settled by a person's word.** [Closing a year](./year-close.md) accepts three things on a
reason instead of on the books, and the year's statements say each one in words, last of the notes, with the reason
given:

| Note                             | On                                                                           | Says                                                                                                                                                                                               |
| -------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stock count at the year end**  | The balance sheet as at a financial year's last day                          | Each warehouse that was not physically counted; each settled by a full count further from the year's last day than the company's distance, with the count's number, its day and how many days away |
| **Payroll paid outside the app** | The profit and loss account for any period that holds a month marked as such | The months, those with the same reason on one line                                                                                                                                                 |

They have no amounts and sit under no line (`kind` `stockCount` or `payrollOutside`, the lines in `texts`). A closed
year's stock note reads what its close kept (`stockBasis`); while the year is open it is worked out from the marks on
the year's record. Both print in the PDF and the Excel file like every note, and show on screen below the statement
when Show notes is on; the files, which are in English, say "the accounting software" where the screen says "the app".
A location's own statement carries the stock note for its own warehouse.

A proprietor's owner's funds note is the capital account: As on the first day of the year, Add: capital brought in,
Add: profit or Less: loss for the year, Less: drawings, Other entries when something else touched the capital, and As
on the statement's day.

A firm's or an LLP's partners' capital and current accounts stay a table of their own, a column per account, below
the balance sheet on screen and after the notes in the PDF; the Excel file has them on a Partners accounts sheet.

## Catch-all lines

A layout line may read a heading's **rest** (`{ kind: 'rest', key: '<group key>' }`): every ledger under that group that
no other line shows. Balance sheet version 7 gives it to other current liabilities (Current liabilities), the
borrowings line (Loans) and other current assets (Current assets); the company profit and loss version 4 gives it to
other expenses (Indirect expenses). A ledger made later straight under a heading, such as Gift cards outstanding or
one an accountant adds, is therefore on a line, named in that line's note with its own figure, and the balance sheet
balances whatever ledgers the books hold. A line that only adds up the year's profit does not count as showing a
ledger. These versions arrive in Settings › Accounts templates as an update a person installs; books on an earlier
version keep it until then.

A statement with a problem (a ledger on no line, the two sides apart, a source the books lack) prints
**Draft: does not balance**, or **Draft: not final** for a profit and loss account, above its figures in the PDF and in
the workbook's unit line, naming the ledgers.

## PDF and Excel

Both come from the API with the screen's choices; with **Show notes** off, they have no Note column and no notes. Each
is drawn with the statement's active format of its kind in Settings › Document formats (Accounts statements): one PDF
format and one Excel format per statement, both switched on. What follows is the look of the starter formats; a format
made in the builder changes the look (header lines, alignment, columns, number style, conditions), never the figures,
notes or checks. A location's statement prints that location's address, and with "Only the chosen location's GSTIN"
its own GSTIN.

The PDF prints through the documents' renderer with their fonts, on A4: a centred header with the trade name, then
the proprietor and PAN (partners for a firm, the LLPIN for an LLP, the CIN for a company), the address, and every active
GSTIN with its State (the principal place's first); the title with the period; the table; signature blocks for the
CA ("As per our report of even date", firm, FRN, partner, membership number, UDIN) and for the business ("For" and the trade
name, over each person who signs); the place from Shop details; the notes on the pages after; and a footer with the
statement and "Page x of y". Profit and loss by location prints without signatures, across the page when it has more
than four locations.

The Excel file has the statement's sheet (Profit and loss, Balance sheet, or Profit and loss by location) and its notes
sheet (P&L notes, BS notes). Rows 1 to 7 hold the header block, each merged across the data's columns and centred: the
trade name (16 pt bold), the owner and PAN, the address, the GSTINs, a blank row, the title (12 pt bold) and the unit
(italic). Row 9 holds the column headings with the filters, the sheet is frozen below it, and data starts on row 10.
Figures are numbers in the format `#,##0.00;(#,##0.00);"–"`, sub-lines are indented, totals are bold and ruled above,
and the final line has a double rule below. On a notes sheet every row carries its note number, so filtering Note
shows one note. Each sheet prints on A4, one page wide, with row 9 repeated.

Each file goes to the edit log as an accounts export (`accounts.export`).

## API

| Method | Path                                               | Does                                                                            |
| ------ | -------------------------------------------------- | ------------------------------------------------------------------------------- |
| GET    | `/admin/accounts/reports/statements/:kind`         | The statement: `asAt` (balance sheet) or `from`–`to`, `compare`, `locationId`   |
| GET    | `/admin/accounts/reports/statements/:kind/:format` | The same as `pdf` or `xlsx`; `notes=no` leaves the notes out                    |
| GET    | `/admin/accounts/reports/pl-by-location`           | Profit and loss for `from`–`to` by location                                     |
| GET    | `/admin/accounts/reports/pl-by-location/:format`   | The same as `pdf` or `xlsx`; `notes=yes` adds every line                        |
| GET    | `/admin/accounts/reports/ageing/:side`             | Customers' or suppliers' outstanding by age, `asAt` a day (today when left out) |
| GET    | `/admin/accounts/reports/customer-money`           | Every customer's money held today, with the two ledgers it sits in              |

Every route here gives figures of the whole company, a single location's statement included: it opens only for people
who have every location, and anyone else gets `403 location_out_of_scope`
([the place guard](../backend/security-and-identity.md)).

The statement carries the layout's `rows` and, for the screens and files, `kind`, `from`, `to`, `compare`
(`{ from, to, blank }` or null), `booksStartOn`, `financialYear` (`{ from, to, label }`, the company's financial year
its last day falls in), `location`, `company` (the header), `lines`, `notes` and `checks`. Profit and loss by location
carries `financialYear` too. A period that ends before it starts is refused with `report_period_backwards`, and a
statement whose layout isn't installed (Settings › Accounts templates) with `statement_not_installed`.

### Outstanding with ageing as at a day

The ageing report (`customers` or `suppliers`) takes `asAt`, so the 31 March debtors and creditors schedule can be
printed after April's entries exist; a day after today is refused with `ageing_as_at_future`.

- **Customers** are business accounts. Each account's rows up to the end of `asAt` are aged the oldest due first:
  every amount owed (an order on account, an opening balance, a refund paid out) is due on its own due day (or its
  day when it has none), and everything taken off the account (receipts, the TDS the customer deducted, credit notes
  kept on the account, set-offs) settles the oldest dues first. So a business's row adds up to its account balance on
  that day, the figure its page and statement show. An account in credit owes nothing and is left out.
- **Suppliers**: every document the Suppliers ledger (`creditors_control`) carried at the end of `asAt`, each by the day
  its posting is dated, so the creditors schedule as at 31 March adds up to that ledger:
    - a purchase entry from the day its goods were received (the day its voucher is dated, whatever the bill's own date)
      until the day it was voided, less its payments made by then (with the TDS kept back) that were not reversed by
      then, and less its debit notes sent by then, net of refunds and claims written off by then;
    - an expense bill from its bill day until the day it was cancelled, less its payment vouchers (with TDS; a bill from
      abroad at its own rate, the rupees paid plus the exchange difference) not cancelled by then, the supplier's credit
      notes on it and what was set against an advance, each by its date;
    - a self-invoice from the day it was issued until the day it was cancelled, at its taxable value (the reverse-charge
      tax is ours to pay), less its payment vouchers with TDS; a self-invoice made by a bill from abroad is that bill's
      own posting and is counted with the bill;
    - the set-offs on any of these (`businessSetOffs`, with their TDS), each from its day until the day it was undone;
    - the business account's set-offs recorded before set-offs entered the books, and their reversals, by their day.

    A bill paid beyond what it owed, and a set-off, settle the supplier's oldest dues first; a supplier owed nothing
    overall is left out. Money paid before a bill sits in Advances to suppliers until it is set against a bill, so it is
    not taken off the creditors schedule.

The rules are `accountDues`, `billOwedAsAt` and `supplierRowsAsAt` in
`packages/core-domain/src/reports/books-reports.ts`.

### Customer money we hold

Accounts › Reports › **Customer money we hold** (`/accounts/reports/customer-money`) lists, as at today, one row per
customer, business account or guest order with money that is theirs: paid for orders with no issued tax invoice (what
was paid less what was given back), held and not decided (what a stock-out note left over on an order that isn't
cancelled), and the wallet balance, each with its orders. It is read from the orders and wallets at each request.
Under the table `books` gives the balances of the ledgers playing `customer_advances` and `customer_wallet` by their
names in the chart, and `tied` says whether Customer advances equals paid-not-invoiced plus held and the wallet ledger
equals the wallets; it is null before the books are set up.
