---
title: Books import and export
description: Bringing opening balances in from another accounting program as one opening journal, undoing an import, and exporting the books as a Tally file, a trial balance, every ledger line or the edit log.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-31'
search_keywords: import books bring your books in opening balances Tally TallyPrime XML masters Zoho Busy Marg CSV template trial balance match ledgers by name tax head parties new ledger opening journal undo import export the books ledger lines edit log CA auditor
source_of_truth:
    - packages/contracts/src/books-import.ts
    - packages/contracts/src/ledger.ts
    - packages/core-domain/src/ledger/books-import.ts
    - apps/api/src/ledger/books-import.ts
    - apps/api/src/ledger/ledger.service.ts
    - apps/api/src/reports/books-export.ts
    - apps/api/src/reports/books-reports.service.ts
    - apps/api/src/common/route-body-limit.ts
    - docker/production/nginx/edge.conf.template
    - docker/stack/nginx/edge.conf
    - packages/adapters-db-mongo/src/models/bank.model.ts
    - packages/adapters-db-mongo/src/repositories/books-import.repository.ts
    - apps/admin/src/app/features/accounts/books-import-page.ts
    - apps/admin/src/app/features/accounts/books-import-page.html
    - apps/admin/src/app/features/accounts/books-export-page.ts
---

# Books import and export

A business that moves to this software from another accounting program brings its closing balances with it. Accounts › **Import** reads the other program's file, matches each of its ledgers to a ledger here, and posts the balances as one opening journal. **Export the books** goes the other way: it makes a file for the CA, an auditor or another program. The accountant does both; the rules are in `packages/core-domain/src/ledger/books-import.ts`.

## What an import brings in

An import brings in ledger balances as at the day before the books start. It does not bring in past vouchers.

| Brought in                                                                               | Entered separately                                                                                                                                 |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every ledger's opening balance                                                           | Opening stock by item: Purchases › **Opening stock**                                                                                               |
| Customers' and suppliers' balances, on the control ledgers, each party named in its line | Bills still unpaid, one by one, as a part of that line: the business's page, [Opening balances](../admin/businesses-and-zones.md#opening-balances) |
| Ledgers the chart lacks, made under the matching group                                   | Fixed assets with their details: Accounts › **Fixed assets**                                                                                       |

## Files that can be read

| **From**                            | `source`       | Read as                                                                                                |
| ----------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------ |
| TallyPrime (XML export of masters)  | `tally_xml`    | Every `LEDGER` with its `PARENT` group and `OPENINGBALANCE`; groups give each ledger its primary group |
| Zoho Books (trial balance as CSV)   | `zoho_csv`     | The template's columns                                                                                 |
| Busy or Marg (trial balance as CSV) | `busy_csv`     | The template's columns                                                                                 |
| Our template (any other software)   | `template_csv` | A CSV with the headings Ledger, Group, Debit and Credit                                                |

Any trial balance laid out as Ledger, Group, Debit, Credit can be read, whatever program made it. A row with no ledger name is skipped. The trial balance this software exports has the same columns, so one deployment's export is another's import.

Tally writes a debit as a negative amount; `tallyAmountPaise` turns it round, so a positive figure here is always a debit.

## Bringing the books in

You need `accounts.post` and every location.

1. Open Accounts › **Import**. The page is titled **Bring your books in** and has four steps.
2. **Source and start.** Choose **From**, the **Start** (at a year start, or on a date you choose), **Books start on**, the location the **Balances sit at**, and the **File**. The day in **Books start on** is the company's own books start day: an import sets it when Settings › Company has none, and is refused, naming the day set, when the two differ.
3. Press **Next**. **Match ledgers** lists every ledger in the file with its group, where it goes here, how it was matched and its balance. **Only those to check** narrows the list.
4. For each row marked **You choose**, pick **An existing ledger** or **A new ledger in** a group. Change any other row the same way.
5. Press **Next**. **Check** shows the two checks and what the import does.
6. Press **Bring in**. **Brought in** shows the amount on each side, how many ledgers were made, and a link to the opening journal.

Nothing is saved before **Bring in**. Books whose first year is closed take no more balances, whatever start day is typed: **Next** on the first step says so, before any ledger is matched, and **Bring in** refuses it too ([Year close](./year-close.md#which-years-can-be-worked-on)).

### How a ledger is matched

`matchLedgers` tries each rule in order and takes the first that fits:

| How              | `how`         | Rule                                                                                                                           |
| ---------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| By name          | `by_name`     | A ledger here has the same name, letter case aside.                                                                            |
| By tax head      | `by_tax_head` | The ledger sits under Duties & Taxes and its name reads as output or input CGST, SGST or IGST, or TDS: it goes to that ledger. |
| Group to parties | `party`       | The ledger sits under Sundry Debtors or Sundry Creditors: it goes to the Customers or Suppliers control ledger.                |
| New ledger       | `new`         | Its primary group has a group here: a ledger of the same name is made under it.                                                |
| You choose       | `choose`      | None of the above: the person picks a ledger or a group.                                                                       |

Only ledgers in use are matched: one switched off takes no new entries, so its name counts as a new ledger. A new ledger whose name an active ledger of that group already has, letter case aside, is that ledger; nothing is made twice.

A primary group is placed by `TALLY_PRIMARY`, which names where each of Tally's primary groups sits in the chart. A party's balance posts to the control ledger with the party's name in the line's narration ("Opening balance · Sen Traders").

### The checks

| Check                                   | Passes when                                   | Refused with               |
| --------------------------------------- | --------------------------------------------- | -------------------------- |
| Opening trial balance balances          | Total debits equal total credits              | `import_not_balanced`      |
| Every ledger with a balance has a place | No row with a balance is still **You choose** | `import_ledgers_to_choose` |

**Bring in** is disabled until both pass. A file whose balances are all zero is refused with `import_nothing_to_bring`.

What one import can't hold is said on the first step's **Next**, before any ledger is matched, and refused by **Bring in** too (`importRowCount` for the rows, `importTooMuch` for the rest):

| What                                    | At most                                                                                                                          | Refused with           |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Rows in one file                        | 10,000 (`IMPORT_ROWS_MAX`), whether they have a balance or not; in a Tally export, its ledgers or its groups, whichever are more | `import_too_many_rows` |
| The name of a new ledger                | 2 to 80 characters                                                                                                               | `import_name_length`   |
| A customer's or supplier's name         | 182 characters: with its first words it fills the line's narration                                                               | `import_name_length`   |
| The total of either side of the journal | The largest amount an entry of the books holds                                                                                   | `import_too_large`     |

The rows are counted on the text as it is, before one of them is read: a file of 5 MB can have two hundred thousand short rows, more than a copy of the API has memory for.

The number comes from the database. MongoDB keeps all that a transaction writes in its cache until the transaction is saved, and for a new ledger that is the ledger, its journal line and its log line. With the cache of a 4 GB server (0.5 GB), 10,000 new ledgers go in and 15,000 are refused ("transaction is too large and will not fit in the storage engine cache"). An entry of that many rows also fits its own record, however long the names are (`importTooMuch` measures it against `VOUCHER_BYTES_MAX`, 8 MB).

A larger business splits its file into parts that each balance and brings them in one by one, for the same start day and location. Each part is an import of its own, with its own opening journal, and is undone by itself, the later one first.

A Tally export is gone through once, from top to bottom. A ledger or group that isn't closed before the next one opens (a damaged or cut-off file) is left out.

### What Bring in does

1. Refuses balances that already stand ([The same balances are brought in once](#the-same-balances-are-brought-in-once)).
2. Makes each ledger marked **New ledger** that has a balance, under its group, all in one go, with a line in the audit log for each (`accounts.ledger.create`).
3. Posts one journal dated the day before the books start, with one line per ledger that has a balance, at the location chosen. Its narration is "Opening balances brought in from" and the file's name; its source is `import`.
4. Saves the import (`booksImports`): the file, the start day, the location, the journal, the ledgers made, how many vouchers the books held, and the name of what was brought in (`balancesKey`).
5. Writes `accounts.import` to the audit log.

Steps 2 to 5 are one transaction: the ledgers, the journal, the import's record and the log lines stand together or not at all. A refusal at any of them, such as a locked month, leaves no ledger behind. The ledgers, their log lines and the journal's lines are saved 500 at a time inside it (`insertInGroups` in `packages/adapters-db-mongo`), so a large import is never held in memory as documents all at once.

The journal is one entry however many balances the file has. A voucher holds up to 20,000 lines (`VOUCHER_LINES_MAX` in `packages/contracts/src/ledger.ts`), more than an import has rows; one typed by a person holds up to 100.

**Two imports at one moment.** The groups that get new ledgers are read again inside the transaction (`ledgersIn`). When another import brought the same new name in meanwhile, the database runs the step again and it uses the ledger that import made.

### The same balances are brought in once

An import is named by what it brings in: the day the books start, the location, and every ledger that has a balance with that balance (`importBalancesText`, kept as a SHA-256 hash in `balancesKey`). One import with a given name stands at a time.

| What is sent                                                    | What happens                                                                                              |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| The same file again, or **Bring in** pressed twice              | Refused with `409 import_already_brought_in`. Nothing is posted.                                          |
| The same balances from two people or two API copies at one time | One import stands. The other's record is refused by the unique key and its journal leaves with it.        |
| The same balances after the first import was undone             | Brought in again: an undone import does not count.                                                        |
| Other balances, another start day or another location           | Brought in. A business that keeps balances at several locations brings each location's file in by itself. |

The rule is a unique index on `booksImports.balancesKey` over the imports that are not undone, listed in `once-per.ts`. An import saved before the name was kept carries none; release step `0056-accounts-once-keys` lists standing imports with the same start day, location and total for a person to undo the extra one.

The journal sits on the eve of the books, the one day before the books start that a posting may use ([General ledger](./general-ledger.md#vouchers)). It restates nothing a GST return reported, so a filed return never refuses it ([Periods and locks](./periods-and-locks.md#which-part-a-posting-belongs-to)).

## Undoing an import

**Imports so far**, under the steps, lists each import, with **Undo** for an Administrator: undoing asks `accounts.lock`, and turning the opening journal round asks the Administrator role.

- An import can be undone while nothing has been posted since: the books hold only the vouchers they had before it and its own journal. A later import that was undone doesn't count, since its journal and the reversal cancel, so of two imports the later is undone first. After any other entry it is refused with `import_books_in_use`; correct with a journal. An entry posted at the same moment as the import may count as posted after it.
- Of an undo and an entry posted at the same moment, one is whole first. The undo takes the turn of every month from the day before the books start to today (`savedUnlessPosted`), and each entry takes the turn of its own month: an entry that came first keeps the import, and one that comes when the undo has the turns is posted after it. The undo takes them last, once its reversal is written, so an entry doesn't wait while the reversal of a large import is being saved.
- Undoing reverses the opening journal on its own date and marks the import undone. Anybody else is refused with `reverse_super_admin_only`.
- An import isn't undone while an opening bill or advance was entered against one of its lines (`import_has_openings`): undo those first.
- The ledgers the import made stay in the chart.
- The undo is written to the audit log as `accounts.import.undo`. The reversal, the mark on the import and this line are one transaction.

## Exporting the books

**Export the books** opens from the top of the Import page (`/accounts/export`). Choose the **Format**, the **Period** and the **Locations** (all, or one), and press **Make the export**. The browser saves the file.

| Format                                             | `format`            | File                              | Holds                                                                                                                                           |
| -------------------------------------------------- | ------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Tally (XML: masters and vouchers)                  | `tally_xml`         | `tally-<from>-to-<to>.xml`        | Every ledger with its Tally primary group and its balance on the day before the period, and every voucher of the period as a journal            |
| Trial balance (CSV, our import template's columns) | `trial_balance_csv` | `trial-balance-<to>.csv`          | Ledger, Group, Debit, Credit as at the period's last day, for the books year that day falls in                                                  |
| Every ledger line (CSV)                            | `ledger_lines_csv`  | `ledger-lines-<from>-to-<to>.csv` | Date, Voucher, Kind, Ledger, Location, Narration, Debit, Credit                                                                                 |
| The edit log (CSV)                                 | `edit_log_csv`      | `edit-log-<from>-to-<to>.csv`     | When, Who, What, Record, Change: every row of the [audit report](./reports-and-report-builder.md#the-audit-report) for the period, newest first |

Rules that hold for every format:

- **Locations.** With one location chosen, only lines at that location are written.
- **The year's closing.** The Tally file leaves out the year-close vouchers. Its opening balances are those of Tally's own books: income and expense by what the books year took before the period, so nothing on the year's first day, and the earlier years' result in the profit and loss account, whether or not those years are closed. The trial balance shows the year's figures as the [trial balance](./reports-and-report-builder.md#trial-balance) report does. The year is the company's books year (Settings › Company, **Financial year starts in**): income and expense are counted from its first day.
- **A whole period or none.** The edit log is exported whole. A period that holds more audit entries than one read takes (10,000) is refused with `export_too_large`; choose a shorter period. The same refusal meets a period with more than 20,000 vouchers in the Tally and ledger-line files.
- **This year so far.** The page opens on the books year so far: its first day, by the company's own year, to today. When the books began inside that year, it opens on their eve.
- **Days that can be read.** Both days are picked, from the eve of the books (or the oldest entry that still stands) to today in India. The API judges the same two days ([Date rules](../admin/date-rules.md)).
- **Groups Tally does not have.** A ledger goes under the nearest group above it that Tally has a primary group for; a ledger with none goes under Suspense A/c.
- **Every export is logged.** `accounts.export` is written to the audit log with the format, the period and the location.
- **No personal numbers.** Payroll's sealed personal numbers are never part of the books, so no export holds them.

Financial statements as PDF or Excel are made on the statement's own page, and the GST portal files on each return's page.

## API

| Method | Path                              | Permission       | Does                                                   |
| ------ | --------------------------------- | ---------------- | ------------------------------------------------------ |
| GET    | `/admin/accounts/import`          | `accounts.index` | Imports so far                                         |
| POST   | `/admin/accounts/import/check`    | `accounts.post`  | Read a file and match its ledgers; saves nothing       |
| POST   | `/admin/accounts/import`          | `accounts.post`  | Bring in: the file again, the location and the choices |
| POST   | `/admin/accounts/import/:id/undo` | `accounts.lock`  | Undo an import (Administrator)                         |
| GET    | `/admin/accounts/export`          | `accounts.index` | A file: `format`, `from`, `to`, `locationId`           |

Every route covers the whole company and needs every location (`403 location_out_of_scope`; [the place guard](../backend/security-and-identity.md)).

The file is read in the browser and sent as text (`ImportInput.text`). Bring in sends the same text again with `locationId` and the person's `choices`, each a ledger name with the ledger or group picked for it. The export answers `{ fileName, text }`.

### How large a file may be

One import takes a file of up to 5 MB. That is the one ceiling (`IMPORT_FILE_MAX_BYTES` in `packages/contracts/src/values.ts`); the other limits follow from it and are stated together in `packages/contracts/src/books-import.ts`.

| Where it is checked                         | Limit                                                                                                                                     | Why                                                                                                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| The screen, before the file is read         | The file's size: 5 MB (`IMPORT_FILE_MAX_BYTES`). A larger file is refused with "This file is larger than 5 MB, the most one import takes" | The figure a person is told                                                                                                          |
| The contract                                | As many characters of text as the file has bytes (`IMPORT_TEXT_MAX_CHARS`)                                                                | The text of a file is never longer than its bytes                                                                                    |
| The API's two import routes                 | A request of 12 MB (`IMPORT_BODY_MAX_BYTES`)                                                                                              | Sent as JSON, a quote or a line break is written as two bytes, so the text can double; the request also carries the person's choices |
| The edge, for `/admin/accounts/import` only | `client_max_body_size 12m` in a location of its own                                                                                       | The same request has to pass the proxy in front of the API                                                                           |

The import routes name their own request limit with `@RouteConfig({ bodyLimit })`, and `bodyLimitFromRouteConfig` (`apps/api/src/common/route-body-limit.ts`) copies it onto the route when the API starts. The edge has a location for the import's address that is `location /` of the API with the larger limit (`docker/production/nginx/edge.conf.template`, and `docker/stack/nginx/edge.conf` for the local stack). Every other route and address keeps the ordinary limits ([Request lifecycle](../backend/request-lifecycle.md)). `scripts/deploy/edge-config.test.mjs` fails when the contract, the two edge files and the location drift apart.

A large file waits for its turn among the other large requests before it is read ([Request lifecycle](../backend/request-lifecycle.md)). Bringing in keeps its turn until every ledger is made and the journal is posted, because the file's rows stay in memory until then.

A request that is still too large (a file full of characters that JSON writes at length) is answered `413`, and the page says the same words.

### Refusals

| Code                        | Meaning                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| `import_nothing_read`       | No ledgers could be read from the file                                                          |
| `import_ledgers_to_choose`  | A ledger with a balance has no place                                                            |
| `import_not_balanced`       | Debits and credits differ                                                                       |
| `import_nothing_to_bring`   | Every balance in the file is zero                                                               |
| `import_too_many_rows`      | The file has more rows than one import takes; the refusal names the limit                       |
| `import_name_length`        | A new ledger's, customer's or supplier's name is shorter or longer than the books can hold      |
| `import_too_large`          | The balances come to more than one entry of the books can hold                                  |
| `location_unknown`          | The location does not exist                                                                     |
| `import_group_unknown`      | A group chosen for a new ledger is not in the chart                                             |
| `import_not_found`          | No such import (404)                                                                            |
| `import_undone`             | The import is already undone                                                                    |
| `import_books_in_use`       | Entries have been posted since the import                                                       |
| `opening_year_closed`       | The first year of the books is closed, so what stood before it is final (409)                   |
| `import_start_differs`      | The start day typed is not the books start day the company has, which the refusal names (409)   |
| `import_already_brought_in` | The same balances already stand for the start day and location (409)                            |
| `export_too_large`          | The period holds more than 20,000 vouchers, or more audit entries than the edit log reads whole |
| `report_period_backwards`   | The period ends before it starts                                                                |

## Extending

**A program with its own layout.** Add its name to `ImportSource`, write a reader beside `parseTallyMasters` that returns `ImportedLedger` rows (name, group, primary group, opening balance with debits positive), and choose it in `readFile` in `apps/api/src/ledger/books-import.ts`. Matching, the checks and the journal need no change.

**An export format.** Add it to `BooksExportFormat` and a branch to `BooksExportService.export`, and add `export_format_<key>` to both languages.

## Limitations

- An import reads balances only. The **Start** choice "With the full history of past vouchers" is shown disabled.
- Zoho, Busy and Marg files are read as the template's four columns; a file in the program's own layout is rearranged first.
- A second import with other balances can be brought in after the first. Only the same balances for the same start day and location are held back; an import saved before imports were named is not compared.
- The Tally export writes every voucher as a journal, whatever its kind here.
