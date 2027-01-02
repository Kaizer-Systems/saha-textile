---
title: Schema Nebula
description: Interactive map of MongoDB collections, with solid and planned stars, and their relationships.
slug: /database/schema-nebula
wide: true
status: implemented
audience: [beginner, backend, operator]
last_verified: '2027-01-02'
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
    - packages/contracts/src/promotional-sms-hours.ts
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

The map has 244 stars: 228 solid and 16 planned. They fall into 16 clusters, which include the accounts families: company and locations, accounts and books, tax documents, banking and cash, and payroll.

Some collections sit with the area they serve, beside their nearest neighbour:

| Collections                                                                                                          | Where they sit                                                                                                                                                      | What they hold                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `insightSettings`, `insightNotes`, `insightCharts`, `insightBoards`, `postalPlaces`                                  | With `analyticsDailyAggregates`, whose grains are `site`, `product`, `variant`, `category`, `search_query`, `currency`, `gateway`, `sales`, `returns` and `credits` | Business Insights; `postalPlaces` is the order globe's postal codes and cities                                                                                                |
| `giftCards`, `giftCardLots`, `giftCardEntries`, `giftCardOccasions`, `giftCardDesigns`, `giftCardSettings`           | The commerce and fulfilment cluster                                                                                                                                 | [Gift cards](/business-flows/gift-cards)                                                                                                                                      |
| `stockOutNotes`                                                                                                      | The commerce and fulfilment cluster                                                                                                                                 | An order's pieces checked at one place before its tax invoice                                                                                                                 |
| `commissionRuleSets`, `commissionRuleSetVersions`, `commissionSettings`, `commissionExceptions`, `commissionEntries` | With payroll                                                                                                                                                        | Salesman commission                                                                                                                                                           |
| `govCorrections`                                                                                                     | With the tax documents                                                                                                                                              | Corrections filed with, or demanded by, the government                                                                                                                        |
| `paperBooks`, `paperLeaves`                                                                                          | With the tax documents                                                                                                                                              | The paper invoice books for sales written by hand while the system is down, and one line per leaf entered or cancelled                                                        |
| `adminUserExtraPermissions`, `staffIdReservations`                                                                   | With identity and access                                                                                                                                            | Each extra permission given to one person; each staff ID ever given                                                                                                           |
| `sentStockAlerts`                                                                                                    | Beside `stockAlerts`, which holds only the requests still waiting                                                                                                   | The back-in-stock requests whose email went, kept only for the Insights demand count, without the customer                                                                    |
| `marketingConsents`, `marketingConsentEvents`, `termsAcceptances`                                                    | Beside `consentEvents`, which keeps only the cookie box's choices                                                                                                   | One record per person with an email and an SMS switch for offers; every yes and no, add-only, as the proof; every tick of the terms box with the page versions agreed to      |
| `heldOfferSms`                                                                                                       | Beside `messageOutbox`                                                                                                                                              | Every offer SMS batched for its own country's sending window, one per event and person                                                                                        |
| `countryTimeZones`, `promotionalSmsHours`, `countryHolidays`, `promotionalSmsCounts`                                 | With `heldOfferSms`                                                                                                                                                 | When offer SMS go to each country: its time zones, its dated hours, its public holidays, and the daily count                                                                  |
| `countriesNotOffered`                                                                                                | Beside `languages` and the site settings                                                                                                                            | The countries every country and phone-code list leaves out, one row for each ISO code; see [Countries we don't offer](../admin/countries-not-offered.md)                      |
| `jobLeases`, `jobRuns`, `changeSignals`, `serverWatches`, `sharedCertificates`                                       | With `sequences` and `issuedNumbers` (the register of issued document numbers) in the platform sequencing cluster                                                   | Timed-job leases and run records, change signals, the servers' health watches and the shared public certificate, shared by every copy of the API or the shop when several run |
| `previewCodes`, `criticalCssAnswers`                                                                                 | With the page and content collections                                                                                                                               | One-minute preview codes; the critical CSS answers that every shop copy shares                                                                                                |
| `edocSessions`                                                                                                       | With the e-invoice and e-way bill collections                                                                                                                       | The sign-ins to the e-invoice and e-way bill services that every API copy shares                                                                                              |

Runtime collections that exist to keep other records safe are not stars: `authRateLimits`, `pendingSignups`, `pendingContactChanges`, `pendingAccountMessages`, `waitingMessages`, `releaseMigrations`, `releaseMarkers`, `searchChecks`, `searchRequestLists`, `attributeChanges`, `insightOrderChanges`, `cashTurns`, `storageReservations`, `giftCardWrongCodes`, `mailboxOutbox`, `supplierBillKeys`, `supplierReturnNotes` and `onceKeys`. `searchOutbox` is the exception: it has a model and stays on the map as a planned star.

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
