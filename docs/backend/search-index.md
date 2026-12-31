---
title: Search index
description: The versioned Meilisearch index, its copies, the search change queue, search at release time and the nightly check.
status: implemented
audience: [backend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - apps/api/src/search/search-index-version.ts
    - apps/api/src/search/meilisearch-search.ts
    - apps/api/src/search/search-release.ts
    - apps/api/src/config/app-config.ts
    - apps/api/src/rebuild-search-index.ts
    - apps/api/src/worker/media-worker.ts
    - packages/core-domain/src/catalog/search-sync.ts
    - packages/core-domain/src/ports/search-outbox.repository.ts
    - packages/adapters-db-mongo/src/repositories/search-outbox.repository.ts
    - packages/adapters-db-mongo/src/release/search-marker.ts
---

# Search index

MongoDB is the source of truth. The Meilisearch index is derived from it and can always be rebuilt. This page covers how the index is named and built, how it runs as several copies, how product changes reach it, what happens to search during a release, and the nightly check.

## Versioned index

The index name carries a version: `products_v<SEARCH_INDEX_VERSION>`, for example `products_v1`. The version lives in `apps/api/src/search/search-index-version.ts`.

- Raise `SEARCH_INDEX_VERSION` only when the index's fields or settings change. A new version is built beside the live one, while the shop keeps reading the old index.
- **A build is all or nothing.** The products are read from MongoDB 200 at a time (`livePages`), each page is sent before the next one is read, and they go into an index beside the one in use (`<index>_next`). Only when Meilisearch says it holds as many products as were sent do the two change places, in one step. Until then, and when a page can't be read or isn't taken, shoppers search the index they had.
- Each build is recorded in `<base>_builds` with its version, product count and finish time. Reads switch to the new version only once its build record is complete.
- The previous version is kept for rollback; older versions are removed.
- The index's settings carry the admin's search words as synonyms. The API, the worker and the release script read them from MongoDB (`storedSynonyms`, `apps/api/src/search/stored-synonyms.ts`) each time they apply the settings: when a language is added or removed, on a build, when the worker rebuilds a copy, and at a release. An API copy never sends back an older list it kept in memory.
- Waiting on Meilisearch follows task progress. A build fails when a task fails or when no progress is seen for 60 seconds, not after a fixed total time, so a large catalogue does not fail a release.

## Several copies

Meilisearch can run as one server or as one full copy per server. Each copy holds the whole index; there is no sharding.

- **Settings.** `MEILISEARCH_HOSTS` lists every copy, comma-separated, this server's own copy first. Without it, `MEILISEARCH_HOST` names the one copy. Each address is checked at start (`apps/api/src/config/app-config.ts`); a wrong one stops the start. Every copy must accept the same API key. A layout with several servers creates it from a fixed id (`searchKeyUid` in `scripts/deploy/layout/parts.mjs`), so its value follows from the master key and is the same on every copy.
- **Writes go to every copy.** Each product change, settings change and search-word change is sent to every copy, and each copy's tasks are followed on their own. A copy that does not answer never holds the others back.
- **Progress per copy.** Each queue row records the copies that took it (`copiesDone`). A row is done once every copy has it; until then the worker keeps offering it to the copies that are missing it, with the usual backoff. A copy that comes back takes its waiting changes in order.
- **Searches go to the copy in step.** The API ranks the copies every 15 seconds and again as soon as one fails: copies with this version built and no change waiting longer than 60 seconds come first, then copies that are behind (least behind first), then a copy without this version's index, then one that does not answer. Equal copies keep the configured order, so each server reads its own copy. A copy that fails a search is skipped for that search and the next one is asked. A copy that is behind is asked only when no copy in step answers.
- **No copy answers.** `GET /catalog/search` answers 503 and category listings fall back to MongoDB (`catalog/resilient-listing.ts`), as with one copy.
- **Rebuilt from MongoDB.** MongoDB stays the source. On each drain, the worker rebuilds a copy that has lost this version's index (a new or wiped server), or one with a change waiting longer than 30 minutes (`SEARCH_COPY_REBUILD_AFTER_MS`). The rebuild indexes every live product with the current settings and search words, replays the changes saved meanwhile, and records the copy as having every earlier change.
- **Readiness.** With several copies, `GET /health/ready` names how many are ready, for example `2 of 3 search copies ready`, and reports search as up while at least one copy answers with this version's index. Each copy has 1 second to answer it.

With one copy, the queue keeps a single done mark, searches go to the one server, and readiness reports search without a copy count.

## Change queue

Product saves reach the index through a queue in MongoDB, `searchOutbox`, so a save never waits for search and a change is never lost while search is down.

- The queue row is written in the same transaction as the product save, one row per product.
- **What an entry copies from elsewhere.** A change to something entries hold asks for its products in its own transaction, together with its line in the edit log: a category's name, a search word or the "show first" order, a sale's start, end, cancel or change while it runs, tags put on or taken off products, and the rating a review's approval or rejection changes. If the queue can't be written, the change is not saved.
- **Large asks.** A change that reaches more than 500 products (`SEARCH_ROWS_AT_ONCE`), such as a sale over the whole shop, does not write their rows in its transaction. It saves the list of their ids instead, 5,000 to a row, in `searchRequestLists`, which nothing else writes. Every order writes the rows of its products in its own transaction, so a sale that wrote thirty thousand of them in one step would hold the orders up, or be held up by them, at the very moment it starts. The worker turns the lists into rows at the start of each pass, 500 at a time and outside any transaction, and removes a list once its rows are written. A worker that stops in between starts that list again, and two at once write the same rows.
- **Sent at once.** After the save, the API sends the first 200 products itself (`SEARCH_AT_ONCE`). The rest of a large ask waits for the worker.
- **Sale prices.** The worker, a rebuild and the nightly check write the prices of the sales running at that moment, as the API does: `searchEntriesFor` lays the sale prices over the variants. The worker reads the sales again for every batch and works out their prices from the products of that batch (`publishedSales`). A batch whose sales can't be read is not written, and its changes wait.
- Each document carries the admin's search words, read through `SearchVocabularyService`. The service keeps the words, the "show first" categories and the category tree in memory. A save that changes them raises the change record `search-vocabulary`, and every API copy drops its copy within moments (the MongoDB change stream, with a 30 s re-read behind it). A copy that missed every signal reloads after 5 minutes (`SEARCH_VOCABULARY_MAX_AGE_MS`), so no copy writes documents with old words for longer.
- The worker drains the queue every 30 seconds, 200 rows at a time, and goes on for up to 20 seconds while whole batches are waiting, so a sale over thirty thousand products reaches search within minutes. A failed row is retried with backoff from 30 seconds up to 30 minutes. With several copies, each copy takes the rows it has not taken yet on its own.
- Finished rows are kept for 14 days, then removed by a TTL index.
- **Stock that moved.** Every stock move writes the same row in its own transaction (`requestStockMoved`), with a mark (`stockMovedMark`) that asks for the sets holding the piece as well. `FollowedStockMovement`, the outermost wrapper of the stock movement port, does it for all of them, so no mover has to. A product save, Go Live, Take off shop, Discontinue and a set's save ask the same way. A product that leaves a category keeps that category on its row (`leftCategoryIds`) until the request ends, so the worker finds the sets filled from it once the leaving is final. Each pass of the worker first works out those sets' stock (`drainStockMoved`) and queues them, so they reach the index in the same round. A mark ends only after its sets are saved, and only while no newer move replaced it; it is apart from the search request, so a product save that sends the row to search at once never ends it.
- After an index build, the queue is replayed, so changes made during the build are not lost. The build's start is noted before its first product is read, so a change saved while it reads is among them. The index gets its settings once more when it takes its place, so search words saved during the build stay. One worker copy also replays them once in each release, after its queues are served.
- `GET /health/ready` reports search as `degraded`, with the queue size and oldest waiting change (the products of lists not yet turned into rows included), when the index is unreachable. The shop keeps selling; `GET /catalog/search` answers 503.

## Search at release time

The release steps include a search step (see [Release steps](../deployment/release-steps.md)).

- If this release's search version is already built, the step only applies current settings and search words.
- If it is missing, the step builds it before the apps switch.
- With several copies, the step does this per copy: settings where the version is built, a build where it is missing. A copy that does not answer is named in the step's output and is caught up by the worker when it is back. The step stops only when no copy answers.
- The step's check passes once every copy that answers has this version built. When one has not, the check names the copy and what it lacks: the index, the build record, or a finished build record (for example `products_v1 was not recorded as built: no build record on http://split-b.search.staging.internal:7701`).
- If Meilisearch is down and the search version has not changed, the release goes ahead with search marked `degraded`; queued changes are applied when search returns. A release that needs a new search version waits for search.
- The deployed version is recorded in the `releaseMarkers` collection.

## Nightly check

At 03:00 IST the worker compares the index with MongoDB, a page at a time: neither side's whole list is in memory (`checkSearchIndex`). First it goes through the index and asks MongoDB which of each page's entries are live, then through the products, 500 at a time, and asks the index which of the live ones it holds. It queues live products missing from the index, index entries without a matching live product, and every product changed since the last check that finished, at least the last day's; the next drain repairs them like any other change. Nights without a check, when search was down, therefore leave nothing out. Each result (live, indexed, missing, extra, recent, queued) is stored in `searchChecks` for 90 days. With several copies, each copy with this version built is compared on its own and stored as its own result; the check stops when no copy has this version built. The check ends by sending the search words' synonyms to the copies it compared, in case the send right after a word's save failed.

## Commands

| Command                                                    | What it does                                                                            |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `pnpm --filter @saha-textile/api search:rebuild`           | Rebuilds this version's index from MongoDB, on every copy that answers. Safe to repeat. |
| `pnpm --filter @saha-textile/api search:rebuild --release` | Builds only when this version is missing; otherwise applies settings and search words.  |
| `pnpm local:refresh`                                       | Runs every release step on this computer, search included.                              |
