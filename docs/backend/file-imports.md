---
title: Files of any size
description: How a file with any number of rows is brought in - sent to the storage, read and written in batches, checked against itself, counted in one step, and taken back.
status: implemented
audience: [backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src/file-imports.ts
    - packages/core-domain/src/file-imports
    - packages/core-domain/src/ports/file-import.repository.ts
    - packages/adapters-db-mongo/src/models/file-import.model.ts
    - packages/adapters-db-mongo/src/repositories/file-import.repository.ts
    - packages/adapters-storage-spaces/src/spaces-storage.adapter.ts
    - apps/api/src/file-imports
    - apps/api/src/worker/file-import-round.ts
    - apps/admin/src/app/core/file-imports
---

# Files of any size

A file that somebody brings in, such as a list of parcels, has no limit on its rows or its size. This page is for whoever adds a kind of file, and for whoever looks after the server while a large one runs.

The whole file counts at one moment, or not at all. Until then nobody sees any of it in a list or a report. Between the first byte and that moment the work can stop anywhere, for as long as it likes, and goes on from where it stood.

## From the file to the books

| State        | What happens                                                                                    | Who does it |
| ------------ | ----------------------------------------------------------------------------------------------- | ----------- |
| `arriving`   | The browser sends the file to the storage in parts                                              | the browser |
| `columns`    | The worker reads the heading; the person says which column holds what, for a kind that needs it | both        |
| `reading`    | Every row is read, kept as a waiting row, and marked where something is odd                     | the worker  |
| `matching`   | Every row is matched to what the system holds                                                   | the worker  |
| `placing`    | The person answers the rows that need an answer, then presses **Bring in**                      | the person  |
| `bringing`   | The rows are written where they will count, unseen                                              | the worker  |
| `checking`   | The file is read a second time and held against both                                            | the worker  |
| `last_step`  | The import counts, in one step                                                                  | the API     |
| `brought_in` | It counts. Its marked rows are kept, the file and the waiting rows are removed                  | the worker  |

Besides these there are `needs_you` (the last step was refused and says why), `stopped` (the file can't be brought in, or the check found a difference), `removing` and `given_up`, and `undone`.

What may follow from what stands in one table, `IMPORT_TABLE` (`import-table.ts`): every state with every event. The services ask it, and nothing else decides.

## What people see

- **The sending** goes on while the admin is open, also on other pages, and the tab asks before it closes. Three parts are on their way at a time. When the line is down the admin tries again after 5, then 15, then every 30 seconds.
- **An upload that was cut off** goes on when the same file is chosen again for the same record. The admin makes a mark from every byte of the file (`sameness`), so a file with one letter changed is another file. Another file is refused while one is under way, and takes the place of one that stopped.
- **The marked rows** come 50 at a time, those that need an answer first (`GET …/rows?page=N&show=all|open|answered|marked`), with the name of whoever answered one. A row takes an answer only in the state `placing`.
- **The tray** shows each file under way in this browser. **The bell** asks `GET /admin/file-imports` once a minute: the files the person began that wait for an answer, were refused or stopped, and those that came in, or were given up because nothing arrived for a day, within the last 24 hours. An Administrator also hears of every file that waits for room on the disk. At most 20 are told of at once.

Everything shown comes from the import's own record. No page counts rows.

## Why it can stop anywhere

- **One batch is one step.** A batch moves the import's record past its rows and then writes them, in one transaction. The move comes first and holds only while the record still says the same state, the same run of it and the same row, so two workers at one moment meet there and not at a row. A worker that was overtaken writes nothing, also when it wakes up much later.
- **Everything is in the record.** The next worker goes on from the byte and the row that stand there. Nothing is kept in a worker's memory or on a server's disk.
- **The storage is never asked inside a step.** The worker reads first and writes after. Each answer's own mark and range are checked, so a file that changed in the storage is refused.
- **It waits by itself.** When the storage doesn't answer, when the database's disk has too little room, or when a batch fails for an unknown reason, the record says so and the import is tried again after 5 seconds, then at longer intervals up to a minute, without end.
- **A row that ends the worker is found.** A batch that was begun three times without an end is done row by row. The row that still can't be done stops the import and is named.

## The check

`checking` reads the file again, with its batches cut at other places than the first time. Each row is compared with the waiting row and with what was written. The database itself adds both up. At the end these must agree:

- the rows and the bytes of the file, and its lines: the heading's, the blank ones and the rows';
- every sum the kind keeps, as whole paise of any length;
- what the rows come in with, and what the person was shown before **Bring in**;
- how often each mark came up;
- the first and the last row of what waited and of what was written.

Any difference stops the import, and nothing of it counts. There is no way round the check.

## What the file says and what comes in

The record holds two sums. `sums` is the file's own, as it was read; a row that has to be answered, or has no amount, is nil in it. `answered` is what people's answers change: for each answered row what it comes in with (`comesIn`), less what was read from it. Both together are what comes in. `answered` is written in the same step as the answer, from the row as it stood before, so an answer that is changed or typed again as the file has it is never counted twice. Show both to the person before **Bring in**.

An answer names the one it was made from: `expectedUpdatedAt` is when the answer that the person saw on that row was given, or null where they saw none. When another one stands there by then, the answer is refused with `import_changed` and nothing is written. The same answer sent again changes nothing, so a press that is repeated after its reply was lost does no harm.

## Nobody else waits for it

- A batch is to take about a quarter of a second (`import-pace.ts`). It grows from 20 rows up to 1,000 while it is quicker, shrinks at once when it is slower, and never holds more than 2 MB of the file and one row.
- When the database is busy the import rests as long as its last batch took, then twice as long each time, up to 5 seconds. It always goes on afterwards.
- A round of work lasts 20 seconds at most and takes its 30 MB beside the photos, so a photo that needs the worker's whole room gets its turn.
- Several imports take turns, batch by batch.
- A batch takes no turn of the books and no number. Only the last step does what other saves do.

The worker's timed job is `worker-file-imports`, every 2 seconds. The API has two: `file-import-last-steps` every 3 seconds, and `file-import-forgotten` every hour, which gives up an upload nobody went on with for a day, and after a second day also one the storage gives no answer about.

## The disk

A database whose disk is full ends itself ([When the disk is full](../deployment/deploy-and-recovery.md#when-the-disk-is-full)). So before its first batch in each round an import works out how much room the rest of it needs, half as much again to be safe, and waits while a sixth of the disk (5 GB at least) would not stay free. It waits with the reason `room` and the bytes it is short of, and goes on by itself when there is room. Make room on the server, or give the import up: everything it wrote is then taken away.

## Giving up and taking back

- **Give up** is possible at any point before the import counts. What was written is taken away in batches, then the file and the waiting rows.
- **The marked rows** stay with an import that counts (`fileImportRows`), as they were then and with the answers given, so the same list can be opened later. They go with an undo.
- **Undo** takes back an import that counts. The kind's own `uncount` and the change of state are one step: every list and report answers as before it from that moment on. The rows it had written, which nobody sees any more, are taken away afterwards.
- A second press on either does nothing.

## Adding a kind of file

A kind has two parts. Both name the same `kind`.

1. **Its work**, in the worker (`ImportWork`): how a row is read, what it is matched to, where it is written, what should stand there, how the database adds it up, and how it is taken away. `read` must give the same for the same row each time, since the file is read twice. Put it into `works` in `media-worker.ts`.
2. **Its last step**, in the API (`ImportKindHere`): `count` and `uncount` with their lines in the edit log, which columns and answers fit, what a row comes in with, and the right a person needs. Call `FileImportsService.onLastStep` from the module's `onModuleInit`.

The kind's own route begins an import with `FileImportsService.start`, after it has looked at the record the file is for. Name that record's place kind in `IMPORT_PLACE` (`place-resolvers.ts`), so a file belongs to the location its record does. From then on the routes under [`/admin/file-imports`](/api/route-inventory) serve every kind.

A row has a `key`: what its kind knows it by, such as a number or a name. `lookUp` can ask for the last row before the batch that has the same one, so the second row of a number is known for the second wherever the batches are cut. The database answers from an index and looks at one row of each key.

`basis` is a mark of everything the rows are matched against. Take one that changes whenever that does: `count` compares it, and refuses when something changed between the match and the last step.

What can be odd in any file is found and marked by the common part. `read` gets a row that couldn't be taken apart with its `fault` and without cells, and has only to leave its values empty:

| Code                 | What was found                                                                                                                     | What follows                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `file_rows_too_wide` | Most of the first rows have more cells than the heading names: a column without a name, or amounts such as 1,250.00 without quotes | The file is refused                                                                    |
| `file_breaks_off`    | The file ends inside a row                                                                                                         | The file is refused, with the row                                                      |
| `cells_differ`       | More cells than the heading names; or fewer, and a quote where none may stand or a cell of another sort than its column holds      | The row has no cells and waits for an answer: nobody can tell which cell belongs where |
| `quote_open`         | A quote that is never closed                                                                                                       | Its first line waits for an answer, and the next line is read as a row                 |
| `too_long`           | A row of more than 1 MB                                                                                                            | The row waits for an answer                                                            |
| `perhaps_several`    | A row over several lines, each of which alone has as many cells                                                                    | Marked; the row is taken as it stands                                                  |
| `stray_quote`        | A quote where none may stand, as in 12" wide                                                                                       | Marked; that cell is taken as it is written                                            |
| `cells_fewer`        | Fewer cells than the heading, and nothing in a column that nearly every row fills                                                  | Marked; the row is taken as it stands                                                  |
| `letters_damaged`    | A letter that can't be shown, in a cell the kind reads                                                                             | Marked; the cell is taken as it is                                                     |
| `last_row_open`      | No line end after the last row, so nobody can tell whether its last cell is whole                                                  | Marked; the row is taken as it stands                                                  |

### Rows with too few cells

The start of the file shows what each column holds: a few digits, amounts, long numbers that name something, days, words, or words with digits in them. It also shows which columns nearly every row fills. Both stand in the record with the heading (`sorts` and `filled`), so both readings of the file measure a row alike. Only rows with all their cells show what a column holds.

A row with fewer cells than the heading is taken only when each of its cells may stand in its column. Under `AWB, Consignee, Charge, Tax` the row `SR4,250.00,45.00` has an amount where a name belongs. It gets `cells_differ` and waits for an answer, and the tax is never taken for the charge. `SR6,Mou,70.00` fits, but has no tax where nearly every row has one, so it is taken and marked `cells_fewer`.

Mark what is odd in a row instead of refusing the file. A mark tells the person; a mark that `stops` needs an answer before **Bring in**. A row that is only marked may be corrected in the same way. Give every refusal and every mark words in both languages.

## How it is proved

The rules every import must keep are written as one function, `brokenRules` (`packages/core-domain/test/file-import-rules.ts`), which looks at the stored rows, the record, the storage and what readers see. The tests call it after every single write, with a stop before and after each, with two workers, and with the storage gone at each of its calls. The files are made from a number, and a second reader in the test, which holds the whole file at once, says what its rows are. The same tests run on a real MongoDB replica set (`file-import.persistence.test.ts`).

## Limitations

- One kind of file is brought in this way: a delivery partner's list of parcels ([Delivery partners' bills](../accounts/delivery-bills.md)).
- It reads CSV text in UTF-8 and UTF-16. An Excel or PDF file is refused by name.
- One row may be 1 MB long. A longer one is kept as a marked row without its cells.
- A CSV row may have fewer cells than the heading, since Excel leaves empty last cells out. A cell missing in its middle then can't be seen where the columns beside it hold the same sort of thing and the last column is often empty: a weight, a charge and a tax are all amounts. The same holds for a file none of whose first rows has all its cells. Nor can a comma too many be seen in a row whose last cells were left out: under `AWB, Charge, Note` the row `T1,1,250.00` has three cells, and is taken for a 1 with a 250.00 behind it. The person compares the file's total before **Bring in**. In an Excel file each cell says where it stands, so its reader must place cells by their address and never count them.
- The nightly backup takes the waiting rows along (`importRows_<id>`, a collection for each import). They are there only while an import runs, and go with it. A backup isn't made at one moment, so it may catch an import half-way. After a restore such an import stops at its own check, or because its file or some of its rows are missing. Nothing of it counts; give it up and bring the file again.
- After an older backup is put back, no record knows the files of imports that began after it was made. They stay in the storage under `imports/` until somebody deletes them there.

## Related pages

- [Queues and the worker](./queues-and-worker.md)
- [Many copies of the API](./many-copies.md)
- [Saves that add something once](./adds-once.md)
