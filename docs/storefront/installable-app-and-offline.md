---
title: Installable app and offline
wide: true
description: How the shop installs as an app, the web manifest built from the Brand Kit, what the service worker does and does not do, how open pages move to a new build, Get the App, and what the shop does without a connection.
status: scaffolded
audience: [beginner, frontend, operator]
last_verified: '2027-01-02'
search_keywords: pwa installable app install add to home screen manifest webmanifest service worker sw.js cache offline update new build get the app beforeinstallprompt standalone display-mode icons brand kit theme colour start_url offline cart
source_of_truth:
    - apps/storefront/src/service-worker/sw.ts
    - apps/storefront/service-worker.vite.ts
    - apps/storefront/vite.config.ts
    - apps/storefront/index.html
    - apps/storefront/src/styles.css
    - apps/storefront/src/app/core/pwa/app-update.ts
    - apps/storefront/src/app/core/pwa/web-manifest.ts
    - apps/storefront/src/server/middleware/web-manifest.ts
    - apps/storefront/src/app/core/i18n/locale-routing.ts
    - apps/storefront/src/app/core/brand/brand-head.ts
    - apps/storefront/src/app/shared/ui/modal/install-help-modal
    - apps/storefront/src/app/core/state/online-status.ts
    - apps/storefront/src/app/core/state/cart/cart.persistence.ts
    - apps/storefront/src/app/features/shop/cart/cart.ts
    - apps/storefront/src/app/core/interceptors/client-build.interceptor.ts
---

# Installable app and offline

A production build of the shop installs as an app: on Android and in desktop Chrome and Edge through the browser's own install prompt, on iPhone and iPad through **Add to Home Screen**, and in Safari on a Mac through **Add to Dock**. The installed app is the same site in its own window, with the shop's name and icon. This page describes the parts that make that work, and states plainly what the shop does without a connection.

## What installing needs

| Part               | Where                                               | Role                                                                            |
| ------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------- |
| The web manifest   | `/manifest.webmanifest`, built on the shop's server | The app's name, icons, colours and start address                                |
| The service worker | `/sw.js`, built from `src/service-worker/sw.ts`     | Makes the shop installable and tells open pages when a newer build is live      |
| Head tags          | `index.html`, `core/brand/brand-head.ts`            | The manifest link, the browser bar colour, the iPhone home screen icon and name |
| Get the App        | `shared/ui/modal/install-help-modal`                | The link that starts the install, or explains how                               |
| Update handling    | `core/pwa/app-update.ts`                            | Registers the worker and keeps a long-open page off an old build                |

## The web manifest

`server/middleware/web-manifest.ts` answers `/manifest.webmanifest` from the Brand Kit (`GET /storefront/brand`), so a shop's name and icons change without a rebuild. `webManifest()` in `core/pwa/web-manifest.ts` builds it:

| Field                | Value                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `id`                 | `/`, the same in every language, so a browser sees one app                                              |
| `name`, `short_name` | The Brand Kit's shop name, else "Saha Textile"                                                          |
| `lang`, `start_url`  | The page language and `/<language>/`                                                                    |
| `scope`              | `/`                                                                                                     |
| `display`            | `standalone`                                                                                            |
| `theme_color`        | The Brand Kit's browser bar colour, else `#417394`                                                      |
| `background_color`   | `#ffffff`                                                                                               |
| `categories`         | `shopping`                                                                                              |
| `icons`              | 192 px and 512 px PNGs from the Brand Kit, else `public/assets/images/app-icon-192.png` and `…-512.png` |

- **One manifest per language.** The page's manifest link is `/manifest.webmanifest?lang=<language>`, set when the app starts (`provideLocaleRouting`). An app installed from a Bengali page opens at `/bn/`. `start_url` names the language outright because `/` would depend on the `st_locale` cookie, which a shopper may have refused.
- **Caching.** With the Brand Kit read, the answer is cached for five minutes. When the API does not answer within three seconds, the manifest carries the built-in name and icons and is sent `no-store`, so the real brand returns as soon as the API does.
- **Icons.** The icons are the square versions the image pipeline makes of the Brand Kit's browser icon; see [Brand Kit](../admin/brand-kit.md). A shop whose Brand Kit has none uses the built-in icons.

`applyBrandHead()` sets the matching head tags from the same Brand Kit answer: the tab icon, the `apple-touch-icon` (180 px), `theme-color` and `apple-mobile-web-app-title`.

## The service worker

`service-worker.vite.ts` builds `src/service-worker/sw.ts` to `/sw.js` with `vite-plugin-pwa` (`injectManifest`), in the client build of a production build only. A development server has no worker, and `SERVICE_WORKER_ENABLED` is off there.

The worker does three things:

| Event      | What it does                                                                       |
| ---------- | ---------------------------------------------------------------------------------- |
| `install`  | `skipWaiting()`: the newer worker takes over at once                               |
| `activate` | `clients.claim()`: open pages come under it at once                                |
| `message`  | Answers `{ build }`, the marker of the build it belongs to, for checks and support |

It has **no `fetch` listener**. The browser therefore never routes a request through it: pages, the API, sign-in, the cart, checkout, `/config.json` and signed file addresses all go straight to the network. The worker keeps no cache and stores nothing.

**The build marker.** The build hashes the list of script and style files it produced into one 16-character marker and writes that alone into the worker. Nothing is listed for precaching, yet `sw.js` changes by at least one byte whenever the build changes, which is the only thing that tells a browser a newer worker exists.

Taking over at once is safe only because the worker serves no files: a page can never end up with files from two builds. A worker that serves files must first settle how it takes over.

## Moving open pages to a new build

An installed app can stay open for days. `AppUpdate` (`core/pwa/app-update.ts`) keeps it on the live build without showing a notice.

1. After the page has loaded, in the browser only, it registers `/sw.js` with scope `/` and `updateViaCache: 'none'`. A browser without service workers, or a failed registration, changes nothing: the shop works without the worker.
2. It asks the browser to check for a newer worker every hour, and when the tab comes back into view after an hour or more. The timers run outside Angular's zone, so they never delay hydration.
3. When a newer worker takes control of a page that already had one, the page is marked out of date. The first worker a browser ever gets is an install, not an update.
4. The next link the shopper follows inside the shop becomes an ordinary page load instead of an in-app page change, which brings the new build. Nothing typed into the current page is lost, because nothing reloads until the shopper moves on.
5. A long-open page can ask for a page file the new build removed. When that load fails on a page older than 30 seconds, the shop loads the address the shopper asked for in full.

## Get the App

**Get the App** is a link in the top bar (shown from 1400 px wide) and in the footer's Customer Service list. `InstallApp` (`install-app.ts`) listens for the browser's install offer from start-up and acts only on a click.

| Browser                                        | A click on Get the App                                                                                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| One that has offered to install (Chrome, Edge) | Opens the browser's own install prompt. An offer works once per page.                                                                      |
| iPhone or iPad                                 | **Install the app**: tap **Share** in Safari, tap **Add to Home Screen**, tap **Add**                                                      |
| Safari on a Mac                                | **Install the app**: choose **File**, choose **Add to Dock**, click **Add**                                                                |
| Any other                                      | **Install the app**: open the browser's menu, choose **Install app** or **Add to Home Screen**, or open the shop in Chrome, Edge or Safari |

- The browser's offer is never suppressed, so Chrome on Android still shows its own install bar.
- No banner or popup about installing opens by itself, and nothing about the choice is stored.
- Both links carry the class `hide-when-installed`, hidden by a rule on `display-mode: standalone` in `src/styles.css`, so they never appear, even for a moment, inside the installed app.
- iPadOS reports itself as a Mac; `installGuide()` tells the two apart by touch.

## Without a connection

The worker caches nothing, so the shop needs the network for every page.

| Situation                                        | What the shopper sees                                                                                                                                                                   |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opening the app or a page with no connection     | The browser's own offline page                                                                                                                                                          |
| The connection drops on the cart page            | The saved bag, read-only, under "You are offline. This is your saved cart. You can change it when you are back online." The bag is read again from the API when the connection returns. |
| Pressing play on a shop video with no connection | "You're offline. Connect to the internet to play this video."                                                                                                                           |

The saved bag is the browser's copy of the cart (`ngrx_cart` in `localStorage`, written by `cartPersistenceMetaReducer`). It also keeps whether the bag is a signed-in customer's. Such a copy is emptied once the API has said that the session is over, so the next person at the browser does not find it; a guest's bag stays. The copy exists to draw the bag before the API answers; its prices are never sent back, and the API prices the cart again on every read. `OnlineStatus` (`core/state/online-status.ts`) reports the browser's connection to any component that needs it.

## Which build a shopper runs

Calls that change something (cart, sign-in, orders) carry the header `x-client-build` with the build's short id, and `-app` after it when the page runs as the installed app (`ClientBuildInterceptor`). Reads never carry it, so no read gains a cross-origin pre-check. The header holds nothing personal. The Release Console's client versions screen counts builds from it.

## Rules for anything added to the worker

- Add an offline feature in `sw.ts` as its own route.
- Never cache API responses, sign-in, account, cart or checkout data, signed file addresses, `/config.json`, or the Page Builder's preview pages (`/<language>/__preview/…`): a draft must never be served from a cache.
- Before the first route that serves files, decide how a newer worker takes over, and change `skipWaiting` and `clients.claim` to match.
- The worker is listed as strictly necessary in the [cookie list](./cookie-consent.md#the-cookie-list) (`sw.js`), because it holds no personal data. A route that stores anything about a shopper changes that and raises the cookie policy version.

## Planned

The following is design intent and is not available.

- **An offline catalogue.** Public catalogue pages a shopper has already opened stay readable without a connection.
- **An offline cart.** A change to the bag made without a connection waits on the device and is sent when the connection returns; the API then prices the bag again.
- **A clear-data action.** The shop's privacy controls gain an action that clears what the device keeps for offline use.
- Nothing that belongs to one person or changes often is ever kept: API answers about accounts, sessions, the cart, checkout or orders, signed file addresses and `/config.json`.

Which pages open offline, how much space photos may use, how a queued cart change whose price or stock moved is settled, and how a file-serving worker takes over are open design choices.

## Limitations

- The shop does not work offline. The service worker has no `fetch` listener, so pages, pictures and the catalogue are not cached, and there is no shop-drawn offline page.
- A change to the bag needs a connection.
- The service worker runs in production builds only.
- The install prompt exists only in browsers that offer one; every other browser gets the how-to steps.
