---
title: Admin state and data
wide: true
description: State ownership, data sources, interceptors and runtime configuration in the admin application.
status: implemented
audience: [beginner, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/app.config.ts
    - apps/admin/src/app/core/config/runtime-config.ts
    - apps/admin/src/app/core/interceptors/once-key.interceptor.ts
    - apps/admin/src/app/core/interceptors/once-saves.ts
    - apps/admin/src/app/core/interceptors/auth.interceptor.ts
    - apps/admin/src/app/core/state
    - apps/admin/src/app/core/insights
    - apps/admin/src/app/core/orders/order-draft.store.ts
    - apps/admin/src/app/core/auth/session-refresh-lock.ts
    - apps/admin/src/app/core/auth/csrf-tokens.ts
    - apps/admin/src/app/data-access/queries
    - apps/admin/src/app/data-access/services
---

# Admin state and data

The admin application combines server-state queries, application stores, two cart stores and local reactive forms. Server data comes through TanStack Query; typed gateways (one folder per area under `core/`) make the calls.

## Ownership map

| Concern                          | Owner                                                    | Examples                                                                                                                                                               |
| -------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Remote list and detail lifecycle | TanStack Angular Query                                   | Products, categories, orders, roles, users, customers, notifications, Insights charts                                                                                  |
| Transport                        | Typed gateways and `HttpClient`                          | Gateways under `core/<area>/`, services under `data-access/services`                                                                                                   |
| Session and shell state          | NgRx SignalStore (`core/state`)                          | `AuthStore` (the session, permissions, the `administrator` flag and the books year), `MenuStore`, `LoaderStore`, `SettingStore`                                        |
| Insights view                    | `InsightsState` (`core/insights`)                        | Dates, compare choice, filters and exclusions, mirrored in the page address                                                                                            |
| Create order cart                | SignalStore (`OrderDraftStore`)                          | The order being built on Create order: buyer, lines before the server prices them, the open order to add to, and the order whose held money it uses first (`heldFrom`) |
| Counter-sale bill                | Signals service provided by Create order (`CounterDesk`) | Sold at the counter: the store, the bill's lines, the buyer and the counter quote, until the page is left                                                              |
| Checkout demo cart               | Classic NgRx (`core/state/cart`)                         | Cart reducer and effects of the theme's checkout page, which no route opens; `/order/checkout` is `OrderCheckout`                                                      |
| Form interaction                 | Angular reactive forms and signals                       | Product, coupon, user, role, customer and account forms                                                                                                                |
| Cross-cutting HTTP behaviour     | Interceptors                                             | Cookie credentials, CSRF, loader, error handling, client build header                                                                                                  |

## Insights

Insights reads through `InsightsGateway` (`core/insights/insights.gateway.ts`), one method per chart family, with cache keys in `INSIGHT_KEYS`. The pages call it from `injectQuery`, so every chart caches by its full parameter object.

`InsightsState` is provided by the Insights page and the chart builder, not at root. It holds the dates (`preset`, `from`, `to`, `season`, `compare`), the filters in `FILTER_KEYS`, the `exclude` list (at most ten `<dimension>:<value>` items) and the names shown on the filter chips. The page address holds all of it: `toQuery()` writes it, `fromQuery()` reads it and falls back to the start view (`last_30_days`, compared with last year) when a value is malformed, so a copied link opens the same view. "Make this my default" keeps a person's usual dates in this browser only (`saha-textile-insights-dates`). `echarts-loader.ts` loads Apache ECharts on first use and `chart-tokens.ts` reads the `--ins-*` colours (see [Styles and dark mode](./styles-and-dark-mode)). The chart frame, boards and builder are described in [Business insights](./insights).

The order globe reads through `InsightsGlobeGateway` (`core/insights/insights-globe.gateway.ts`): the counts for a level, and a place's orders. Both reads carry `NO_PAGE_COVER`, so the loader interceptor leaves the page uncovered and the globe says it is loading in place. A covering overlay would take the pointer off a number and close its order panel.

## Data sources

Most screens read the API through a gateway or a query. A few screens read static JSON files from `public/assets/data`:

| Source | Features                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API    | Auth, roles, operators, customers, businesses and zones, orders and counter sales, notification settings, media library and image profiles, banners, reviews, YouTube, products and bundles, categories, attributes, redirects, add-on templates, FAQ, questions, blog, events, coupons, gift cards, stores, mailboxes and the inbox, languages, countries we don't offer, legal pages, Page Builder, search words, Storefront settings, shipping rules and couriers, currencies and exchange rates, suppliers, purchasing, stock, transfers, accounts, cash, payroll, e-documents, Insights, the worklist and the home page widgets |
| JSON   | Countries and states (the customer form, the shipping countries list), the currency lists of Settings › General and the older currency form, navigation badges (product approvals and refunds), the notification inbox, order statuses, points history, the products a theme option picks, refunds, general settings, taxes (the Taxes list and the product form) and theme options                                                                                                                                                                                                                                                  |

`AuthStore.administrator` is the sign-in answer's flag for the Administrator role on an active account. It shapes screens only; the API decides every request itself. `SettingStore` keeps its last copy in this browser's local storage: missing or blocked storage, or a saved copy that cannot be read, counts as nothing saved, and the screen starts from the defaults until the fetch lands.

## Read path

```mermaid
flowchart LR
    Feature["Feature component"] --> Params["Reactive params signal"]
    Params --> Query["injectQuery function"]
    Query --> Gateway["Typed gateway"]
    Gateway --> API["Saha Textile API"]
    Query --> Service["Feature service"]
    Service --> JSON["Static JSON file"]
    Query --> View["data / pending / error state"]
```

Query keys usually include the full parameter object. Keep parameters stable and serializable, and do not create different shapes for the same resource. A gateway-backed query goes through a `Gateway` class (for example `OrdersGateway`, `MediaLibraryGateway`) bound in `app.config.ts` or provided in root; a JSON-backed query goes through a service in `data-access/services`.

A query that never got an answer says so with `isLoadingError()`; `isError()` is also true when only a later refresh failed and the rows already read still stand. A part of a page made of several readings asks `unreadOf(...)` (`core/state/opened-record.ts`), whose **Try again** reads each of them that failed once more. What the page shows then is in [Forms, tables and CRUD](./forms-tables-and-crud.md).

## Write path

In JSON-backed features, list components mark status toggles, delete, bulk delete, approve, export, replicate, refund and settings actions as having no backend. Some forms load a record and then navigate without writing. The comments in those components say so, so that a local interaction is not mistaken for a backend capability.

API-backed features write through their gateways. Media uploads go directly to Spaces with signed addresses from the media gateway (see [Media page](./media-page)). `injectAdminCustomersQuery` takes a `live` or `deleted` view and keys its cache on it.

## Migrating a reader to the API

1. Confirm the request and response schema in `packages/contracts`.
2. Replace the JSON URL inside the service, not the component.
3. Keep or deliberately migrate the query key.
4. Map pagination and filter behaviour explicitly.
5. Handle API validation and authorization failures.
6. Add query tests and feature-level states.
7. Remove the JSON file and update the atlas.

## Implementing a write

```mermaid
sequenceDiagram
    participant Form as Form or table
    participant Mutation as Typed mutation
    participant API as API
    participant Cache as Query cache

    Form->>Mutation: Submit validated command
    Mutation->>API: Contract-validated request
    alt Success
        API-->>Mutation: Typed result
        Mutation->>Cache: Invalidate or update exact resources
        Mutation-->>Form: Success state
    else Validation or conflict
        API-->>Mutation: Structured problem
        Mutation-->>Form: Field/global error with recovery
    end
```

Do not optimistically remove or approve records unless rollback is defined. High-impact catalogue, refund, permission and configuration changes favour correctness and clear feedback.

## Runtime configuration

The admin application loads `public/config.json` at startup, through `provideAppInitializer` in `core/config/runtime-config.ts`, and fills the mutable `environment` object with `apiUrl` and other non-secret values. The committed file holds localhost defaults. Deployments mount their own. On a host that is not local, the application refuses to start when the file is missing, cannot be parsed or points at localhost.

## Session and HTTP behaviour

- `OnceKeyInterceptor` stands before the others and gives every POST and PUT the once-only key of its form, a page or a popup, so a form sent twice, or again after a lost answer, adds one record. A page that sends several saves from one press names them with `core/interceptors/once-saves.ts` ([Saves that add something once](../backend/adds-once.md#what-a-page-says)).
- The auth interceptor sends `withCredentials: true`, and sends the CSRF token as `x-csrf-token` on unsafe methods. The token comes from `GET /auth/admin/csrf` and is held in memory by `core/auth/csrf-tokens.ts`.
- The idle lock's keep-alive refresh uses the same cross-tab lock as the interceptor's 401 rotation (`core/auth/session-refresh-lock.ts`), so two tabs never rotate one token at once.
- `@saha-textile/http-transport` provides single-flight refresh, cross-tab locks, CSRF recovery, request ids and error mapping.
- The client build interceptor (`client-build.interceptor.ts`) adds `x-client-build` (the admin's build, with `-app` for the installed app) to requests that change something, the loader interceptor drives `LoaderStore` (except for requests marked `NO_PAGE_COVER`: the Inbox, the bell's stock alerts, the lines under a purchase entry's dates, the Keyed late number in the menu and the order globe), and the global error handler turns failed calls into the admin's error messages. Messages show in the admin's one toast, set up in `app.config.ts`; see [Forms, tables, and CRUD](./forms-tables-and-crud).
- The cash sheet reason interceptor (`cash-sheet-reason.interceptor.ts`) answers one refusal for every screen: `cash_sheet_shut`, cash of a day whose cash sheet is closed that does not fit what the count found. It asks for a reason and sends the same request again with it in `x-cash-sheet-reason`. Closed without a reason, the window leaves the refusal to the screen. It stands between the global error handler, which would show the refusal first, and the loader, which would cover the question.
- `RefusalBodyInterceptor` (`refusal-body.interceptor.ts`) stands last, nearest the API. A request for a file or for a page's text gets its refusal as a file or as text too; it reads that back into an ordinary refusal, so the other interceptors and the screen find its code.
- `LostAnswerInterceptor` (`lost-answer.interceptor.ts`) puts a code beside the error of a call that got no answer, by what pressing the button again does ([When no answer comes](../backend/adds-once.md#when-no-answer-comes)). The error and its status stay as they came.
- The marks a request carries for the interceptors (`QUIET_ERRORS`, for a call whose page explains its own failure, and `CSRF_REPLAY`) live in `core/interceptors/request-flags.ts`. That file imports nothing of the application, so a gateway can set a mark while its own file loads. `callInTurn`, in the same file, marks the calls made while it runs: their maker waits out a refusal for too many calls (429) and calls again, so no message speaks of that refusal ([Exports](./exports.md#what-a-screen-gives)).
- `ErrorService` turns a refusal into words in the reader's language. It looks first for the code of a call without an answer, then for a code that has one set of words on every screen (`codedRefusalKey`: a location the person can only look at, a price they may not change, a live product that could not be sold or invoiced), then for the cash, counter and supplier-bill codes, then for the gift cards' codes, then for the words of the page whose address the call went to (purchases, orders, and the pages listed in `core/accounts/page-refusals.ts`), then for a code every page says the same way (`SAID_REFUSALS` in `shared/util/said-refusals.ts`, keys `refused_<code>`, and `SAID_NAMED` for those with another key). A code in that last list never gets the gift cards' words here: their screens read those themselves. A failure that carries no reason gets the general sentence of its kind, and a code of the books gets the books' own words.

## Security rules

- A menu, directive, hidden button or guard is not authorization.
- Never ship secrets or privileged configuration in the admin bundle.
- Validate API payloads with shared zod contracts.
- Treat 401 and 403 differently: unauthenticated and unauthorized are different states.
- Do not store tokens in browser storage. Sessions use API-set cookies.
