---
title: Storefront Orientation
wide: true
description: What the storefront is, how it is organized, and what to check before changing it.
status: scaffolded
audience: [beginner, frontend]
last_verified: '2026-12-23'
source_of_truth:
    - apps/storefront/src/app
    - apps/storefront/vite.config.ts
    - apps/storefront/src/app/features/shop/checkout
    - apps/storefront/src/app/features/shop/pay
    - apps/storefront/src/app/features/account
    - apps/storefront/src/app/features/blog
    - apps/storefront/src/app/shared/pipes/fit-slides.pipe.ts
    - apps/storefront/src/app/core/consent
    - apps/storefront/src/app/core/state/currency-switch.ts
---

# Storefront orientation

The storefront is the public Saha Textile shop. It is an Angular 22 application hosted by AnalogJS and rendered on the server by Nitro. Routes are file-based, under `apps/storefront/src/app/pages`.

## Recommended reading sequence

1. [Application atlas](./application-atlas): every customer capability with its status and source files.
2. [Routing and rendering](./routing-and-rendering): how a URL becomes a rendered page.
3. [State and data ownership](./state-and-data): when to use TanStack Query, SignalStore, classic NgRx or local signals.
4. [Contributor recipes](./contributor-recipes): step-by-step checklists for common changes.

## Mental model

```mermaid
flowchart LR
    Browser["Browser or crawler"] --> Nitro["AnalogJS / Nitro node server"]
    Nitro --> Page["File-based page route"]
    Page --> Feature["Feature composition"]
    Feature --> Query["TanStack query or NgRx selector"]
    Query --> Service["Typed data-access service"]
    Service --> Source{"Data source"}
    Source --> API["Saha Textile API"]
    Source --> JSON["Static JSON files in public/assets/data"]
```

The page layer stays thin. A route identifies the customer journey and composes a feature. The feature owns presentation and interaction. Query and store layers own asynchronous or shared state. Services own transport.

## Capabilities

| Capability       | How it works                                                                                                                                                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Routing          | About 50 page files, including dynamic slug and catch-all routes                                                                                                                                                                                                                                                                                             |
| Rendering        | Dynamic server rendering through Nitro. Nothing is prerendered                                                                                                                                                                                                                                                                                               |
| Locale URLs      | Every page is served under `/en/` or `/bn/`. The router base carries the locale                                                                                                                                                                                                                                                                              |
| Catalogue        | Home, category pages, cards, product pages and redirects read `/catalog/*`                                                                                                                                                                                                                                                                                   |
| Search           | The menu-bar search and the Search page share one suggestion box; see [Search](./search.md)                                                                                                                                                                                                                                                                  |
| First paint      | The header menu renders on the server; product pages show a skeleton while loading                                                                                                                                                                                                                                                                           |
| Purchase popup   | `/catalog/recent-purchases` shows real sales from the last day, and stays hidden without any                                                                                                                                                                                                                                                                 |
| Product media    | Cards and the gallery use `ResolvedImage` with `srcset`, and banners use `<picture>`                                                                                                                                                                                                                                                                         |
| Product gallery  | The main photo slider moves on by itself, but holds while the pointer is over a photo (the hover zoom) and while the full-screen gallery, opened by a click or a tap, is showing                                                                                                                                                                             |
| Cart             | Held and priced by the API at `/cart/current`; classic NgRx mirrors it in the browser                                                                                                                                                                                                                                                                        |
| Checkout         | Signed-in shoppers only; the server prices every step and hands the order to a payment gateway; see [Checkout and payment](#checkout-and-payment)                                                                                                                                                                                                            |
| Pay page         | `/pay/<token>` pays a payment request sent by email or SMS; see [Checkout and payment](#checkout-and-payment)                                                                                                                                                                                                                                                |
| Wallet           | **Wallet** in the account lists the shopper's balance and statements; checkout and the pay page can spend it                                                                                                                                                                                                                                                 |
| Gift cards       | `/gift-cards` sells cards, `/gift-cards/add/<link>` adds one, and checkout spends the balance; see [Gift cards](/business-flows/gift-cards#on-the-shop)                                                                                                                                                                                                      |
| Saved lists      | Wishlist hearts saved to the account (a session cookie for guests), and a compare page                                                                                                                                                                                                                                                                       |
| Content          | Blog, launch and sale countdowns with the event popup, which keeps off the newsletter popup's quiet pages (one list), and Contact Us with store cards and a message form                                                                                                                                                                                     |
| Authentication   | Verified signup with a terms box and one optional offers box, email or phone sign-in, social sign-in, recovery, activation of an account staff created, and guarded account routes                                                                                                                                                                           |
| Account          | Profile, addresses, sign-in methods, orders, wallet and contact changes use the API; see [Account](#account)                                                                                                                                                                                                                                                 |
| Stock alerts     | **Notify me** on a sold-out variant, with replay after sign-in                                                                                                                                                                                                                                                                                               |
| Brand            | Logos, icons, the browser bar colour, footer profiles and app badges come from `/storefront/brand`; a badge shows only when its link is saved                                                                                                                                                                                                                |
| Sharing          | The product page's share button uses the phone's share sheet where there is one, else a popover; its apps come from `/catalog/share-settings`                                                                                                                                                                                                                |
| Short address    | `/p/<product code>` looks up the slug through `/catalog/code/:code` and answers with a 301 to the product page, for Instagram captions                                                                                                                                                                                                                       |
| Newsletter       | The box and the popup join through `POST /newsletter/subscribe`: a guest confirms from an emailed link that opens `/offers?confirm=`, a signed-in shopper is subscribed at once. The popup opens on half-page scroll, after 30 seconds or on desktop exit intent; on cart, checkout, pay, account, `/auth` and `/offers` pages it waits for an ordinary page |
| Offer stop links | `/offers?stop=` is the page the Unsubscribe link of an offer email and the stop link of an offer SMS open; see [Marketing consent](/business-flows/marketing-consent)                                                                                                                                                                                        |
| SEO              | Canonical and `hreflang` tags, `/sitemap.xml`, `/robots.txt`, redirects and `410` answers                                                                                                                                                                                                                                                                    |
| Home banners     | The hero and the promo row read `/storefront/banners`; see [Home page banners](#home-page-banners)                                                                                                                                                                                                                                                           |
| Header menu      | Fixed menu entries plus the live category tree; see [Header menu](#header-menu)                                                                                                                                                                                                                                                                              |
| Cookie consent   | A first-visit box and a Cookie settings popup; see [Cookie box](#cookie-box)                                                                                                                                                                                                                                                                                 |
| Card sliders     | Cards keep the width the screen gives them however few there are; see [Card sliders](#card-sliders)                                                                                                                                                                                                                                                          |

## Installable app

A production build is an installable app on Android, desktop Chrome and Edge, and iPhone and iPad through Add to Home Screen.

- **Manifest.** `/manifest.webmanifest` is built by `src/server/middleware/web-manifest.ts` from the Brand Kit, so a shop's name and icons change without a rebuild. It finds the API through `src/server/api-url.ts`, which reads `SAHA_TEXTILE_PUBLIC_CONFIG`, because Nitro handlers never run Angular's start-up and the shared `environment` keeps its localhost default there. Each language has its own `start_url`, and `id` stays the same, so a browser sees one app. Built-in icons in `public/assets/images/app-icon-*.png` cover a shop whose Brand Kit has no seal.
- **Service worker.** `src/service-worker/sw.ts` builds to `/sw.js` in production only. It has no `fetch` listener, so no request passes through it and nothing is cached.
- **Updates.** `core/pwa/app-update.ts` registers the worker after the page loads and checks for a new build hourly. When one is live, the next in-app link becomes a normal page load. A long-open page that asks for a file the new build removed reloads the same way.
- **Get the App.** The top bar and the footer's Customer Service list share `shared/ui/modal/install-help-modal/install-app.ts`. A browser that has offered to install gets its own prompt, and any other browser gets the how-to popup, with steps for iPhone and iPad, Safari on a Mac, or anything else. The offer's default is left alone, so Android Chrome still shows its install bar. Nothing appears until a shopper clicks, and nothing is stored. Both links carry `hide-when-installed`, a CSS rule on `display-mode: standalone`, so they never flash inside the installed app.
- **Offline rules.** An offline feature goes in `sw.ts` as its own route. A route must never cache API responses, auth, account, cart or checkout data, signed URLs or `/config.json`. The worker takes over as soon as it is installed (`skipWaiting`, then `clients.claim`), which is safe only while it serves no files: a worker that serves files could give one page files from two builds, so the first route that serves files must settle how the worker takes over.

## Home page banners

`features/home/home.ts` reads the live home banners once through `injectBannersQuery(() => 'home')` (`GET /storefront/banners`). The response holds the admin's hero layout and every live banner, each tagged with a `position` and a `slot`.

| Layout              | Rendered by                                     | Slots                                       |
| ------------------- | ----------------------------------------------- | ------------------------------------------- |
| `hero_full`         | The page's own Owl carousel, one slide per slot | `main`, `slide_2`, `slide_3`, in that order |
| `hero_main_side`    | `app-theme-home-banner`, theme `berlin`         | `main`, `side`                              |
| `hero_main_stack`   | `app-theme-home-banner`, theme `paris`          | `main`, `side_top`, `side_bottom`           |
| `hero_center_sides` | `app-theme-home-banner`, theme `tokyo`          | `main`, `left`, `right`                     |

- Banners for other layouts can be live at the same time. Only the slots of the chosen layout are read (`HERO_LAYOUT_TILES`), so switching the layout in admin needs no clean-up.
- With no live hero banner the section is left out and the page starts at its first product row. The promo row (`promo_wide`, slots `item_1` and `item_2`) follows the same rule.
- `app-image-link` renders each banner as a `<picture>` with desktop, tablet and phone sources. The first slide carries the loading priority, so the hero is in the server's HTML and nothing shifts after hydration.
- Slots and image rules are defined in `packages/contracts/src/content-block.ts` and edited on the admin **Home banners** screen; see [banner rules](../admin/forms-tables-and-crud.md#banner-rules).

## Header menu

`shared/ui/menu/menu.ts` builds the menu as one signal, so the server renders the same links the browser shows.

- **Fixed entries** come from `shared/data/menu.ts`: Home, Product, Mega Menu, Blog, Videos and Pages, with their child pages.
- **Categories.** Once `injectCategoriesQuery()` resolves, the top-level branches of the live category tree are added after Home, each placed once under its canonical parent. From 1200 px wide the tree is the full three-level flyout. Below that, the offcanvas menu shows two levels plus a **View all** link, because the theme's offcanvas cannot nest deeper.
- **Product links.** Entries whose path starts with `product/` are rewritten in turn to real product slugs from the menu's own query (`injectMenuProductSlugsQuery()`), which works them out from the home rails through the shared cache, so they never point at a missing product and a page other than Home carries only the list of slugs in its data copy. Until that query answers they keep their written paths. The Mega Menu picture opens the first of those products, or `/collections` when there is none.
- **Blog post link.** The blog details entry opens the newest live post.

A fixed entry is added in `shared/data/menu.ts` with a translation key in both locale files. An entry never names a product or post slug, which goes stale when the catalogue changes; see the [recipe](./contributor-recipes.md#recipe-add-a-header-menu-entry).

## Cookie box

`shared/ui/cookie` holds the first-visit box and the Cookie settings popup. `core/consent/consent.store.ts` keeps the choice in the `st_consent` cookie, and optional features check `ConsentStore.allows(category)` before they run.

The box is drawn with the page. The server draws it in every page with `hidden`, so the HTML is the same for every visitor and can be cached. A small script in the page head (`consent-ask.vite.ts`, added to `index.html` at build) runs before the first paint: when the visitor has no `st_consent` decision for the current `COOKIE_POLICY_VERSION`, it adds `st-consent-ask` to `<html>`, and the box's own style shows it. A first-time visitor therefore sees the page and the box together, and a returning visitor never sees the box. The script sits right after the charset line, before any stylesheet, so it never waits for one. The box is in its own `@defer (on idle; hydrate on idle)` block in `layout.html`: the server draws it, its code loads once the page is idle, a tap before then is replayed, and once it has run it removes the mark so `[hidden]` follows `ConsentStore.boxOpen` alone. Drawing the box in the browser after the scripts would make it the largest thing on a phone's first screen on the category page and set Largest Contentful Paint. `e2e/consent.spec.ts` checks the first paint with every app script blocked.

A tap made before the box's code has loaded can reach it twice on a slow phone. The head script notes which button was tapped, and the box carries that tap out once its code runs, in case Angular drops its replay; Angular's replay of the same tap can arrive after that. The box's buttons therefore act only while no decision exists, so a decision is never saved or recorded twice, and the Cookie settings popup opens once however often it is asked, and again after it closes. The box also stops its pending carry-out when it is destroyed.

The layout in `scss/components/_cookie_bar.scss` keeps every button label whole at any screen size, language and browser text size:

- Both templates set `--cookie-label-chars` to the length of the longest button label (`longestLabel()`). Buttons are at least that wide, and they stack at equal width when the box is too narrow to hold them side by side. A longer label or another language needs no stylesheet change.
- Sizes are in `rem`, so the box grows with the browser's text size. The box is at most 23.125rem wide and scrolls inside itself when it would be taller than the screen. On phones it sits above the bottom navigation bar.
- On screens under 30rem tall, such as phones on their side, the whole Cookie settings popup scrolls.

After a change to a label or a size, check the box and the popup from 320 px to 4K wide, in both orientations, in every locale and at 200% browser text size. A label may wrap onto a second line but must never be cut off.

### The cookie list and its version

`core/consent/cookie-catalogue.ts` is the one list of what the shop stores. Cookie settings draws its rows from it, and so does the Privacy Policy's cookie table (`shared/ui/cookie/cookie-list`), which the page shows where its text, edited in Admin › Pages, has a line reading `[cookie-list]`. A page without that line shows no table.

Any change to a line item, or an added one, raises `COOKIE_POLICY_VERSION` in the same release, so the box asks every visitor again. `cookie-catalogue.spec.ts` keeps a fingerprint of the list for each version (the items, their category, what a refusal does with them and their words in both languages) and fails until the version is raised and the new fingerprint recorded.

The currency a shopper picks (`selectedCurrency`) is strictly necessary: it is saved whatever the choice, and a refusal does not delete it.

## Changing the currency

The top bar's currency picker changes the currency without reloading the tab (`core/state/currency-switch.ts`). The server gives today's rates (`GET /currency`), the cart is read again, and the prices change; the scroll position stays. When that takes over 0.5 s, the Currency change loader covers the page with a see-through veil, on the same timing as a slow page change (see [Loading animations](./sharing-and-brand.md#loading-animations)); with no answer in 10 s the currency stays as it was and a message says so. A tab that comes back into view after an hour or more fetches today's rates quietly. Checkout always prices on the server with that day's rate.

## Account

`/account` is a shell with a sidebar and a content area, behind `AuthGuard`. The content area shows the Brand Kit's Account loader while a page loads. Each page names its own browser tab.

| Page            | Route                    | Data                                                                                                      |
| --------------- | ------------------------ | --------------------------------------------------------------------------------------------------------- |
| Dashboard       | `/account/dashboard`     | The signed-in profile (`AccountStore`)                                                                    |
| Sign-in methods | `/account/login-methods` | The API                                                                                                   |
| Notifications   | `/account/notifications` | JSON file                                                                                                 |
| Bank details    | `/account/bank-details`  | JSON file (`payment-account.json`)                                                                        |
| Wallet          | `/account/wallet`        | `GET /storefront/wallet`: why each refund came in, which disputes hold money, and statements for a period |
| Gift cards      | `/account/gift-cards`    | `GET /storefront/gift-cards`: the balance, each card and refund lot with its day, a statement, add a code |
| Points          | `/account/point`         | JSON file                                                                                                 |
| Orders          | `/account/order`         | `GET /orders/mine`; see [Sets, My orders and quick view](./sets-orders-and-quick-view.md)                 |
| Refunds         | `/account/refund`        | JSON file                                                                                                 |
| Addresses       | `/account/addresses`     | The API (`/storefront/account/addresses`)                                                                 |

The sign-in pages are under `/auth`: `login`, `register`, `otp`, `forgot-password`, `update-password`, `activate` (the sign-up page in its activation mode: the fields filled and disabled, the terms box, the offers box and an optional password) and `verify-email` (no screen of its own: it sends its token and lands on the home page with a message).

## Checkout and payment

`/checkout` is one page with these parts, each priced by the server through `CheckoutGateway`:

- **Buying as**: Personal, or Business with a GSTIN (India) or a foreign tax ID. The order and its invoice carry it.
- **Delivery and billing address**: a saved address or a new one that follows the country's rules, with **Save to my addresses**. An optional **Address in India** step appears only when both addresses are abroad and the server asks for it.
- **Shipping**: the charge, with the reason line under it. A piece that cannot go to the delivery country shows why and a **Remove** button, and **Pay** stays off until it is gone.
- **Coupon**: says why a code did or did not apply.
- **Your gift cards and wallet**, one step. **Use my gift card balance** shows each card it draws and its day, with a box to add a code; it is off, with the reason, while a gift card is in the bag. **Use my wallet** starts ticked when the shopper has a balance; a balance that an open PayPal dispute holds is greyed with the order named.
- **Summary**: the lines, the shipping line, coupons and the total. A rupee total is a whole rupee; when paise were added or taken off, a **Round off** row shows them above the total.
- **Payment**: the gateway follows the currency, an INR online gateway for rupees and PayPal for other currencies. Without the gateway keys the page says online payment is not open and offers rupees only.

**Pay** places the order (`POST /storefront/checkout/place`) and sends the browser to the gateway, by redirect or by a signed form post. A gift card balance or wallet that covers the whole order places it with no gateway and lands on the paid view. A bag of gift cards alone has no delivery charge and pays at the gateway. When the rate has moved since the shopper last saw it, a popup shows the new amount first. A payment that the gateway refuses can open a popup to choose another currency.

The gateway returns the shopper to `/checkout/payment-return`; see [Routing and rendering](./routing-and-rendering.md#checkout-routes). The pay page, `/pay/<token>`, is described under [Pay links](./routing-and-rendering.md#pay-links).

## Blog

`/blogs` lists posts in the Blog list layout with a sidebar, and `/blog/<slug>` shows a post. Both read `GET /catalog/blog`.

## Card sliders

Every slider of cards (Home's product rows, videos and posts, You may also like, the products a shopper has viewed, the Page Builder's rows, category rows, a product page's posts and videos, About us) passes its settings through `fitSlides` (`shared/pipes/fit-slides.pipe.ts`): `[options]="slider | fitSlides: cards.length"`. Cards per view stay what the screen width sets, however few cards there are, so two bestsellers are as wide as twenty new arrivals. Owl would otherwise lower cards per view to the number of cards and stretch each one; `skip_validateItems` stops that. At every breakpoint where all the cards already fit, looping (which would repeat the cards to fill the row), arrows, dots, autoplay and dragging are switched off, and the cards sit at the row's start. Rows with more cards than fit keep their settings exactly. Every slider of cards uses the pipe; single-picture sliders (the hero, the product photo) do not need it.

## Directory ownership

| Directory                | Owns                                                | Should not own                   |
| ------------------------ | --------------------------------------------------- | -------------------------------- |
| `pages/`                 | URL entry points, route metadata, composition       | Business logic or transport code |
| `features/`              | Customer journeys and feature presentation          | Raw HTTP construction            |
| `data-access/queries/`   | Server-state keys, caching and invalidation         | Reusable visual components       |
| `data-access/services/`  | HTTP calls and response typing                      | Cross-page UI state              |
| `core/catalog/`          | Mapping API catalogue responses to view models      | Page presentation                |
| `core/state/`            | Application-wide client state and effects           | Copies of remote data            |
| `layout/`                | Header, footer and page shells                      | Catalogue or checkout rules      |
| `shared/ui/`             | Reusable presentational components                  | Feature-specific orchestration   |
| `shared/util/`           | Pure helpers                                        | Angular component state          |
| `src/server/middleware/` | Locale redirects, old addresses, sitemap and robots | Page rendering                   |

## Before making a storefront change

- Identify the URL or feature that owns the behaviour.
- Check whether the data is server-owned, browser-owned or component-local.
- Check whether the service reads the API or a JSON file.
- Keep server rendering safe: browser globals need a platform guard.
- Validate external data at the boundary.
- Add tests and update the portal in the same change.

## Limitations

- Notifications, bank details, points and refunds in the account read JSON files, not the API.
- The shop does not work offline. The service worker has no `fetch` listener, so the catalogue, the cart and pictures are not cached; an offline catalogue, an offline cart and image caching are planned.

:::warning A finished-looking screen may not be connected
A polished screen can be JSON-backed or have no write path. Check the [state and data page](./state-and-data#data-sources) before you depend on it.
:::
