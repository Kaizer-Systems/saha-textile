---
title: Storefront state and data ownership
wide: true
description: Practical rules for TanStack Query, SignalStore, classic NgRx, services, and local component state.
status: scaffolded
audience: [beginner, frontend]
last_verified: '2027-01-02'
source_of_truth:
    - apps/storefront/src/app/app.config.ts
    - apps/storefront/src/app/core/config/runtime-config.ts
    - apps/storefront/src/app/core/interceptors/once-key.interceptor.ts
    - apps/storefront/src/app/core/interceptors/auth.interceptor.ts
    - apps/storefront/src/app/core/interceptors/global-error-handler.interceptor.ts
    - packages/http-transport/src/errors.ts
    - apps/storefront/src/app/core/state
    - apps/storefront/src/app/data-access/queries
    - apps/storefront/src/app/data-access/services
    - apps/storefront/src/app/core/query/query-transfer.server.ts
    - apps/storefront/src/app/core/checkout/checkout.gateway.ts
    - apps/storefront/src/app/core/state/currency-switch.ts
    - apps/storefront/src/app/core/gift-cards/gift-cards.gateway.ts
    - apps/storefront/src/app/core/consent/offers.gateway.ts
    - apps/storefront/src/app/shared/ui/toast/shop-toast.ts
---

# Storefront state and data ownership

The storefront uses more than one state tool. The choice follows from who owns the value, how it changes and how long it lives.

## Decision table

| State shape                      | Default owner                  | Examples                                                                              |
| -------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------- |
| Server-owned records and lists   | TanStack Angular Query         | Products, categories, countries, orders, reviews                                      |
| Small application state          | NgRx SignalStore               | Authentication, account, settings, site configuration                                 |
| Heavily mutated browser workflow | Classic NgRx store and effects | Cart                                                                                  |
| Saved lists                      | NgRx SignalStore               | Wishlist (API, or the `st_wishlist` cookie for guests), compare (`st_compare` cookie) |
| One-component interaction        | Local signal or form state     | Expanded panel, selected tab, form field                                              |
| HTTP construction                | Typed service                  | Product, order, page and notification services                                        |

## Server-state path

```mermaid
flowchart LR
    Component["Feature component"] --> Query["injectQuery function"]
    Query --> Service["Typed service"]
    Service --> Transport["Angular HttpClient"]
    Transport --> Boundary{"Endpoint"}
    Boundary --> API["API route"]
    Boundary --> Fixture["JSON file"]
    Query --> Cache["Query cache"]
    Cache --> Component
```

Query functions own keys, enablement, cache duration, selection and invalidation. Services own URLs and response types. Components consume query state and do not rebuild cache keys.

Each server render gets its own query client, so one visitor's data cannot reach another. Public requests pass through Angular's HTTP transfer cache, so the browser reuses the server's response. `isPublicRequest` in `core/query/query-client.ts` defines which ones.

The server also writes finished public queries into the page, and the browser hydrates them. An allow-list of query roots (`isPublicQuery`) decides what is shipped, so a personal query stays out unless it is added to the list. Only queries the drawn page reads go, meaning those with an observer while the state is written: a query read only to work out another (the home rows behind the menu's product addresses, `injectMenuProductSlugsQuery`) stays out, and the browser asks for it if it needs it. Queries are fresh for 30 seconds, and a `4xx` answer is not retried. A server render stays open while any query is fetching, so crawlers receive the data.

`provideQueryTransfer()` in `core/query/query-transfer.server.ts` writes that state through `TransferState.onSerialize`, which runs while the page's state is being written. A `BEFORE_APP_SERIALIZED` callback cannot do this work: it runs after the write, so the queries would never reach the page and the browser would render empty first. To confirm the transfer on a product page, view the source and check that the `ng-state` script contains `st-query-state`.

## Data sources

| Source                       | Services                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API                          | `product` (listings, home, search, search clicks, trending), `category` (the menu), `blog`, `cart`, `wishlist`, `review`, `questions-answers`, `store-location`, `contact-message`, `account` and `account-address`, `contact-change`, `order` (`/orders/mine`, and a tax invoice's PDF read with the session), `wallet` (`/storefront/wallet`), gift cards through `core/gift-cards/gift-cards.gateway.ts` (`/storefront/gift-cards`), offer switches, stop links and the newsletter through `core/consent/offers.gateway.ts` (`/offers/*`, `/newsletter/*`), `currency`, the Brand Kit with the payment logos in `brand.queries`, legal and FAQ pages in `page`, `share-link`, banners in `banner.queries`, launch and sale events in `core/events`, stock alerts, review photo upload, sign-in through `core/auth`, and checkout and pay pages through `CheckoutGateway` (`/storefront/checkout/*`, `/storefront/pay/*`) |
| JSON in `public/assets/data` | `country` and `state` (the address popup's lists), `coupon` (`/offer`), `notification`, `payment-details` (`payment-account.json`, Bank Details), `point` and `refund` (account pages), `setting`, `site-config`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Before editing a screen, trace its exact query and service method to find which source it reads.

Three more services read a JSON file and have no page that calls them: `attribute` (the collection page uses the service only for its filter drawer's open flag), `order-status` and `store`. `OrderService` also keeps `order.json` reads (`injectOrdersQuery`, `injectOrderByNumberQuery`) that no page uses; My orders reads `/orders/mine`.

`core/catalog/from-api.ts` maps API catalogue responses to the view models that product cards and pages use.

## Classic NgRx path

The cart needs explicit events and derived state because customers can add, remove, increment, decrement, replace, persist and optimistically update items from many places.

```mermaid
flowchart LR
    UI["Component"] --> Action["Typed action"]
    Action --> Reducer["Pure reducer"]
    Action --> Effect["Effect / side-effect boundary"]
    Reducer --> State["Cart state"]
    Effect --> Action
    State --> Selector["Memoized selector"]
    Selector --> UI
    State --> Persistence["Browser persistence meta-reducer"]
```

The API holds the cart and prices every line from the live catalogue; the effects load and write it through `CartService` at `/cart/current`. The browser copy, kept in `localStorage` by the meta-reducer, is only for drawing the page before the API answers. Its prices are never sent back. The copy of a signed-in customer's bag is emptied once the API has said that their session is over (`leaveAccountBag$`, on `sessionGone` of the auth store); a guest's bag stays, and so does any bag while the API does not answer.

One effect (`serverCart$`) sends every call to `/cart/current`, reads and changes alike, one at a time and in the order they were asked. Each answer is the whole cart and replaces the cart state, so an answer from before a change never arrives after that change's own.

## Checkout and the wallet

`CheckoutGateway` (`core/checkout/checkout.gateway.ts`) is the one service behind the checkout and the pay page. The server prices every step: the quote (`POST /storefront/checkout/quote`) answers with the lines (and any piece that cannot go to the delivery country), shipping with its reasons, applied coupons and refusals, the totals, the wallet and a reason Pay is blocked, if any, and the shop only shows it. `POST /storefront/checkout/place` places the order and returns a hand-off, either a redirect or a signed form post to the gateway. The page keeps the shopper's choices (delivery and billing address, Personal or Business, wallet tick) in component signals; nothing about prices is kept in the browser.

The wallet is read from `GET /storefront/wallet` and checked again by the server at **Pay**. A changed rate opens a popup with the new amount before anything is charged.

## Currency

`core/state/currency-switch.ts` changes the shop's currency without a reload. It reads the day's rates from `GET /currency`, reads the cart again and keeps the scroll position. The selected currency (`selectedCurrency`) is strictly necessary, so it is stored whatever the cookie choice is. A saved currency that cannot be read (storage the browser blocks, or a value that is not a currency) counts as none saved: the shop starts in the settings' default currency, and the shopper's next choice writes over it.

## SignalStore path

SignalStore suits a compact state object with colocated methods, such as auth, account, loader, settings and site configuration. It fits when:

- The browser owns the state.
- Several components need reactive reads.
- Methods form a small, coherent API.
- Classic event and effect ceremony would add no clarity.

## Runtime configuration

`core/config/runtime-config.ts` loads `/config.json` at startup and fills a mutable `runtimeConfig` singleton, plus the `environment` object that services read for `apiUrl`. Only non-secret values live there. In deployments the edge Nginx serves the real file. The server side reads `SAHA_TEXTILE_PUBLIC_CONFIG`; on a server (`DEPLOY_ENV` of `development`, `staging` or `production`) it refuses to start when that config is missing or names a local address, and only a run on someone's own computer falls back to the local defaults.

On a deployed host the app refuses to start when `apiUrl` or `siteUrl` is missing, unreadable or still a local address (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`). The browser applies the check when it is online; an installed app that is offline starts from what it has. The server applies it when `DEPLOY_ENV` is `staging` or `production`. `siteUrl` is part of the check because the translations load from it.

## Session and HTTP behaviour

- `OnceKeyInterceptor` stands before the others and gives every POST the once-only key of its form, so a form sent twice, or again after a lost answer, adds one record ([Saves that add something once](../backend/adds-once.md)).
- `LostAnswerInterceptor` stands last, nearest the API. It puts a code beside the error of a call that got no answer, and the page says that code's sentence, never the browser's words ([When no answer comes](../backend/adds-once.md#when-no-answer-comes)). It is said in one place: a form with an alert of its own marks its calls with `lostAnswerOnPage()`, and the toast then leaves the missing answer to the page; every other failure keeps its toast. The error and its status stay as they came, for the code that waits for the connection or asks again.
- The auth interceptor sends `withCredentials: true`, and sends the CSRF token as `x-csrf-token` on unsafe methods. The token comes from the API's reply and is held in memory.
- Session state comes from `GET /auth/storefront/me`, resolved by an app initializer before routing. It is never stored in the browser.
- A pending signup stays on the server. The registration route reads its safe projection after a reload, and discards it when the visitor leaves within the app.
- `@saha-textile/http-transport` provides single-flight refresh, cross-tab locks, CSRF recovery, request ids and error mapping.
- A 401 on an ordinary request rotates the session once and sends the request again. When the rotation gets no answer, the page shows nobody as signed in, and nothing is concluded about the session. When the rotation itself is refused, the session has ended and the API has cleared its cookies: a request refused only as `session_expired` is sent once more as a guest (`replayAsGuest`), so a page anyone may use (the bag, the cookie choices) still answers, and a route that needs an account returns the first 401.
- Repository lint guards reject bearer tokens, browser token storage and cross-audience calls.

## Text and translations

Transloco owns interface text such as actions and status messages, with paired English and Bengali keys. Catalogue option, add-on, attribute, taxonomy and measurement labels are data: render them as the API supplies them, and do not create translation keys for them.

Repeated templates track stable entity ids. Presentation-only lists with no unique identity use their position.

## Errors: screen-owned refusals versus toasts

`GlobalErrorHandlerInterceptor` shows a toast for unexpected failures, but not for a domain refusal. A domain refusal is an API error whose issues all have `path: ['request']` and a stable `code`, such as `otp_invalid`, `signup_identifier_taken` or `last_credential`. `isDomainRefusal` from `@saha-textile/http-transport` recognises it. Every other refusal is looked up in `shared/util/shop-refusals.ts` first (`saidRefusal`): a code with words of its own is said by them, in the toast, the cart's notice, the address pop-up and the checkout alike, and a code without keeps the general message. The screen that made the request shows the code as a translated sentence beside the control. Field validation issues and transport failures keep their toast.

## Toasts

Every toast in the shop is `ShopToast` (`shared/ui/toast/shop-toast.ts`), set once in `app.config.ts`. It looks and behaves as the admin's does ([Toasts in the admin](/admin/forms-tables-and-crud#toasts)). The two apps share no code, so a change to one is made in the other too.

- Every toast has a visible × with a translated hover name. A click anywhere on the toast closes it too. The shop's toasts carry no link and no action.
- A toast closes after 5 seconds. The clock stops while the pointer is on it and goes on from where it stopped.
- Opening another page closes every toast on screen. A toast raised by the step that opens the page stays. A filter change in the address is not another page.
- The same words are not shown twice: a repeated message restarts the clock of the one on screen.
- Light mode draws a filled box per kind with its icon (`base/_reset.scss`): green `#096e5a`, amber with dark words, red `#b92323`, blue `#03679e`. Dark mode draws a white card with a coloured left edge (`shop-dark.scss`). The green is fixed and doesn't follow the shop's own colour, because a blue one would look like an information toast.
- `src/scss/toast-colours.spec.ts` measures the words and the × of every kind in both modes (4.5 : 1 at least) and compares the icons and the box with the admin's stylesheet.

## Cache ownership rules

- Query keys are internal contracts. Keep them stable and structured.
- Invalidate the narrowest affected query after a write.
- Do not copy query results into SignalStore only to make them global.
- Do not cache personalized or sensitive data indefinitely.
- Do not persist authoritative prices without server revalidation.

## When the API replaces a JSON source

1. Define or reuse the zod contract in `packages/contracts`.
2. Update the typed service method.
3. Keep the query key stable unless the resource identity changes.
4. Map contract output to a view model only when presentation needs it.
5. Add error, empty, retry and loading coverage.
6. Remove the old JSON path.
