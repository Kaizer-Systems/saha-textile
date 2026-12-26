---
title: Exports
description: The Export menu on admin lists and reports, which downloads what the screen shows as CSV, Excel or PDF, made on the server.
status: implemented
audience: [backend, frontend]
last_verified: '2026-12-26'
search_keywords: export menu download csv excel xlsx pdf report list exceljs byte order mark bengali audit log accounts filters
source_of_truth:
    - packages/contracts/src/exports.ts
    - apps/api/src/exports/exports.service.ts
    - apps/admin/src/app/shared/ui/export-menu/export-menu.ts
    - apps/admin/src/app/core/lists/every-row.ts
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

A PDF is a paper to read, so the menu writes its days in words, in the reader's language: "Period: 1 April 2026 to 31 March
2027" above the table and "1 Apr 2026" in the rows, with Bengali months in বাংলা. In a CSV or an Excel file a day is data: it
stays `YYYY-MM-DD` in the rows and in the period above them, in every language.

## On the server

`POST /admin/exports` takes the format and that data (`ExportRequest`: at most 20,000 rows and 40 columns) and returns the
file. Any signed-in admin may call it, because the rows come from a screen that admin already sees. Nothing is read from the database, so an export can never show more than the screen did.

A refused export says why once, in the reader's language:

- **Too many rows** (`export_too_large`): a list of more rows than one file takes, a request over the server's size and an audit report over a period with more changes than it reads show "Too many entries for one file; choose a shorter period." A list that has filters and no period (All stock, Stock ageing, the Reorder list, Gift cards, the Worklist) says how many rows it has and to narrow the filters: its source carries `narrowedBy: 'filters'`.
- **Too long for a PDF** (`export_pdf_too_large`): the number of rows a PDF takes, and that CSV and Excel take them all.
- **Anything else** (a file name it can't use, a page that could not be read, no answer): "The export didn't go through. Try again."

The rows travel in the request, so its size is limited too, and the limits are stated together in `packages/contracts/src/exports.ts`:

- The route takes a request of 12 MB (`EXPORT_BODY_MAX_BYTES`): 20,000 rows of the widest lists come to about 8 MB. It names that limit with `@RouteConfig({ bodyLimit })`, and the edge has a location of its own for `/admin/exports` with the same one ([Request lifecycle](../backend/request-lifecycle.md)). Every other address keeps the ordinary limits.
- A PDF takes 4,000 cells (`EXPORT_PDF_CELLS_MAX`: 333 rows of twelve columns, 1,000 of four) and 512 KB of rows (`EXPORT_PDF_ROWS_MAX_BYTES`). The browser in the worker lays out every row at once, and its memory grows with the cells and the length of their text: a worker of 1 GB prints a list at these limits, and less has not been shown to be enough. CSV and Excel hold any list one file takes.
- A PDF the server still can't draw ends as a named failure, never as a wait without an end: [PDFs in the worker](../backend/queues-and-worker.md#pdfs-in-the-worker).
- Excel is written row by row, never as a whole workbook in memory.

| Format | Made with             | Holds                                                                                                                                                                                                                                                          |
| ------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CSV    | the core CSV writer   | Plain numbers without ₹ or commas, ISO dates, UTF-8 with a byte-order mark so Bengali names open correctly in Excel.                                                                                                                                           |
| Excel  | exceljs 4.4.0 (MIT)   | The company and title, the filters above the table, a frozen header, ₹ number format, dates as dates, a bold totals row, filters on the header. Each column is as wide as its heading or longest value, up to 40 characters.                                   |
| PDF    | the document renderer | The documents' own fonts, Bengali and ₹ among them. A4, portrait up to six columns and landscape above, the company, title and filters at the top, page x of y at the foot, and who printed it (display name, else email, else username) with the time in IST. |

Accounts exports (`area: 'accounts'`) are written to the audit log as `accounts.export`: who, the title, the format, the row count and the filters.
Aadhaar and bank numbers leave masked, as the screens show them.
