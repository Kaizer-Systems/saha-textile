---
title: Schema Nebula
description: Interactive map of MongoDB collections, with solid and planned stars, and their relationships.
slug: /database/schema-nebula
wide: true
status: implemented
audience: [beginner, backend, operator]
last_verified: '2026-12-23'
search_keywords: 'schema nebula collections database mongodb star map models ghosts graph relationships bounded context DEC'
source_of_truth:
    - docs/engineering-live-context/owner-decisions-log.mdx
    - docs/engineering-live-context/account-separation-task-handoff.mdx
    - docs/engineering-live-context/api-db-development-roadmap-with-pending-decision-gates.mdx
    - docs/engineering-live-context/codex-catalog-db-architecture-assessment-and-plan.mdx
    - docs/engineering-live-context/codex-auth-architecture-db-and-request-plan.mdx
    - docs/engineering-live-context/pending-decisions.mdx
    - docs/engineering-live-context/project-progress.mdx
    - docs/engineering-live-context/saha-textile-technical-knowledgebase.mdx
    - packages/adapters-db-mongo/src/models
    - packages/adapters-db-mongo/src/collection-names.ts
    - packages/adapters-db-mongo/test/collection-names.test.ts
    - packages/adapters-db-mongo/test/rbac-persistence.test.ts
    - packages/contracts/src/marketing-consent.ts
    - packages/contracts/src/notification.ts
    - packages/contracts/src/stock-alert.ts
    - docs/_data/portal-manifest.json
    - docs/_data/instruments/schema-nebula.json
    - apps/developer-portal/plugins/portal-data/compiler.js
    - apps/developer-portal/src/data/portal-data.ts
    - apps/developer-portal/src/data/schema-nebula.ts
    - apps/developer-portal/src/components/SchemaNebula
hide_table_of_contents: true
---

import { SchemaNebula } from '@site/src/components/SchemaNebula';

<SchemaNebula />

## How to read the map

Schema Nebula is an interactive map of the MongoDB collections in the platform design. Each star is one physical collection, and one collection is one star. The map is not a live database browser, and it does not show data.

| Signal             | Meaning                                                |
| ------------------ | ------------------------------------------------------ |
| Solid star         | A Mongo model exists for this collection.              |
| Dashed star        | The collection is planned and has no model.            |
| Cluster            | A visual grouping by business context.                 |
| Cyan relationship  | The selected collection references that collection.    |
| Amber relationship | Another collection references the selected collection. |
| Decision badge     | An open decision affects the collection's final shape. |

The map has 229 stars: 212 solid and 17 planned. They fall into 16 clusters, which include the accounts families: company and locations, accounts and books, tax documents, banking and cash, and payroll. Business Insights collections (`insightSettings`, `insightNotes`, `insightCharts`, `insightBoards`, and `postalPlaces`, the order globe's postal codes and cities) sit with `analyticsDailyAggregates`, whose grains are `site`, `product`, `variant`, `category`, `search_query`, `currency`, `gateway`, `sales` and `returns`. The gift card collections (`giftCards`, `giftCardLots`, `giftCardEntries`, `giftCardOccasions`, `giftCardDesigns` and `giftCardSettings`; see [Gift cards](/business-flows/gift-cards)) sit with the commerce and fulfilment cluster, as do `stockOutNotes`, an order's pieces checked at one place before its tax invoice. The salesman commission collections (`commissionRuleSets`, `commissionRuleSetVersions`, `commissionSettings`, `commissionExceptions` and `commissionEntries`) sit with payroll, `govCorrections` with the tax documents, and `adminUserExtraPermissions` and `staffIdReservations` with identity and access. `sentStockAlerts`, the back-in-stock requests whose email went (kept only for the Insights demand count, without the customer), sits beside `stockAlerts`, which holds only the requests still waiting. `marketingConsents` (one record per person with an email and an SMS switch for offers), `marketingConsentEvents` (every yes and no, add-only: the proof) and `termsAcceptances` (every tick of the terms box with the page versions agreed to) sit beside `consentEvents`, which keeps only the cookie box's choices. `heldOfferSms`, the offer SMS held until the promotional hours open (one per event and person), sits beside `messageOutbox`. The records that every copy of the API or the shop shares when several run sit next to their nearest neighbours: `jobLeases`, `jobRuns`, `changeSignals`, `serverWatches` and `sharedCertificates` with `sequences` and `issuedNumbers` (the register of issued document numbers) in the platform sequencing cluster, `previewCodes` and `criticalCssAnswers` with the page and content collections, and `edocSessions` with the e-invoice and e-way bill collections.

Runtime collections that exist to keep other records safe are not stars: `authRateLimits`, `pendingSignups`, `pendingContactChanges`, `releaseMigrations`, `releaseMarkers`, `searchChecks`, `storageReservations`, `giftCardWrongCodes` and `mailboxOutbox`. `searchOutbox` is the exception: it has a model and stays on the map as a planned star.

## Controls

- Search by collection name, purpose, context or decision identifier.
- Use **All**, **Solid** and **Ghost** to compare existing and planned collections.
- Select a context to isolate one cluster.
- Use the zoom controls, or `+`, `-` and `0` while the map has focus.
- Tab to stars, and use the arrow keys, Home, End, Enter and Space without a mouse.
- Select a relationship chip to move to that collection.

## How the data is maintained

The collection list is in `docs/_data/instruments/schema-nebula.json`. Each node names its cluster, its purpose, the model file that holds it (`currentModel`, for solid stars) and the collections it references by id. The portal build compares the list with the model files in `packages/adapters-db-mongo/src/models`, the collection references, the decision register and the page metadata. It fails when a model file has no node, when a node names a missing model file, or when the counts in `apps/developer-portal/plugins/portal-data/compiler.js` differ from the file.

To add a collection, add its model, its name in `collection-names.ts`, a node in the data file, and (when the model shares a file with others) its entry in the compiler's `SCHEMA_NEBULA_GROUPED_MODEL_FILES`. Then update `SCHEMA_NEBULA_NODE_COUNT` and `SCHEMA_NEBULA_EXISTING_MODEL_COUNT` in the compiler and the count in `packages/adapters-db-mongo/test/collection-names.test.ts`. That test fails when a collection has a model but no node, unless it is listed as runtime-only or in `GRAPH_RECONCILIATION_OWED`.

## Related pages

Schema Nebula shows which collections exist and how they relate. For fields and indexes, use the [database catalogue](/tools/database-catalogue). For repositories and commands, use the [Mongo adapter map](./current-adapter-map).
