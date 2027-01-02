---
title: Storefront data and search
description: How the storefront's catalogue data, search, old addresses, stock alerts and product relations fit together.
status: implemented
audience: [beginner, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - packages/adapters-db-mongo/src/seed/seed-demo-catalogue.ts
    - packages/adapters-db-mongo/src/seed/legacy-addresses.ts
    - apps/api/src/search/meilisearch-search.ts
    - apps/api/src/search/listing-document.ts
    - apps/api/src/catalog/catalog-search.controller.ts
    - packages/core-domain/src/catalog/legacy-resolve.ts
    - packages/core-domain/src/catalog/stock-alerts.ts
    - packages/core-domain/src/catalog/search-sync.ts
    - apps/api/src/worker/stock-alert-run.ts
    - packages/adapters-queue-bullmq/src/bullmq-media-queue.ts
    - packages/adapters-db-mongo/src/models/search-outbox.model.ts
    - packages/core-domain/src/catalog/weekly-insight.ts
---

# Storefront data and search

This page explains how the storefront reads its catalogue, how search follows MongoDB, how an address from the previous website resolves, how a back-in-stock request is answered, and where FAQ entries and product relations come from.

## Catalogue data

The storefront reads products from MongoDB through the API. Meilisearch runs as a private container. Its index holds words, filter values, a listing price for sorting and filtering, and product ids. A search returns ids, and the API loads the cards shown from MongoDB, so selling prices are always read back from MongoDB. If search is down, category pages render normally and `GET /catalog/search` answers `search_unavailable`.

A product save writes one row to `searchOutbox`. The API tries to send the row to the index at once, with the product read again as it is stored by then; what search refuses waits for the worker, which drains the queue every 30 seconds. A change that reaches more than 500 products saves the list of them in `searchRequestLists` instead, and the worker turns it into rows. A row is done once every search copy has it. Done rows stay for 14 days, so a newly built index can replay the changes made while it was being built. Every stock move, and a product save, writes the row in its own transaction with a mark, and the worker then works out the stock of the sets holding that product. See [Search index](../backend/search-index.md).

## Old addresses

Addresses from the previous website are listed in `packages/adapters-db-mongo/src/seed/legacy-addresses.ts`. The seed writes a row only when it is approved. An unapproved row fails the seed and names itself.

The storefront resolves an old address in one hop, with the rules in `packages/core-domain/src/catalog/legacy-resolve.ts`. It lowercases the address and drops a trailing slash, a `/page/N` tail and shop filters. It then checks WordPress patterns, then an exact redirect row, then the same path with a language prefix if that page exists. A bare address lands in English (`/en`). A row never applies to a page that exists under a language: the old `/videos` row moves the bare address to `/en/videos`, and `/en/videos` itself is the shop's video page. A product's address that is not on the shop answers `404`, because the product may come back; anything else answers `410`, and the home page is never a fallback. A language the shop does not show answers `301` to the same page in English. Admin operators manage rows on the redirect screen. A retired collection gets an automatic row unless an operator has saved one for it.

## Stock alerts

**Notify me** is a signed-in request for one variant. A guest's click is held in the tab's session storage for up to 30 minutes and sent by the first shop page that opens once the guest has signed in ([Notify me across sign-in](../business-flows/cart-and-intent.md#notify-me-across-sign-in)).

- **Only waiting requests are kept.** `stockAlerts` holds the requests still waiting. A tap adds one with an id of its own (`ntf_<uuid>`). A second tap for the same variant while one waits changes nothing: a unique index allows one waiting request per customer and variant.
- **The check.** The worker reads the waiting requests every 15 minutes (the `stock-alerts` job) and emails `back_in_stock` when the variant can be bought on the website.
- **Emails off: the run is skipped.** Before listing anything, the job asks the notification adapter whether back-in-stock emails may go now (`NotificationSendCheck.stoppedNow`), by the same checks a send makes before the provider: the email kill switch for transactional messages and the message's template set to disabled (Settings › Notification settings), the Back in stock email switch (Settings › Communications), and a place left in the period's email plan. If any says no, the run sends nothing and records nothing, and its run record says why. The waiting requests go on the first run after emails are back on. If emails go off during a run (the plan's limit is reached), the request that met the refusal waits and the run stops there.
- **After the email.** Once the provider accepts the email, the request leaves `stockAlerts`. A later tap, for example after the variant sells out and comes back, starts a new request and a new email.
- **Failed and held sends.** A send that fails records why on the request (`lastError`), which keeps waiting and is tried again on the next run under the same key (the outbox tries a failed key again).
- **Deleted customers.** A request whose customer is gone or deleted is never sent and stays waiting.
- **Never twice.** Each email carries the key `stock:<request id>`, which the notification outbox claims before sending. Two copies of the job, or the run after a send whose removal failed, get the outbox's earlier answer under that key instead of a second email, and then remove the request. An answer of `delivered` or `undelivered` (a delivery report came meanwhile) is an email the provider accepted, the same as `sent`. Because each request has its own id, a new request never reuses an earlier email's key.
- **A refused send moves to the next key.** The outbox keeps a suppressed answer for good under its key, so a request refused while emails were off would get that refusal on every later run. A suppressed send never reached the provider, so the job sends such a request under its next key, `stock:<request id>:2`, then `:3`, skipping every key the outbox refused. A key that was sent, is being sent or failed is kept, so the no-second-email rule above still holds.
- **What is kept after the email.** No list of who was told is kept beside the outbox, which already records each sent email under its key. Business Insights' demand score counts the requests asked within a range, sent or not, so a sent request leaves its product, variant and dates, without the customer, in `sentStockAlerts`. Release migration `0032-stock-alerts-waiting-only` moves any request marked as emailed (`notifiedAt` set) there.

## Content and relations

FAQ entries and product questions use the admin FAQ and questions screens. Related and upsell products are saved from the product form. Cross-sell and bought-together relations are written by the weekly insight job on the worker, which also assigns the bestseller and trending badges. It runs on Mondays at 04:00 IST, or at the worker's next start when every worker was off at that hour. It replaces the rows of the same week, so a re-run changes nothing; with no orders it clears the badges.
