---
title: Exports
description: The Export menu on admin lists and reports, which downloads what the screen shows as CSV, Excel or PDF, made on the server.
status: implemented
audience: [backend, frontend]
last_verified: '2026-12-31'
search_keywords: export menu download csv excel xlsx pdf report list exceljs byte order mark bengali audit log accounts filters parts next part zip all parts stop balance brought forward
source_of_truth:
    - packages/contracts/src/exports.ts
    - packages/contracts/src/export-parts.ts
    - apps/api/src/exports/exports.service.ts
    - apps/admin/src/app/shared/ui/export-menu/export-menu.ts
    - apps/admin/src/app/shared/ui/export-menu/export-source.ts
    - apps/admin/src/app/shared/ui/export-menu/export-files.ts
    - apps/admin/src/app/shared/ui/export-menu/export-writer.ts
    - apps/admin/src/app/shared/ui/export-menu/export-pace.ts
    - apps/admin/src/app/shared/ui/export-menu/export-parts-popup.ts
    - apps/admin/src/app/shared/ui/export-menu/zip-file.ts
    - apps/admin/src/app/core/lists/every-row.ts
    - apps/admin/src/app/core/lists/too-many-calls.ts
    - apps/admin/src/app/shared/ui/export-menu/export-words.ts
---

# Exports

Every admin list and report that downloads data has one Export menu (`<app-export-menu>`) with CSV, Excel and PDF.
A list that only needs some of them passes the `formats` input. The financial statements have their own PDF and Excel
buttons instead (see [Financial statements](../accounts/financial-statements.md)). Where a toolbar is short of room the menu shows its download icon alone, named Export on hover (`iconOnly`,
Payroll › Attendance), and a toolbar that folds it into More lists its formats there, run by the menu's own `run()`.
Import templates are not exports.

## What a screen gives

A screen hands the menu a source: a function returning an `ExportSource` (or a promise of one, when every page must
be fetched first) with the file name without its extension, the title, the filters in force (a label with a value, or with
a `period` or a `date` where the filter is one), the header, the rows (numbers as numbers, dates as `YYYY-MM-DD`) and, where needed, a column's kind (`text`, `number`, `money` or `date`). Screens
that already build a CSV reuse that code through `captured()`, which runs it with a capturing writer. The export is
every row matching the screen's filters, not only the page in view, with the columns in view.

A list that the server hands over a page at a time is read whole by `everyRow()`
(`apps/admin/src/app/core/lists/every-row.ts`), never by asking for one large page:

- it reads page after page until as many rows have come as the list holds, and keeps the list's own order;
- a row added while it reads is not doubled, and none is lost: each row is kept once by its key, and a list that a row
  left is read again from its start;
- a page that can't be read, or a list that never holds what it says it holds, ends the export with no file.

An export reads with `{ waits: true }`. When the API takes no more calls from the address for now (429, [Rate limits](../backend/security-and-identity.md#rate-limits)), the reader waits as long as
the answer says, a minute if it says nothing, and asks for the same page again: at most three times in a row, then the export says the API's own reason. The Export button stays busy meanwhile and no
notice appears. The page can be used while it waits, so an export takes its filters, its title and its file name's days once, before the first page: what is changed on the screen meanwhile belongs to
the next export. A screen or a form that needs a whole list, such as the products of the drafts filter or the unpaid bills of a payment, leaves `waits` out and says at once that the list couldn't be read.

A PDF is a paper to read, so the menu writes its days in words, in the reader's language: "Period: 1 April 2026 to 31 March
2027" above the table and "1 Apr 2026" in the rows, with Bengali months in বাংলা. In a CSV or an Excel file a day is data: it
stays `YYYY-MM-DD` in the rows and in the period above them, in every language.

## A list too long for one file

A list that one file can't hold comes in several, and nothing of it is left out. A PDF takes 1,666 rows of twelve columns, or 5,000 of four, and a CSV or an Excel file 20,000
([the limits](#on-the-server)). The first file is saved at once. A pop-up then says that the whole list didn't fit and what the file just saved holds, and offers the rest:

| Button                                                            | What it gives                                                                                                                                                                      |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Download all 9 PDFs (one zip file)                                | Every part in one zip, the first one too. They are made one after another, and the window says which one is under way. A full PDF takes some seconds, so nine take about a minute. |
| Download the next part (8 February 2027 back to 20 December 2026) | That file alone. The window then speaks of it and offers the one after it.                                                                                                         |
| Download all of it as Excel                                       | Beside PDFs only. When Excel takes several files too, the button says so ("3 files"), the first of them is saved, and the same window offers the others.                           |

- **Nothing made is lost.** Stop, or a part that couldn't be made, shows how many are ready and what they hold. The person goes on from there or takes those in a zip. A part under way at Stop is kept for going on, and no part is made twice.
- **The window closes only when the person closes it.** While files are being made it has a Stop button and doesn't close by Esc.
- **It gives way to colleagues.** The API counts the calls of one internet address, and a whole office has one ([Rate limits](../backend/security-and-identity.md#rate-limits)). A series takes at most half of them: each answer says how many calls are left and when the count begins anew, and the next file waits accordingly (`ExportPace`). A PDF usually takes longer to make than that. When the API refuses a file because the address has no calls left (429), the window waits as long as the refusal says and asks for the same file again by itself.
- **All parts show one moment:** the list as it stood when Export was pressed. The rows are read once, before the first file, and every part and the Excel file beside the PDFs are cut from them. An entry added or changed while the later parts are made stands in none of them, so no row is there twice and none falls out between two parts. A new export shows it.
- **The zip** is put together in the browser, without compressing the files again (`zipFile`), because browsers ask or refuse when a page saves several files in a row. Its name carries the list's days and the number of parts: `day-book-2026-04-01-to-2027-03-31-9-parts.zip`, or `…-parts-1-to-3-of-9.zip` for those that were ready.

`exportParts` (`packages/contracts/src/export-parts.ts`) decides where a list is cut. The admin cuts with it and the API checks a request with it, so a part the admin makes is never refused for its size:

- **A list in date order** ends each file with a whole day. The next file begins with the next day.
- **A day too long for one file** gets files of its own, which hold that day alone: "1 April 2027, entries 1 to 1,666 of 2,870". The day after it begins a new file.
- **A list without days**, or one sorted by another column than its day, is cut between two rows: "rows 1 to 500 of 1,240". Rows that belong together, such as one person's days in the attendance reports, stay in one file.
- **The parts are numbered through**, and their number is known before the first is made.

Each file says so on itself, under the title: "Part 1 of 3. Holds 1 April to 14 September 2026. Asked: 1 April 2026 to 31 March 2027." Its name carries the same days (`day-book-2026-04-01-to-2026-09-14-part-1-of-3`), and so does the edit log's line. Days without an entry belong to a part too, so the parts together answer for the whole period.

- A statement's file begins with the balance brought forward and ends with its own balance, within a split day too. The wallet, which lists the newest entry first, has the two the other way round.
- The whole list's totals never stand under a part. A part shows its own, of the columns that simply add up.
- A trial balance, the annual return's tables and the auditor's stock report are only right as a whole. They are never cut, in Excel and CSV either: one too long for a PDF is refused, with the words that CSV and Excel take it. The books export for Tally and the GST files are made on their own pages and are never cut.

A screen says how its list is cut with the source it hands over (`ExportCut`):

| Field     | For                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------ |
| `days`    | A list by date: each row's day, `YYYY-MM-DD`.                                                          |
| `asked`   | The period asked for, where no filter above the table names it.                                        |
| `groups`  | A list without days: what each row belongs to.                                                         |
| `balance` | A statement: the column with the balance, the one its words stand in, and whether the newest is first. |
| `total`   | A list whose last row is its totals: the columns that add up.                                          |
| `whole`   | A paper that is never cut.                                                                             |

`ExportWriter` posts the files and opens the pop-up (`ExportPartsPopup`). The printer in Settings › Locations goes through it as well, and opens each PDF instead of saving it; a zip is saved there too.

## On the server

`POST /admin/exports` takes the format and that data (`ExportRequest`: at most 20,000 rows and 40 columns) and returns the
file. Any signed-in admin may call it, because the rows come from a screen that admin already sees. Nothing is read from the database, so an export can never show more than the screen did.

A refused export says why once, in the reader's language:

- **Too many rows** (`export_too_large`): a paper that is never cut with more rows than one file takes, a request over the server's size and an audit report over a period with more changes than it reads show "Too many entries for one file; choose a shorter period." The admin cuts every other list, so its requests keep to the size. If the server refuses one all the same, a list that has filters and no period (All stock, Stock ageing, the Reorder list, Gift cards, the Worklist) says how many rows it has and to narrow the filters: its source carries `narrowedBy: 'filters'`.
- **Too long for a PDF** (`export_pdf_too_large`): the number of rows a PDF takes, and that CSV and Excel take them all. The admin sends no such request but for the papers it never cuts.
- **Anything else** (a file name it can't use, a page that could not be read, no answer): "The export didn't go through. Try again."

The rows travel in the request, so its size is limited too, and the limits are stated together in `packages/contracts/src/export-parts.ts`:

- The route takes a request of 12 MB (`EXPORT_BODY_MAX_BYTES`): 20,000 rows of the widest lists come to about 8 MB. It names that limit with `@RouteConfig({ bodyLimit })`, and the edge has a location of its own for `/admin/exports` with the same one ([Request lifecycle](../backend/request-lifecycle.md)). Every other address keeps the ordinary limits.
- Large requests take turns in each copy of the API, before their rows are read ([Request lifecycle](../backend/request-lifecycle.md)). An export that waited 30 seconds for its turn is refused, and the screen says "The export didn't go through. Try again."
- A PDF takes 20,000 cells (`EXPORT_PDF_CELLS_MAX`: 1,666 rows of twelve columns, 5,000 of four). The worker draws it [in parts and joins them into one file](../backend/queues-and-worker.md#a-paper-too-long-for-one-go), so its length is a matter of time: this much is ready while the person waits. When they close the page, no further part is drawn.
- The rows of a PDF take 768 KB at most (`EXPORT_PDF_ROWS_MAX_BYTES`). With the title, the filters and the headings that stays within the 1 MB of an ordinary request, so a PDF never holds the turn of large requests, and nobody's export or import waits for one that is being drawn. Lists with long texts reach this first.
- A CSV and an Excel file take 20,000 rows (`EXPORT_ROWS_MAX`).
- A PDF the server still can't draw ends as a named failure, never as a wait without an end: [PDFs in the worker](../backend/queues-and-worker.md#pdfs-in-the-worker).
- Excel is written row by row, never as a whole workbook in memory. After every 500 rows it pauses, also while it looks for the longest value of each column, so the server answers others meanwhile.

| Format | Made with             | Holds                                                                                                                                                                                                                                                          |
| ------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CSV    | the core CSV writer   | Plain numbers without ₹ or commas, ISO dates, UTF-8 with a byte-order mark so Bengali names open correctly in Excel.                                                                                                                                           |
| Excel  | exceljs 4.4.0 (MIT)   | The company and title, the filters above the table, a frozen header, ₹ number format, dates as dates, a bold totals row, filters on the header. Each column is as wide as its heading or longest value, up to 40 characters.                                   |
| PDF    | the document renderer | The documents' own fonts, Bengali and ₹ among them. A4, portrait up to six columns and landscape above, the company, title and filters at the top, page x of y at the foot, and who printed it (display name, else email, else username) with the time in IST. |

Accounts exports (`area: 'accounts'`) are written to the audit log as `accounts.export`: who, the title, the format, the row count, the filters and, for one file of several, its line with the part and what it holds.
Aadhaar and bank numbers leave masked, as the screens show them.
