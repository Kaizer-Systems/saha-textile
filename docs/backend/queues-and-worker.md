---
title: Queues and the worker
description: The BullMQ queues, the one Redis connection builder, the worker's leased recurring jobs, the Redis safety net, start-up tasks, health answers and the drain on stop.
status: implemented
audience: [backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - packages/adapters-queue-bullmq/src/redis-connection.ts
    - packages/adapters-queue-bullmq/src/bullmq-media-queue.ts
    - packages/core-domain/src/ports/lost-jobs.port.ts
    - packages/core-domain/src/media/reconcile-media-jobs.ts
    - packages/core-domain/src/balances/compare-balances.ts
    - packages/core-domain/src/catalog/attribute-changes.ts
    - apps/api/src/worker/attribute-follow.ts
    - packages/adapters-db-mongo/src/repositories/balance-comparison.ts
    - packages/adapters-db-mongo/src/repositories/media-waiting-work.repository.ts
    - apps/api/src/worker.ts
    - apps/api/src/worker/media-worker.ts
    - apps/api/src/worker/lost-document.ts
    - apps/api/src/worker/counted-jobs.ts
    - apps/api/src/infra/waiting-media-jobs.ts
    - packages/adapters-pdf-chromium/src/chromium-document-renderer.ts
    - packages/adapters-pdf-chromium/src/container-memory.ts
    - packages/adapters-pdf-chromium/src/paper-parts.ts
    - packages/adapters-pdf-chromium/src/joined-pdf.ts
    - packages/core-domain/src/documents/long-paper.ts
    - packages/adapters-queue-bullmq/src/bullmq-document-queue.ts
    - apps/api/src/worker/leased-schedules.ts
    - apps/api/src/worker/lease-run.ts
    - apps/api/src/worker/worker-health.ts
    - docker/images/worker-health.sh
    - apps/api/src/worker/timed-jobs.ts
    - apps/api/src/worker/file-import-round.ts
    - apps/api/src/insights/insights-refresh.ts
    - apps/api/src/insights/insights-context.ts
---

# Queues and the worker

Background work runs in the worker process (`node --expose-gc dist/worker.js`, the same image as the API with a different command). The API hands work to it through BullMQ queues in Redis. MongoDB holds every fact; Redis holds only the queues. Any number of worker copies can run, on one server or several: every recurring job runs under a lease, every job is keyed by its record, and a safety net queues lost work again from the database.

## The queues

| Queue                         | Sent by                                                                                  | Worked by                       | Job key                                                                                                                                                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `saha-textile-media`          | the API (photos, cuts, Replaces, .zip downloads, purges) and the worker's own schedulers | the worker                      | `process-<asset>`, `reprocess-<asset>-<reason>`, `replace-<asset>`, `cut-<asset>`, `zip-<zip>`, `delete-media-<its photos>`, `page-warm-<page>-<moment>`; the other jobs (purges, file deletes, dropped cuts, word spots) are not keyed |
| `saha-textile-documents`      | the API (PDFs)                                                                           | the worker (Chromium)           | none: the API waits up to 45 s for the PDF, the job is tried once and the person can press again                                                                                                                                        |
| `saha-textile-long-documents` | the API (PDFs too long for one go)                                                       | the worker (Chromium)           | none: the same with a wait of 55 s; the paper is drawn in parts                                                                                                                                                                         |
| `saha-textile-gift-cards`     | the API (cards sent at a moment)                                                         | the API's gift-card send worker | `send-<card>`                                                                                                                                                                                                                           |

A keyed job folds a second request into the one still waiting or running. A finished job keeps its key for a day of history, so a request a person can make again on the same record (Reprocess, Replace, a swatch cut, Delete for good) clears a finished or failed job first. A cut asked for while its earlier cut is running is queued after it under its own id, so it reads the new original. Versions asked for while a `reprocess` job is making the ones asked for before are queued the same way, because that job took its list when it began, and so are the sizes of a product's first photo, because its job only marks a photo that another job has taken.

A job carries only what names its work, and a handler answers with counts and ids, never with a file. BullMQ writes a job's data into its record and its answer into the record and into the queue's list of events, which holds about 10,000 of them, and a server's Redis has 192 MB and refuses writes once it is full (`noeviction`). What is larger waits under a key of its own that ends by itself, as a document does.

The queue counts on the operations address (`BullMqQueueStats`) read the media queue and both document queues.

### While Redis is away

A queue's connection waits for Redis without end, which is right for a worker and wrong for a request. So in the API a media job or a gift card's job that Redis has not taken within 2 seconds is refused (`REDIS_ANSWER`, the one place for that time). After one such refusal the next ones come at once, so versions asked for 60 photos wait 2 seconds and not two minutes (`AnswerLimit`). The queue has then sent Redis one question of its own, and its answer ends this without a restart. The worker and the seeds wait as before.

What is saved is answered as saved, also while Redis is away. Where the saved record says itself that the work waits, the request asks once (`askWorker`) and something finds the record later:

| Saved                                                                                                     | Found again by                                                  |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| an upload that finished, a swatch cut, a version                                                          | the [safety net](#the-redis-safety-net), within about 7 minutes |
| a Replace, a focal point, a new web file name on a photo with versions, older versions brought up to date | the safety net: each runs as a Replace                          |
| a .zip                                                                                                    | the safety net                                                  |
| a swatch cut that took another one's place                                                                | the nightly sweep of the cuts nothing uses (`cut-sweep`)        |
| files a photo has let go (`keptFiles`)                                                                    | the daily sweep of kept files                                   |
| a gift card set for a moment                                                                              | the gift-card round, every 5 minutes from the card's moment     |

Where nothing would say so, the save doesn't depend on that answer: the request is written down in the save's own transaction (`WaitingMediaJobs.keep`) and handed over after it (`send`), as the [messages that follow a change](notifications.md#messages-that-follow-a-change) are. One that Redis doesn't take stays on that list, and its round, every 20 seconds on one API copy, hands it over within about a minute of Redis being back.

**The row stays until the work is done.** Redis may lose a job it has taken, when it comes back empty. So the job names its row (`waits`: the row's id and the request), and the worker takes the row off after the work (`rowsGoWithTheirJobs`). A row has no end date.

- An hour after a job was handed over, the round looks at its row again. For a job planned for a later moment (`page-warm`, files that may still be uploading) the hour begins at that moment. A queue that still has the job keeps it as it is, because one request is one job there; otherwise the job goes in again.
- Every request has a name of its own. When a save asks for the same work once more, the worker that did the earlier request leaves the later one's row alone.
- While a photo is being made, files that wait for it and a new web file name are looked at again after five minutes.
- A job that failed as often as it is tried keeps its row, marked `stuck` with the day it began and the last error. It is tried again a day later, and the mark goes with the row once the work is done. Until then the admin's Worklist shows it ([`photo_work_stuck`](../admin/worklist.md)).
- While two releases run beside each other, a worker of the older one does the work and leaves the row: the repeat does nothing and takes it off. A new worker whose row is gone already takes off nothing.

A large import can leave many thousands of rows. In one round the messages go first, then work nobody has handed over, and only then at most 200 rows that are looked at again (`LOOKED_AT_A_ROUND`), each time the one that waited longest, by the index `{ seen, heldUntil }`. When Redis refuses a job, the round hands over no more.

| Written down with                                                                                                                                                 | The job              | Handed over a second time                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------- |
| a product, for its first photo                                                                                                                                    | `reprocess`, primary | The worker looks at the photo's files first and makes none when they are all there (`processMainPhoto`) |
| a product or an attribute, for a cut left                                                                                                                         | `drop-cut`           | The cut has gone                                                                                        |
| a file made private, for its public address                                                                                                                       | `purge`              | The CDN forgets it once more; the next visitor is refused by Spaces                                     |
| a new web file name on a photo without versions                                                                                                                   | `reprocess`, slug    | Every file wears the name already (`wearsItsName`), so none is made again                               |
| a review's edit or rejection, Delete for good, the nightly purge of the Trash, a cancelled upload and an email picture deleted in Clean up, for the files that go | `delete-objects`     | The files have gone; one whose address a record names again by then stays (`deleteFiles`)               |
| a Go Live, a waiting one that goes live, and Put back                                                                                                             | `page-warm`          | The queue keeps one job per page and moment; asking for a page changes nothing                          |

The rows of `purge` and `delete-objects` carry the file names and addresses as they were in the step (`WaitingFiles`), on purpose: the record that named them has gone by then or names others. Nobody renames a stored file, and the job asks the records once more, just before it deletes one, whether any of them names it.

## PDFs in the worker

The worker draws one document at a time, in one Chromium that opens on the first PDF and closes after a minute without work, or once it has [drawn enough](#a-browser-draws-a-certain-amount). Laying a page out takes memory by the cell of its tables, so a paper too long for one go is drawn [in parts](#a-paper-too-long-for-one-go) that each fit beside the worker's other work.

The page and its PDF never go into the job. The API puts the page and its pictures under `saha-textile-documents:page:<job>`, which lasts as long as the API waits, and the worker deletes it when it begins to draw. The PDF waits under `saha-textile-documents:pdf:<job>` for two minutes at most, and the API deletes it once it is read. The job says which paper it is and how many table rows and letters its page has, and answers with the name of the PDF's key. Its id is random, so the keys can't be guessed from one another. When a key has ended before it is read, the document ends as `document_too_slow`.

In the job both would stay in Redis long after they were read, and about a hundred invoices made at once would fill it. At its start a worker lets go of what an older release left there (`clearOldDocuments`): events older than two minutes and finished jobs past their time. Several workers can do it at once.

A document that can't be drawn ends by name (`DocumentRenderError`), and the API answers 503 with that code:

- `document_too_large`: the worker's memory was about to run out, or the browser ended for want of it. The job isn't given to another worker (`maxStalledCount: 0`), which it would take down as well.
- `document_too_slow`: it took longer than `PDF_RENDER_TIMEOUT_MS` to be drawn, or it wasn't done within the API's wait, 15 seconds more (`PDF_WAIT_MS`): no worker took it, or other work left it no room. A document still in the queue is then taken out.

After either, the browser is ended at once with all its parts and the next document gets a new one. It isn't only asked to close: in a container that is nearly full it never gets to it, and goes on growing. A failed job stays in Redis for a day, without its page. The log has one line on it: which paper (`stockCount`, `labels`, `export`), its table rows and letters, and the memory that was held. The title stays out, because a statement's names a person.

The memory is looked at before it is full. While a document is drawn, a thread of its own reads fifty times a second what the container's programs hold for themselves and share with each other (`anon`, `shmem` and `kernel` in cgroup v2's `memory.stat`; `kernel` is there since Linux 5.18, and our servers run Ubuntu 26.04 with Linux 7). Once less than 200 MB of the container's limit is left beside it (`FOR_PROGRAM_FILES` in `container-memory.ts`), the browser is ended at once with all its parts (`SIGKILL` to its process group). That room is needed by the files of the programs themselves. Without it the kernel drops and reads them again without end, no program is out of memory by its count, and the whole worker stands still: neither the document's time limit nor any other job runs. The room is a fixed amount, because it doesn't grow with the container. Where there is no such limit, as on a developer's Mac, nothing is looked at.

The thread (`MemoryWatch`, `memory-watch-thread.ts`) asks the worker's main thread for nothing. It starts with each browser and is told its process group before anything is drawn, so it needs no answer at the moment that counts, and it ends with the browser. A program that is held up as the memory runs out stays so, because its own files are dropped and read again; only what ran a moment ago stays in memory. So every look also goes the way that ends the browser, with signal 0, which only asks whether it is there. What the thread saw it writes down before it ends the browser, in memory both threads share. When the main thread runs again, the news of the end, the browser's own error and the document's time limit may all be due at once: what was written down decides, and the document is too large, not too slow.

No document is drawn while nobody watches. When the figures can't be read five times in a row, the thread ends the browser as well. When the thread itself fails, the browser is let go. Either way the document is drawn once more, with a new browser and a new thread; if that fails too, the answer is `document_too_slow`, which asks the person to try again, and the log says what stopped the watch.

The memory is the whole container's, so a photo being made beside a short invoice can bring it to that mark. The invoice isn't called too large then. If a job of the media queue ran while it was drawn (`countedJobs`), it is drawn again as soon as there is 100 MB more room than it had taken, or nothing else is at work. A document also begins only once 220 MB are free, which the shortest papers take. When the photos keep the memory to the end of the API's wait, the answer is `document_too_slow`.

Photos and documents take turns where both don't fit (`Room` in `room-for-photos.ts`, which the renderer asks through `OtherWork`):

- A short document and ordinary photos are made side by side. No document waits for a photo that leaves room for a short one.
- A photo that takes more than 344 MB on a worker of 1 GB leaves none. A document waits until it is made, and its own time begins when it starts to be drawn. While a document waits or is drawn, no such photo begins; between two documents one may.
- A long document that lacked room beside ordinary photos is drawn again without them: those in hand are finished, and no other begins until it is done.
- A round of bringing in files counts as an ordinary photo of 30 MB and ends after 20 seconds at most ([Files brought in](#files-brought-in)).

What a photo is counted with, and how photos share the room among themselves, is on [Media pipeline](./media-pipeline.md#how-many-photos-at-once). After each photo node clears away what is done with, so its file doesn't take the room of the next document. A document that comes to the mark with nothing beside it is `document_too_large`, if its browser was a new one.

A browser keeps some of the memory of every document it has drawn, and node keeps the finished PDFs until it runs short itself. So a long document can lack room after ten others that it has in a new worker. When its browser had drawn others before, it is drawn once more: in a new browser, after node has cleared away what is done with. That, and the same after each photo, is what the worker's `--expose-gc` is for.

The limits are for a worker of 1 GB, the least the planner gives one on a server of any size (`MEMORY_SIZES` in `scripts/deploy/layout/memory.mjs`). In a worker that is given less by hand, a print may end with one of these two codes.

The server has no fonts of a desktop, so a character that a page's own fonts lack prints as a blank there and looks right everywhere else. Every print loads the three files of `apps/api/src/documents/document-fonts.ts` (Public Sans with ₹, Noto Sans Bengali). The image adds DejaVu for three signs those files lack (→ ✓ └). `prints-have-their-fonts.test.ts` reads each print against the fonts it carries, and fails when a new place that prints is not among them.

A page also counts as loaded before its fonts have come: the browser asks for the second and the third only once the first is there, and text whose font is still on its way prints as nothing. So the renderer asks the page until every font has come, within the time limit of one document, and prints then. `prints-say-their-words.test.ts` draws every kind of print in a real browser, once with fonts that come late, and reads the words back out of the PDF.

### A browser draws a certain amount

Something of every document is kept for as long as its browser lives, in the worker's own program as well, and clearing node's memory doesn't give it back: 456 MB were held after 480 papers, and 316 MB once the browser had been replaced. So a browser draws work of 30,000 elements (`A_BROWSERS_WORK`), and the next document gets a new one. A browser is never taken away from a document that is being drawn in it. With this and parts of 4,000 elements, the worker's program and the browser together stay under 740 MB. From about 800 MB on, the files of the programs don’t fit beside them and are read again without end: an export that takes 12 s then took up to 55.

### A paper too long for one go

A long paper is drawn in parts, one after another, and the parts are joined into one PDF. The person gets one file that looks as if it had been drawn in one go: the same rows on the same pages, the table's heading on each of them, the totals and the signatures once at the end, and "Page 7 of 212" counted over the whole paper.

**Where it may be cut.** The HTML of a paper says so itself, in comments that a paper drawn in one go carries without a trace (`long-paper.ts` in core-domain). `cutBetweenRows` marks a table, `cutInside` something else that stands around several pieces, and `onItsOwnPage` a thing that begins a page of its own, such as a sheet of labels. `pageNumberRule` and `pageHeadRule` mark the rules in the style sheet that write the page numbers and the words above the later pages. A value on a paper has its `<` escaped, so nothing a person types can be read as such a mark. A template that holds a list without a limit is written with these functions. One that isn't is drawn in one go, and refused where that doesn't fit.

**When.** `isLongPaper` counts the elements of the page, because a browser's memory goes to them. Above 4,000 (`DRAWN_IN_ONE_GO`) a paper is drawn in parts of that size: a tax invoice from about 280 lines, a purchase order from 440, a count sheet from 560, an export of twelve columns from 300 rows. A part that runs short of memory is halved and drawn again, down to 500 elements; only a paper of which not even that can be drawn is `document_too_large`. A shorter paper that runs short, because the worker had less room than usual, is drawn in parts as well.

**A part is cut where a page ends anyway.** Each part holds more rows than are kept of it: the renderer reads from the printed part on which page each row stands, keeps the pages up to the last one that begins with a new row, and begins the next part with that row. So no page is left half empty where two parts meet (`PaperParts` in `paper-parts.ts`). For the parts to match each other to the point:

- each part carries, unseen, the widest cells of the whole table, so its columns are as wide as in the others;
- each part also carries, unseen, what stands beside the rows. When one thing is wider than the page, a browser prints every page smaller so that it fits, and without that thing a part would have larger letters than the part before it;
- a later part begins with the row before its first one, on a page that isn't kept, so the line between the two rows is the same;
- a row is never divided between two pages.

**Joining** is done with `@cantoo/pdf-lib` (`joined-pdf.ts`), which is read when the first long paper is drawn. A part is added and let go, and node clears it away, before the next one is drawn. What is the same in several parts, such as the shapes of the letters and the logo, is kept once. The page numbers are only known at the end, so they are drawn last, on empty pages of the same sizes, and laid over the others; a band at the foot of the pages, such as an e-invoice's number, is laid over with them. The parts are only in the worker's memory: nothing is written to its disk, and all of it is gone when the worker stops.

**Several papers in one file** come to the renderer as separate pages (`more` in `DocumentRenderRequest`), because what stands above and below a page is written once for a whole print: drawn together, every paper would carry the first one's name, band and count. Short ones are drawn up to ten in a turn, one after another in the same tab, and joined like parts; a long one among them is drawn in parts of its own. A few that don't fit the memory together are drawn one at a time. A file of many papers counts as a long paper (`isLongDocument`): beginning a paper takes about as long as 300 elements. In Redis they wait under `saha-textile-documents:papers:<job>` and not under the key of a single page: while a release replaces the API and the workers one after another, a worker of the version before finds nothing there and the person is asked to try again, where it would otherwise print the first paper alone.

**Others go first.** Long papers have a queue of their own, and the worker takes one of them at a time beside the queue for short ones. Both use the same browser, which draws one thing at a time, and between two parts every short paper that waits has its turn. So a receipt never waits longer than one part takes.

**Only as long as somebody waits.** The API waits 55 seconds (`LONG_PDF_WAIT_MS`), because the server in front of it gives an answer up after 60. While it does, a key `saha-textile-documents:asked:<job>` stands in Redis. When a person closes the page on an export, the API lets go of the key, and the worker, which looks every second, draws no further part. When the first parts show that the whole paper can't be ready in time, it is refused at once as `document_too_large`. What a worker of 1 GB with one CPU and a disk of 100 MB/s draws in that time, after hundreds of other papers and with short ones in between:

| Paper                                       | Time       | File      |
| ------------------------------------------- | ---------- | --------- |
| export, 1,666 rows of twelve columns        | 12 s       | 1.1 MB    |
| export, 5,000 rows of four columns          | 11 s       | 1.2 MB    |
| stock count or opening stock of 10,000 rows | 31 s       | 3 to 4 MB |
| 5,000 labels                                | 25 s       | 0.9 MB    |
| 100 payslips in one file                    | 29 to 33 s | 1.1 MB    |
| 50 papers of 20 lines in one file           | 20 to 25 s | 0.8 MB    |

An opening stock of 20,000 rows takes about a minute and is refused. An invoice asked for beside the export waited 2 seconds at most.

**What joining doesn't carry over.** The parts, and the papers of a file of several, have no tags for screen readers, which take several times the room of the page itself; a paper drawn in one go in a file of its own has them. None of our papers has a digital signature in its file. The QR code and the numbers of an e-invoice are drawings and letters like any other and stay as they are.

`prints-say-their-words.test.ts` draws every business paper that holds a list with 1,500 rows, in parts and in one go, and compares what each page says and where on it every line begins. `papers-in-one-file.test.ts` does the same for files of several papers: each page must be the one its paper has when it is printed alone.

## One Redis connection builder

Every queue, worker and count takes its connection from `redisConnectionOptions(config)` in `redis-connection.ts`; work outside BullMQ (the shared request limits) opens a plain client with `createRedisClient(config, purpose, overrides)` on the same connection, named `saha-textile-<purpose>` in Redis's client list. The config is checked with zod.

With Sentinels, a connection that owes an answer and stays silent for 15 seconds is closed and opened again (`REDIS_SILENT_MS`), a connection to the main Redis that does not open within 3 seconds is given up and the Sentinels are asked again, and a Sentinel that does not answer within 2 seconds is passed over. A frozen server or a cut network keeps connections open without a word, so without these limits a server waited minutes for Redis after the network was back. A short read that closes its queue at once (`BullMqQueueStats`) does not listen to the Sentinels: closing a queue leaves those listeners open.

The Sentinels' word that another Redis is the main one closes a client's connection, so that it asks again. A client that is already asking doesn't listen for it (`MainRedisConnector`): it would take that word for a wish to close and never connect again, and the copy would stay not ready until somebody started it again.

- With one Redis (`REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `REDIS_DB`) the options are host, port, database, password and `maxRetriesPerRequest: null` (a BullMQ worker's blocking command waits for Redis instead of giving up).
- With `REDIS_SENTINELS` (comma-separated `host:port`, `[ipv6]:port` allowed) and `REDIS_MASTER_NAME` set together, the same config asks the Sentinels for the main Redis, listens for a promotion (`failoverDetector`), and opens the connection again when a demoted main answers `READONLY`. `REDIS_SENTINEL_PASSWORD` is the Sentinels' own password when they ask for one. Standbys need three Sentinels on three servers, so the layout lists them only then.

A shared-limit client passes `{ enableOfflineQueue: false, maxRetriesPerRequest: 1 }` so it fails fast and the limit fails open.

## Recurring jobs under a lease

The media queue's 21 recurring jobs are listed once in `MEDIA_SCHEDULES` (scheduler name, job, and a cron time in India time or an interval). The worker registers them at start with `upsertJobScheduler`, which is idempotent.

A job at a clock time whose hour passes while every worker is off, or busy with other work, runs as soon as one is free, once, however many nights it missed. `registerSchedules` leaves such a waiting run in the queue: BullMQ drops it when the same schedule is put in again, and names the next night, or the next Monday for a weekly job. A job with a changed time starts from its new time.

BullMQ queues a scheduler's next run the moment the current one starts, and a worker takes two jobs at a time, so a run longer than its interval, or two worker copies, could otherwise run the same job twice at once. `leaseScheduledHandlers` runs every recurring job's handler under its own lease, `worker-<scheduler>` (for example `worker-media-gc`), in the `jobLeases` collection on the database's clock:

- a run whose lease another run holds never runs beside it. A job whose next run is close (every 30 s, 1 minute or 2 minutes) ends at once and returns `{ skipped: 'running-elsewhere' }`;
- a job at a set time, or every 15 minutes or more, waits for its lease instead (`waitsForItsLease`): it asks again every 2 s for the lease's own 120 s and one more ask. A held lease is either a run still going or a run whose worker was killed, and the queue hands a killed worker's job out again before the dead run's lease has lapsed. After a killed run the waiting run gets the lease when it lapses and does the night's work; when the lease is still held after that, its holder is alive and the run ends skipped. A skipped run counts as finished in the queue, so without the wait a nightly job would wait for its next night;
- the lease is renewed every third of its 120 s while the run lasts, and given back at the end; a worker that stops lets it lapse;
- each run holds the lease as `<holder>:<run>`, because a lease is re-entrant for its holder and two runs in one process must not share it;
- each run leaves a row in `jobRuns` (job, holder, start, outcome `done`, `failed` or `lost`, what it said); the jobs every 30 s, 1 minute and 2 minutes leave one only when they fail or lose their lease;
- a run whose worker was killed is recorded as `lost` by the worker that takes its lease over ([Many copies of the API](./many-copies.md#timed-jobs-one-schedule-any-copy));
- a failed run fails its BullMQ job, so the queue's retries apply.

The operations address lists these jobs beside the API's own (`GET /ops/timed-jobs`): how the last run ended, on which copy, and when each is next due, the worker's read from its queue.

`JOB_SPEED` (development-only, the two-copy test stack) divides every interval; clock times stay as they are, as the API's timed jobs do.

## Products that follow a changed attribute

Products hold copies of the names and looks of the values they offer. A save of an attribute writes down what they have to follow as a row of `attributeChanges`, in its own transaction, and the API lets the first 500 products follow right after it. The job `attribute-changes` takes up the rest every 30 seconds (`followAttributeChanges`), for up to 20 seconds a run.

Each part is one transaction (`followAttributePart`): it reads the attribute's first waiting change and the attribute as it is now, writes the next 500 products in id order, asks search for them, and notes the last product in the row, or takes the row away after the last part. Two runs at once write the same row, so MongoDB runs one of them again and it goes on behind the other. A run that is cut short leaves the row at the part before. An attribute that fails keeps its row and holds no other back; the run then fails and names it. What a product shows in between is on [Attributes](../admin/attributes.md#when-the-products-follow).

## The nightly balances check

Some figures are kept because adding up their entries at every read would take too long. Each step that writes an entry moves the figure with it. The worker compares the two every night at 05:00 IST (`balance-check`) and names what differs. It never corrects anything: which side is right is for a person to say.

| Compared                           | With                                                                                                                   |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| An item's stock, held and reserved | Its places; each place with its movements; the stock with the pieces that have a cost; the pieces kept off the website |
| A wallet                           | Its entries                                                                                                            |
| What is left on a gift card        | Its lots, and the lots with the card's entries                                                                         |
| How often a coupon was used        | The orders that used it                                                                                                |
| What an order says was paid        | Its payments that came in                                                                                              |
| What a purchase bill says was paid | Its payments, TDS included, and set-offs that weren't undone                                                           |
| What another bill says was paid    | Its payment vouchers and set-offs: expense bills, self-invoices and bills brought in from the old books                |
| An order's refunds                 | Its payments, by the release's own check                                                                               |
| What staff owe of their advances   | The Staff advances ledger                                                                                              |
| A launch that is live              | Its list of products or its report: with neither, nothing says whether it finished                                     |
| The values a product offers        | Its attribute's values                                                                                                 |

- `compareBalances` (core) goes through each figure 200 at a time. `MongoBalanceComparison` reads each page in one transaction, so a sale going on meanwhile is never taken for a difference. Refunds are read twice instead, and only what is there both times is named.
- The run's words start with what differs, by SKU, number or id, never by a person's name. They stand on the Release Console's Schedules page like every run's; the worker's log has every difference.
- A figure that can't be read doesn't keep the others from being compared. The run then ends as failed and the queue tries it again.
- While a place that began or stopped selling on the website is being counted again, its share of the website's stock is left out.

## Insights: one refresh at a time

The Business Insights summaries are refreshed by a page that finds them older than two minutes (any API copy), by the worker every 2 minutes, and nightly. All three take the one lease `insights-refresh` (`runInsightsRefresh`). A page that finds another refresh running waits for it, looking every half second for up to 15 s, then answers from the summaries as they stand. The 2-minute worker run skips; the nightly run fails so the queue tries it again shortly. Rows are upserted by their id and the rows an order does not have any more are removed afterwards, so two refreshes that did meet would both finish and a reader never sees an order without its rows.

## The Redis safety net

Redis can lose jobs: a failover drops the last moment of writes, a wiped Redis drops everything, an enqueue fails while Redis is away, and a worker stopped mid-job leaves its photo held. The record in MongoDB still says the work waits. The worker's timed job `worker-safety-net` (the cluster's scheduled jobs: one copy at a time, every 5 minutes) does two things:

1. It registers every recurring job again, so a scheduler lost with Redis comes back (the search change queue, Insights, stock alerts and the rest); a run already due keeps its place.
2. It runs `reconcileMediaJobs`, which looks at records unchanged for 2 minutes and queues their job again under its own key, so it is never doubled. A lost job is queued again within about 7 minutes.

| Record says                        | Queue holds                                       | The safety net                                                                                                                                                                                                       |
| ---------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| photo or cut `queued`              | nothing, or a run that ended before it was queued | queues `process` (a photo) or `cut` (a cut) again                                                                                                                                                                    |
| photo or cut `queued`              | a run that ended after it was queued              | leaves it: that run saw it                                                                                                                                                                                           |
| photo or cut `processing`          | no live job under any key that may hold it        | puts it back to `queued` and queues it again, up to 5 takes, from the second on alone in the worker's room for photos; then ends it as `failed` with `worker_stopped`, or as `ready` when it had its pictures before |
| version `making` on a ready photo  | no live job under any key that may hold it        | queues `reprocess` for its versions, or `cut` for a cut whose photo was replaced                                                                                                                                     |
| Replace `queued`                   | nothing, or an earlier run                        | queues `replace` again                                                                                                                                                                                               |
| Replace `making`                   | no live job                                       | back to `queued` and queued again, alone as well, up to 5 takes and within an hour of the request; after that `failed` with `worker_stopped` (the photo keeps its old pictures; the person can press Replace again)  |
| .zip `adding`, within its 24 hours | nothing                                           | queues `zip` again                                                                                                                                                                                                   |

Every reset is one conditional update that matches only while the record's state and `updatedAt` are what was read, so a worker finishing at that moment always wins, and of several safety nets at once exactly one moves a record. The reads use three partial indexes on `mediaAssets` (`processing.state`, `versions.state` and `replacing.phase`, each + `updatedAt`) and the .zip sweep's index, so they stay small at any catalogue size.

Work the safety net does not need to cover:

- **Gift cards sent at a moment.** The gift-card round (every 5 minutes, in the API) sends every card whose moment has passed straight from the database, whether or not its delayed job survived.
- **Search changes.** They wait in the `searchOutbox` collection, those of a very large ask in `searchRequestLists` until the drain turns them into rows; the drain is a recurring job, which step 1 brings back.
- **PDFs.** The API waits for each one; a lost job ends that request, and the person presses again ([PDFs in the worker](#pdfs-in-the-worker)).
- **Page warms, purges and file deletes.** Those a save asks for wait beside it while Redis is away ([While Redis is away](#while-redis-is-away)). One that Redis loses after it took it is not asked for again: a lost warm leaves a page cold for its first visitor, and a lost delete leaves files the nightly Spaces check reports. A delete is tried for nearly two days before it is given up.

## Files brought in

The worker's timed job `worker-file-imports` goes on with every file somebody is bringing in ([Files of any size](./file-imports.md)). It runs under a lease of 30 seconds in one worker at a time and looks for work every 2 seconds. It uses no queue: each import's record in MongoDB says what is done and what is next, so nothing of it is lost with Redis, and after a worker stops, another goes on with it. `fileImportRound` (`file-import-round.ts`) lets each round in beside the photos.

## Start-up tasks

The worker runs its start-up work through the cluster's start-up task registry:

- `media-roles` (keyed, same result twice) before it takes jobs, so the first photo is made with every size;
- `email-pictures-home` (under a lease, once per release) after the queues are served: every photo whose making stopped at the `email/` folder is sent back as a `reprocess` job ([Media pipeline](./media-pipeline.md#pictures-made-once-per-photo));
- `search-catch-up` (under a lease, once per release) after it: the changes the old release took while this one's search index was built or switched in. Jobs never wait for it.

## Health and the drain

The worker answers on port 4001, never published: `GET /health/live` is 200 while the process runs; `GET /health/ready` is 200 while it takes jobs and 503 before it starts and from the first moment of a stop. Both answer on the container's loopback address, for its health check, and on its private address, for the server's scaler (Server Scaler). The container's health check (`worker-health` in the image) reads `/health/ready`, and ends a worker that has given no answer at all for eight checks, so that it starts again ([When a worker stands still](../deployment/deploy-and-recovery.md#when-a-worker-stands-still)). So a deploy starts the new worker, waits until it is ready, then stops the old one. A second worker on the same machine (local stacks) goes on without health answers.

`POST /control/hold` and `POST /control/resume` answer on the loopback address only: the host helper takes a worker copy out of the work (`docker exec … wget --post-data= http://127.0.0.1:4001/control/hold`) and puts it back. A held worker takes no new job from any queue and finishes the ones it has. It stays ready, because held is not broken, and its health answers say `"held": true`.

On SIGTERM or SIGINT the worker:

1. answers 503 on `/health/ready` and takes no new job;
2. gives the running jobs 75 s to finish, while the cluster's scheduled jobs stop and give their leases back;
3. closes the browser, the queues and MongoDB, and exits.

A job still running after 75 s goes back to the queue for another worker when its lock lapses; every job is keyed and safe to run again, and a photo left held is put back by the safety net. The worker's container stop grace is 90 s.
