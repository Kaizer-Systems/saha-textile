---
title: Storefront routing and rendering
wide: true
description: How AnalogJS file routes, route metadata, dynamic SSR, and browser-only code fit together.
status: implemented
audience: [beginner, frontend]
last_verified: '2027-01-02'
source_of_truth:
    - apps/storefront/src/app/app.config.ts
    - apps/storefront/src/app/app.config.server.ts
    - apps/storefront/src/app/pages
    - apps/storefront/src/app/core/i18n
    - apps/storefront/src/server/middleware/locale.ts
    - apps/storefront/src/server/api-url.ts
    - apps/storefront/src/server/middleware/preview.ts
    - apps/storefront/src/server/middleware/search-visibility.ts
    - apps/storefront/src/app/core/interceptors/own-files.interceptor.ts
    - apps/storefront/src/app/core/guards/auth.guard.ts
    - apps/storefront/src/app/core/navigation
    - apps/storefront/src/app/core/i18n/legacy-address.ts
    - apps/storefront/src/app/pages/checkout
    - apps/storefront/src/app/pages/pay
    - apps/storefront/src/app/pages/s
    - apps/storefront/src/app/pages/__preview
    - apps/storefront/vite.config.ts
    - apps/storefront/script-priority.vite.ts
---

# Storefront routing and rendering

A storefront URL becomes a rendered page through file-based routes, a locale prefix and server rendering. The storefront has no central Angular `Routes` array. AnalogJS discovers page entry points from filenames below `src/app/pages`, and `provideFileRouter()` installs those generated routes.

## From filename to URL

| File shape                          | URL shape                     | Example                |
| ----------------------------------- | ----------------------------- | ---------------------- |
| `index.page.ts`                     | `/<locale>/`                  | Home                   |
| `cart.page.ts`                      | `/<locale>/cart`              | Cart                   |
| `auth/register.page.ts`             | `/<locale>/auth/register`     | Resumable registration |
| `account/addresses.page.ts`         | `/<locale>/account/addresses` | Saved addresses        |
| `account/order/index.page.ts`       | `/<locale>/account/order`     | The shopper's orders   |
| `blog/[slug].page.ts`               | `/<locale>/blog/:slug`        | Blog detail            |
| `checkout/index.page.ts`            | `/<locale>/checkout`          | Checkout               |
| `pay/[token].page.ts`               | `/<locale>/pay/:token`        | Pay a payment request  |
| `s/[code].page.ts`                  | `/<locale>/s/:code`           | Media share link       |
| `product/[slug].page.ts`            | `/<locale>/product/:slug`     | Product detail         |
| `collections/[...category].page.ts` | `/<locale>/collections/**`    | Nested category route  |
| `[...not-found].page.ts`            | Catch-all                     | Unknown URL, HTTP 404  |

Brackets create dynamic parameters. Three dots create a catch-all parameter. The `.page.ts` suffix marks a routable page. File paths never contain the locale; it is the router's base (see [Locale URLs](#locale-urls)).

## Keep page entries thin

A page entry does four small jobs:

1. Imports the feature component.
2. Declares route metadata or guards when needed.
3. Supplies route-derived inputs when appropriate.
4. Exports the feature as the default route component.

```ts title="Conceptual route entry"
import { ScrollPositionGuard } from '@core/guards/scroll.guard';
import { Collections } from '@features/shop/collection/collection';

export const routeMeta = { canActivate: [ScrollPositionGuard] };
export default Collections;
```

Querying, filtering, mutation and presentation orchestration belong in the feature and data layers.

A folder's `index.page.ts` is its own route. A page named like its folder (`checkout.page.ts` beside `checkout/`) would become that folder's layout, so `/checkout/payment-return` would draw the checkout and never run the return page. The checkout therefore uses `checkout/index.page.ts`.

### Guards

| Guard                 | Where                                                             | What it does                                                                                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AuthGuard`           | `account`, `checkout`, `checkout/payment-return`                  | Sends a signed-out shopper to `/auth/login` and remembers the route so sign-in returns there. The shop's server is never sent the session cookie, so it draws a loader at that address and the browser shows the right page |
| `guestOnlyGuard`      | `auth/login`, `auth/register`, `auth/otp`, `auth/forgot-password` | Sends a signed-in shopper to `/account/dashboard`                                                                                                                                                                           |
| `ScrollPositionGuard` | Product, blog and category pages                                  | Makes sure `ScrollMemory` is running                                                                                                                                                                                        |

The guards decide what to draw. The API authorizes every request against the session, so skipping a guard in the browser gives an empty page and `401` answers, not data.

The registration route carries both guards. `guestOnlyGuard` keeps a signed-in customer on `/account/dashboard`. Its `canDeactivate` guard distinguishes in-app abandonment from a browser reload. Leaving discards server-held pending signup state without blocking navigation; reload does not run the guard and the page resumes through `GET /auth/storefront/signup`. Login, one-time-code, and forgot-password use the same guest-only activation guard.

Three pages are opened from a link in a message and carry no guard:

- `auth/activate?token=…` is the registration feature in its activation mode (`routeMeta.data.activation`): the form filled from the link and disabled, the terms and offers boxes and an optional password.
- `auth/verify-email?token=…` has no screen of its own: it sends the token after it opens and lands on the home page with a message.
- `offers?stop=…` and `offers?confirm=…` are the stop link of an offer email or SMS and a guest's newsletter confirmation. The coupons page is `offer`.

## Scroll position after navigation

`ScrollMemory` (`core/navigation/scroll-memory.ts`), started by `App`, decides where the page sits after a navigation:

| Navigation                  | Result                                        |
| --------------------------- | --------------------------------------------- |
| A link or `router.navigate` | The new page opens at its top                 |
| Back or Forward             | The page returns to where the shopper left it |
| A URL with a `#fragment`    | The element with that id scrolls into view    |
| The first page of a visit   | Left where the browser put it                 |

A restored position waits up to two seconds for content that loads after the route (product grids) before scrolling. Scrolls are instant, never smooth.

Back lands on the same content, not only the same pixel. Before leaving a page, `ScrollMemory` also notes the section that fills most of the screen, counted from the last section, and how far it was from the top. On Back it restores the position, then moves the page so that section is where it was. Counting from the end keeps it right when a row appears higher up while the shopper was away (Home's `Recently viewed` row appears after a product was opened). For 1.5 s after a Back, rows the browser fills in later are followed the same way; the shopper's own scroll, tap or key ends that at once. Far sections are drawn only near the screen (`scss/components/_render-near-screen.scss`), so `html.st-render-all` draws them all while a position is restored and is removed two frames later, once their real heights are remembered. `e2e/home-restore.spec.ts` checks that a product opens at its top and that Back puts the opened card back in the same place.

The router's own `withInMemoryScrolling` is set to `disabled`. Angular only scrolls once the application is stable after hydration, and the storefront keeps timers running inside Angular's zone (query cache clean-up, countdowns, refresh intervals), so that moment may never come. `ScrollPositionGuard` remains on the pages that list it and only makes sure `ScrollMemory` is running.

## Page changes

A tap on a link inside the shop swaps the page without a reload. When the next page has not arrived within 0.5 s, the Brand Kit's Page change loader covers the page on a see-through veil (`core/navigation/page-change-cover.ts`) and leaves as soon as the page is there. The page the server drew is never covered, and the cover never runs on the server. There is no progress bar at the top of the page. The loader's files, timing and reduced-motion seal are described in [Sharing and brand](./sharing-and-brand.md#loading-animations).

### Quiet pages

`core/navigation/quiet-pages.ts` holds the one list of pages no popup opens on (`QUIET_PATHS`: `/cart`, `/checkout`, `/pay`, `/account`, `/auth`, `/offers`, and everything under them, in either language). The newsletter popup and the event popup both ask `injectPopupMustWait()` when their moment comes: before the router's first navigation ends, or on a quiet page, the popup waits and opens on the next ordinary page. The page is read from the address shown (`Location.path()`), since `Router.url` reads `/` until the first navigation ends.

### Pay links

`/pay/<token>` is the shop's pay page for a payment request, the link in a payment email or SMS. It opens in the visitor's language: an address without a language answers `302` to the remembered or default language, and it is never treated as an old WordPress address (`PAY_LINK` in `core/i18n/legacy-address.ts`). The page asks `GET /storefront/pay/:token` and draws one of three states: **payable** (the order, its total and **Pay**), **paid** and **expired**. Without an answer it says that the link doesn't exist. **Pay** forwards to the gateway's current request only when pressed. A payable page also offers the shopper's wallet through `GET` and `POST /storefront/pay/:token/wallet`, and a £ or $ link keeps the rate it was sent at.

### Checkout routes

`/checkout` needs a signed-in shopper (guest checkout is off). The gateways send the shopper back to `/checkout/payment-return?attempt=…`, where the server asks the gateway itself before anything is marked paid. Paid, pending and refunded results are shown there; any other result returns to the checkout.

### Preview address

`/<locale>/__preview/<page type>` is the Page Builder's preview. `server/middleware/preview.ts` swaps the builder's one-time code (`?code=`) with the API for a session, keeps it in an `st_preview` cookie for an hour (httpOnly, limited to that language's preview path), and redirects to the same address without the code. Without a live session the answer is a `404` that runs no script and that no page may frame. Every preview answer sends `noindex, nofollow`, no cache and no referrer, and only the admin may frame a preview.

The middleware sends that `404` itself. A server middleware never throws one: the built server turns an error into an answer, but the development server does not catch it and stops. It also reads the path and the code from `originalUrl` where there is one: on the development server Vite has already turned `event.path` into `/index.html`, without the query.

## Locale URLs

Every page is served under its language, `/en/…` or `/bn/…`, including private routes.

**The locale is the router's base, not a route segment.** `provideLocaleRouting()` (`core/i18n/locale-routing.ts`) sets Angular's `APP_BASE_HREF` to `/<locale>`, read once from the requested URL (`ACTIVE_LOCALE`). Page files, `routerLink`s, menu data and `navigateByUrl` calls therefore stay locale-free (`/cart`, `/product/<slug>`), and `Location` adds and strips the prefix. The document's `<base href="/">` is unchanged, so relative asset URLs still resolve from the site root. A link never contains `/en/`: the base adds it.

**Server rendering is in the page's language.** The same initializer loads that locale's dictionary before the first render and sets `<html lang>`. A dictionary that fails to load does not fail the render; the page falls back to Transloco's missing-key handling.

**Redirects run before rendering** (`src/server/middleware/locale.ts`). The middleware asks `storefrontAddress()` (`core/i18n/legacy-address.ts`), which applies the rules in this order: a switched-off language, the two short links, the old-address rules (`resolveLegacyAddress` in core), then the locale rules (`localeRedirectFor()` in `core/i18n/locale.ts`, shared with the app).

| Request                                                                | Answer                                                                                           |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `/`                                                                    | `302` to the `st_locale` choice, else `/en/`; `Cache-Control: private, no-store`, `Vary: Cookie` |
| `/en`, `/bn`                                                           | `301` to `/en/`, `/bn/` (one home address)                                                       |
| A page under a switched-off language                                   | `301` to the same page under `/en`, kept by caches for an hour                                   |
| `/s/<code>` (a share link), `/pay/<token>` (a payment link)            | `302` to the same address under the `st_locale` choice, else `/en`                               |
| An address with a row in `seoRedirects`                                | The row's answer: `301` or `302` to its target, or `410`                                         |
| An unprefixed live page, e.g. `/cart`                                  | `301` to `/en/cart`, with the query kept                                                         |
| An unprefixed address of a product that is not on the shop             | `404`, as under a language: the not-found page in English, `no-store`, `X-Robots-Tag: noindex`   |
| Any other unprefixed address that is not a live page, e.g. `/de/cart`  | `410`: the gone page is drawn in English with `X-Robots-Tag: noindex`                            |
| Assets, `/api/*`, `/_analog/*`, dev internals, files with an extension | Untouched                                                                                        |

A live page is one of the shop's own fixed addresses (`LIVE_EXACT` and the prefixes beside it in `legacy-address.ts`) or a product or collection path the API lists as live. An address under a language the shop does not have, such as `/de/…`, is read as unprefixed, so it is gone unless a redirect row names it. A product's address is never called gone without a row: the product may be off the shop only for now, and the API does not tell the shop which products are hidden. A fixed page missing from that list is gone at its unprefixed address even though it opens under `/en/` and `/bn/`: add a page to the list when it is added to the shop ([Old-address redirects](./seo-and-structured-data.md#old-address-redirects)).

There is no redirect on browser language or IP.

**Both lists come from the API, and a request waits for the first copy.** The middleware keeps two lists in memory:

- the shop's languages (`GET /storefront/languages`, refreshed once a minute, `refreshSupportedLocales`);
- the old-address catalogue (`/catalog/products/legacy-redirects` and `/catalog/live-paths`, every 15 seconds, `refreshLegacyCatalog`).

Until each list has loaded once, every request starts a load, or joins the one in flight, and waits for it for up to a second (`FIRST_LOAD_WAIT_MS`). The two loads run at the same time, so a request waits a second at most in all. The load itself carries on (the catalogue for up to 3 seconds, the languages for up to 10), and the requests after it get the list. Answering from empty lists would send every old address a `410` and render Bengali pages as not found whenever the shop starts before the API. An API that has just come up answers in milliseconds, so a request right after a start gets the real answer; an API that answers late costs each request a second at most until a load succeeds. Once a list has loaded, a refresh never makes a request wait, and a failed refresh keeps the last copy; the catalogue then backs off from 1 second up to a minute. A `410` sent while the catalogue has never loaded (the API down) carries `no-store`.

**The switcher is a set of real links** (`layout/header/widgets/language`): each option links to the same page under the other prefix, so choosing a language is a full navigation the server renders. Clicking records the choice in the `st_locale` cookie, the only input `/` reads.

**Head tags** (`LocaleSeo`, `core/i18n/locale-seo.ts`): every public page gets a canonical in its own language plus reciprocal `hreflang` for each locale, and an `x-default` naming the English version of the same page. Every page carries `og:locale`, and a public page also lists its other languages as `og:locale:alternate`. Each navigation clears the previous page's title, description, share picture and robots tag before the new page sets its own, and a page with a trail adds schema.org `BreadcrumbList` data. Private paths (`/account`, `/auth`, `/cart`, `/checkout`, `/pay`, `/wishlist`, `/compare`, `/search`, `/maintenance`, `/s`, `/offers`) get `noindex,follow` and no alternates. A page that knows its canonical better calls `setCanonicalPath()`: the collection page does, so an extra-placement category points everything at its home path. Not-found pages (the catch-all and `/404`, where an unknown product slug also lands) export `routeMeta = notFoundRouteMeta`: they get the same `noindex` treatment, and the server answers them with HTTP `404` instead of a `200` page claiming itself as canonical. A retired address renders the gone page with HTTP `410`, and an unprefixed address of a product that is not on the shop renders the not-found page with HTTP `404`; both are decided from the old-address catalogue described above, which the middleware reads from the API at `serverApiUrl()`. [SEO and structured data](./seo-and-structured-data.md) lists the tags, titles, robots rules and structured data page by page.

Analog loads `src/server/middleware/*.ts` **without compiling TypeScript** in development, so a type annotation or `import type` there crashes the server. Middleware files hold valid JavaScript only.

`src/server/middleware/seo-files.ts` serves `/sitemap.xml`, its parts `/sitemap-part-<n>.xml` and `/robots.txt`. The sitemap reads `GET /catalog/sitemap` ([The sitemap and robots.txt](./seo-and-structured-data.md#the-sitemap-and-robotstxt)). On staging and a development server, `search-visibility.ts` adds `X-Robots-Tag: noindex, nofollow` to every answer, and `robots.txt` asks crawlers to stay out.

## Rendering mode

```mermaid
sequenceDiagram
    participant U as Browser or crawler
    participant N as Nitro node server
    participant R as Analog route
    participant A as Angular application
    participant D as Data layer

    U->>N: GET /en/product/example
    N->>R: Match file-based route
    R->>A: Render page component
    A->>D: Resolve current query dependencies
    D-->>A: API or JSON result
    A-->>N: Server-rendered HTML
    N-->>U: HTML and client bundles
    U->>A: Hydrate and continue interactions
```

The configuration is:

- Server rendering is enabled.
- Static-site generation is disabled.
- No routes are prerendered.
- Nitro targets a Node server.

### Script priority

The page is complete before any script runs, so the application scripts are not needed for the first paint. Vite links the entry as `<script type="module">` and each script file it imports as `<link rel="modulepreload">`, which a browser fetches at high priority, so on a phone's line about 430 KB of scripts would share the bandwidth with the page's first picture and styles. A build step, `script-priority.vite.ts`, marks those tags `fetchpriority="low"` (the Fetch Priority API; Chrome gives an `async` script the same priority). The browser then gives the first picture, the stylesheets and the preloaded fonts the line first and fetches the scripts straight after; Angular's event replay keeps a tap made before hydration. Inline scripts and module scripts without `src` are left alone, and a tag that already names a priority keeps it.

A tick made before hydration is replayed, and its handler must not read the box. When a shopper ticks a box before the page hydrates, the browser ticks it at once, but hydration draws every box again from the page's state, unticked, and only then does Angular replay the tick to its handler. A handler that reads the box's `checked` then sees the opposite of what the shopper did. The listing's filters (options such as Fabric, Price, Category and Rating) therefore turn the ticked value on or off against the address, never against the box. Every box whose handler acts on a change follows the same rule.

## Browser-only safety

Code executed during SSR cannot assume `window`, `document`, browser storage, media APIs, or DOM-dependent libraries exist.

Use an explicit guard at the narrowest possible boundary:

```ts
if (isPlatformBrowser(this.platformId)) {
	// Browser-only library or DOM behavior.
}
```

Prefer rendering a stable server-safe structure and enhancing it in the browser. Avoid returning entirely different markup unless the feature genuinely cannot render on the server.

Angular itself skips browser-only work on the server, such as the viewport and hover triggers of `@defer`, by testing the global `ngServerMode`. Analog's build optimizer sets that value once from the top-level config, so `vite.config.ts` adds `angularServerMode()`, which sets `ngServerMode` to `true` for every server-side build environment. Without it the server bundle takes the browser paths, and a block such as `@defer (on viewport; hydrate on viewport)` reaches for `IntersectionObserver` during the render.

## Data during server rendering

Public API requests run during the server render and pass through Angular's HTTP transfer cache, so the browser does not repeat them. `ServerApiTimeoutInterceptor` limits each API call to 2.5 seconds. Past that limit the query stays empty, and the browser fetches the data after hydration. Requests with credentials do not run through the transfer cache.

The shop's own files (its settings files and dictionaries under `/assets/`) are read from the server's disk by `OwnFilesInterceptor`, never fetched from the site's public address; the browser still loads them from the site. Each copy also limits how many pages it draws at once. Both are described in [Page server under load](./page-server-under-load.md).

A change to a page's data is checked on both a direct request and a client-side navigation after hydration.

### Server handlers

Handlers in `src/server/` run in Nitro, outside Angular. The app initializer that loads `/config.json` never runs there, so the shared `environment` keeps its `localhost` default. A handler that calls the API takes the address from `serverApiUrl()` in `src/server/api-url.ts`. It reads `apiUrl` from `SAHA_TEXTILE_PUBLIC_CONFIG` and falls back to `environment.apiUrl` only when the variable is unset or unreadable. Every handler that calls the API uses it: the sitemap and FAQ in `middleware/seo-files.ts` and the web manifest in `middleware/web-manifest.ts`.

## Adding a route safely

1. Choose the correct URL and filename.
2. Reuse or create a feature component outside `pages/`.
3. Add guards through `routeMeta` only when the route needs them.
4. Read dynamic parameters through the established Angular/Analog route API.
5. Test direct navigation, client navigation, refresh, unknown parameters and the phone layout.
6. Update this portal when the route brings its own data source or owner.
