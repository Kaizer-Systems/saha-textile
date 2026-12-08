---
title: Storefront Cutover
description: How catalogue data, search, old addresses and stock alerts fit together.
status: implemented
audience: [beginner, backend, operator]
last_verified: '2026-12-02'
source_of_truth:
    - packages/adapters-db-mongo/src/seed/seed-demo-catalogue.ts
    - packages/adapters-db-mongo/src/seed/legacy-addresses.ts
    - apps/api/src/search/meilisearch-search.ts
    - apps/api/src/search/listing-document.ts
    - apps/api/src/catalog/catalog-search.controller.ts
    - packages/core-domain/src/catalog/legacy-resolve.ts
    - packages/core-domain/src/catalog/stock-alerts.ts
    - packages/adapters-queue-bullmq/src/bullmq-media-queue.ts
    - packages/adapters-db-mongo/src/models/search-outbox.model.ts
    - packages/core-domain/src/catalog/weekly-insight.ts
---

# Storefront cutover

This page explains how the storefront's catalogue data, search, old addresses and related features fit together.

## Catalogue data

The storefront reads products from MongoDB through the API. Meilisearch runs as a private container. Its index holds words, filter values, a listing price for sorting and filtering, and product ids. A search returns ids, and the API loads the cards shown from MongoDB, so selling prices are always read back from MongoDB. If search is down, category pages render normally and `GET /catalog/search` answers `search_unavailable`.

A product save writes one row to `searchOutbox`. The API or the worker sends the row to the index and marks it done. Done rows stay for 14 days, so a newly built index can replay the changes made while it was being built.

## Old addresses

Addresses from the previous website are listed in `packages/adapters-db-mongo/src/seed/legacy-addresses.ts`. The seed writes a row only when it is approved. An unapproved row fails the seed and names itself.

The storefront resolves an old address in one hop, with the rules in `packages/core-domain/src/catalog/legacy-resolve.ts`. It lowercases the address and drops a trailing slash, a `/page/N` tail and shop filters. It then checks WordPress patterns, then an exact redirect row, then the same path with a language prefix if that page exists. A bare address lands in English (`/en`). A row never applies to a page that exists under a language: the old `/videos` row moves the bare address to `/en/videos`, and `/en/videos` itself is the shop's video page. Anything else answers `410`; the home page is never a fallback. A language the shop does not show answers `301` to the same page in English. Admin operators manage rows on the redirect screen. A retired collection gets an automatic row unless an operator has saved one for it.

## Stock alerts

**Notify me** is a signed-in request for one variant. A guest's click is held in session storage and replayed after sign-in. The worker checks alerts every 15 minutes (the `stock-alerts` job) and sends a message when the variant can be bought. A row is marked notified only after the provider accepts the message, so a failed or suppressed send is tried again.

## Content and relations

FAQ entries and product questions use the admin FAQ and questions screens. Related and upsell products are saved from the product form. Cross-sell and bought-together relations are written by the weekly insight job on the worker, which also assigns the bestseller and trending badges. It runs on Mondays at 04:00 IST and replaces the rows of the same week, so a re-run changes nothing; with no orders it clears the badges.
