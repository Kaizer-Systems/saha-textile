---
title: Page server under load
wide: true
description: How the storefront's page server reads its own files from disk, limits the pages it draws at once, reports whether it is ready, stops without dropping pages, keeps each page small and stays steady after a crowd.
status: implemented
audience: [frontend, operations]
last_verified: '2026-12-31'
source_of_truth:
    - apps/storefront/src/server/own-files.ts
    - apps/storefront/src/app/core/interceptors/own-files.interceptor.ts
    - apps/storefront/src/app/app.config.server.ts
    - apps/storefront/src/server/page-queue.ts
    - apps/storefront/src/server/middleware/page-queue.ts
    - apps/storefront/src/server/middleware/health.ts
    - apps/storefront/src/server/plugins/page-queue.ts
    - apps/storefront/src/server/readiness.ts
    - apps/storefront/src/server/plugins/readiness.ts
    - apps/storefront/src/app/core/query/query-transfer.server.ts
    - apps/storefront/src/app/data-access/queries/product.queries.ts
    - apps/storefront/src/app/shared/ui/menu/menu.ts
    - apps/storefront/src/server/critical-css.ts
    - apps/storefront/src/server/plugins/critical-css.ts
    - apps/storefront/src/server/critical-css-store.ts
    - apps/storefront/src/server/critical-css-shared.ts
    - apps/storefront/src/app/core/i18n/legacy-address.ts
    - apps/api/src/critical-css
    - apps/api/src/catalog/legacy-addresses.service.ts
    - apps/api/src/catalog/legacy-redirects-signal.ts
---

# Page server under load

Each copy of the storefront draws pages on one Node.js thread. Every page in progress holds its HTML, its data and an Angular application in memory until it is sent. Four things keep a copy steady when many shoppers arrive at once: it reads its own files from disk, it limits how many pages it draws at once, it keeps each page small, and it leaves the CPU to shoppers' pages after a start or a crowd.

## The shop's own files

A page drawn on the server needs the shop's settings files (`assets/data/site-config.json`, `assets/data/setting.json`) and the active language's dictionary (`assets/i18n/<language>.json`). The services ask for them at the site's public address (`siteUrl` in the runtime config), as the browser does.

On the server, `OwnFilesInterceptor` (`src/app/core/interceptors/own-files.interceptor.ts`, registered in `app.config.server.ts`) answers every request to the shop's own address from the server's disk instead:

- A `GET` of a file under `/assets/` is read from the public folder and handed over as the request asked for it (JSON, text, bytes or a blob). The address is normalised first, so `..` cannot leave `/assets/`, and an escaped character such as `%2f` is refused rather than decoded.
- The public folder is the one beside the built server (`dist/analog/public`, `/app/public` in the image), else the project's own `public/` folder, which the development server serves (`publicFolder()` in `src/server/own-files.ts`).
- Any other address on the shop's own site, a missing file or a server without a public folder is answered `404` in the process. A page drawn on the server therefore never makes a request to the site's public address: in production that request would go out through Cloudflare and back, and it fails wherever the address does not answer (a local run where `siteUrl` says `https` while the built shop answers `http`).
- The API keeps its own address, even where it shares the site's origin.

The browser keeps loading the same files from the site. `own-files.interceptor.spec.ts` reads the settings files and both dictionaries through the real services and checks that no request reached the network.

## The page queue

`src/server/middleware/page-queue.ts` holds page draws to a limit per copy (`PageQueue` in `src/server/page-queue.ts`):

1. Up to `ST_PAGE_DRAWS_AT_ONCE` pages are drawn at once.
2. The next requests wait in a queue, first come first served, up to `ST_PAGE_QUEUE_LENGTH` of them.
3. A request that finds the queue full, or that has waited `ST_PAGE_QUEUE_WAIT_MS`, is answered `503` with `Retry-After: ST_PAGE_RETRY_AFTER_S` and `Cache-Control: no-store`, and a short plain-text body.

A turn ends when the answer is finished or the visitor's connection closes, whichever comes first, and passes to the request that has waited longest. A visitor who leaves while waiting gives up the place, and no page is drawn for them. The middleware runs after the locale middleware, so a redirect never takes a turn.

These requests never wait: `/health/live`, anything under `/assets/` or `/api/`, and any address whose last part has a file extension other than `.html` (the sitemap, `robots.txt`, the web manifest, the service worker, a gift card's picture or PDF). Static files are answered before any middleware runs.

While requests are turned away the log says so at most once every ten seconds, with the count and the queue's state:

```text
page queue: 412 page request(s) answered 503 since the last report (drawing 6 of 6, waiting 24 of 24)
```

### Settings

All five are read once when the copy starts (`src/server/plugins/page-queue.ts`) and validated with zod. An empty variable takes its default; a value that is not a whole number in range stops the start with a message naming the variable.

| Variable                | Default | Range       | Meaning                                                                  |
| ----------------------- | ------- | ----------- | ------------------------------------------------------------------------ |
| `ST_PAGE_QUEUE`         | `on`    | `on`, `off` | `off` draws every request at once, as without the queue; for diagnosing. |
| `ST_PAGE_DRAWS_AT_ONCE` | `6`     | 1–256       | Pages this copy draws at once.                                           |
| `ST_PAGE_QUEUE_LENGTH`  | `24`    | 0–10000     | Requests that may wait for a turn. `0` turns every extra request away.   |
| `ST_PAGE_QUEUE_WAIT_MS` | `10000` | 100–120000  | The longest a request waits for its turn.                                |
| `ST_PAGE_RETRY_AFTER_S` | `5`     | 1–3600      | The `Retry-After` of a turned-away request, in seconds.                  |

### Choosing the limits

A copy's throughput is set by its one thread: drawing more pages at once does not finish more of them per second, it only makes each one slower and holds more memory. A few pages at once are enough to overlap the API's answers. Measured on one copy with a full product catalogue:

| Pages drawn at once | Pages per second | Median page time | Memory held by pages in progress |
| ------------------- | ---------------- | ---------------- | -------------------------------- |
| 2                   | 14.1             | 0.14 s           | small                            |
| 120 (no queue)      | 15.9             | 7.1 s            | about 2 GB (about 17 MB a page)  |

The limit therefore protects memory, not throughput. Keep `ST_PAGE_DRAWS_AT_ONCE × 17 MB` plus about 130 MB at rest well under the copy's heap limit (`--max-old-space-size`, set from the server's layout). With the defaults, six pages in progress hold about 100 MB, and the queue lets a burst of 30 requests through in about two seconds on a laptop core (about twice that on a shared server core).

## Health checks, readiness and stopping

`src/server/middleware/health.ts` answers two checks. Neither draws a page or waits in the page queue, and both are sent with `Cache-Control: no-store`.

| Address         | Answers                                                                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/health/live`  | `200 ok` while the copy answers at all.                                                                                                                                    |
| `/health/ready` | `200 ready` once the copy has drawn its first page; `503 starting` before that; `503 stopping` from the moment it is told to stop. A full page queue never makes it `503`. |

Busy is not unready: a copy taken out because its queue is full would only push its shoppers onto the others, so swaps and scaling read `/health/ready` and the queue's own `503` stays a page answer.

**Ready.** The first page a copy draws loads its page renderer, which takes a moment. Right after it starts, the readiness plugin (`src/server/plugins/readiness.ts`) draws the copy's own Home in process, marked as the critical CSS warm-up's so its CSS run waits behind a visitor's, and tries again every five seconds until a page answers below `500` (`READY_CHECK_RETRY_MS`). Any shopper's page counts too: the page queue middleware marks the copy ready when a drawn page (HTML, below `500`) is sent (`markServedWhenDrawn`), which is also what turns `/health/ready` ready under the development server, where the middleware and Nitro's plugins each load their own copy of `readiness.ts`. The API need not be up: a page drawn without its data still answers.

**Stopping.** On `SIGTERM` (a container stop) or `SIGINT` the copy becomes unready at once (`watchForStop` in `src/server/readiness.ts`, registered before Nitro's own shutdown so it runs first) and the page queue answers any new page request `503`. Nitro's shutdown then closes the server to new connections, lets the requests it has already read finish, waits at most `NITRO_SHUTDOWN_TIMEOUT` (30 seconds, inside the container's 35-second stop grace) and exits. A request the copy had not read yet when it stopped is refused or reset, which Nginx retries on another copy. With Nitro's shutdown switched off (`NITRO_SHUTDOWN_DISABLED`) the copy stops at once, as a Node.js process does on that signal.

### With Nginx and Docker

- Nginx may send a `GET` that got `503` from one copy to another (`proxy_next_upstream … http_503`), so a shopper sees the busy answer only when every copy is full.
- The image's health check asks `/health/live`, and anything that decides whether a copy gets shoppers (a swap, scaling) asks `/health/ready`. A check of `/` is a page draw, and under a crowd it waits or is turned away like any other page.

## What a page carries

### The data copy

The server writes the public queries' data into the page (`st-query-state` in the `ng-state` script), so the browser's first render matches the server's. `provideQueryTransfer()` writes only the finished public queries that the drawn page reads, meaning those with an observer while the state is written. A query read only to work out another stays out, and the browser asks for it if it ever needs it.

The header menu's product links show how this keeps pages small. The menu needs only the home rows' product addresses, so it reads them through its own query, `injectMenuProductSlugsQuery()` (`['catalog', 'home', 'product-slugs']`), which works them out from the home rows through the shared cache. Home still carries the home rows, which its rails draw; every other page carries a short list of addresses instead.

### Inline styles

The critical CSS inlined in each page (see [Styles, dark mode and fonts](./styles-and-fonts.md#critical-css)) leaves out the cart's 150 confetti pieces. They sit inside a wrapper that stays hidden until a free-shipping celebration, long after the full stylesheets have loaded, and their rules and keyframes would be about a fifth of every answer.

### Sizes

Measured on the demo catalogue, after the critical CSS warm-up, in kilobytes of HTML before compression. Each part is shown as the page carries it, beside what it would weigh with every finished public query written into the data copy and the confetti rules inlined:

| Page                                | Data copy, every query | Data copy | Inline styles, with confetti | Inline styles | Whole page, with both | Whole page |
| ----------------------------------- | ---------------------- | --------- | ---------------------------- | ------------- | --------------------- | ---------- |
| Home (`/bn/`)                       | 120.0                  | 121.2     | 128.3                        | 97.5          | 761.5                 | 731.9      |
| Category (`/en/collections/sarees`) | 164.5                  | 108.5     | 134.5                        | 104.0         | 549.5                 | 463.1      |
| Product                             | 159.0                  | 103.1     | 146.0                        | 120.3         | 477.3                 | 395.7      |

## Critical CSS shared by every copy

With `SHOP_SERVER_TOKEN` set, the copies share their critical CSS answers through the API instead of each working out its own. The store is MongoDB behind the API (`criticalCssAnswers`); the shop's server never talks to a database. It calls the API's internal routes at `ST_API_INTERNAL_URL` (default `http://api:4000`, the private network), with the key as a bearer token, and checks every answer against shapes written in `critical-css-store.ts` (the shop's code imports only types from the contracts package, and the build fails if a shape drifts from its contract type). The edge answers 404 for `/internal/` on every public host.

A page that its copy's answer does not cover goes to `SharedAnswers` (`src/server/critical-css-shared.ts`):

1. The copy asks for the stored answer of the page's key (`answerId`: the SHA-256 of the store's format and the cache key). A stored answer that covers the page is used at once, for every later page of that key.
2. Otherwise the page goes to the store as a sample: its body without scripts, gzipped. The store keeps it when its shape is new and the answer holds fewer than 16 samples.
3. If no other copy is working the answer out, the API gives this copy the answer's lease (`critical-css:<id>` in `jobLeases`, 10 minutes) and every stored sample. The copy works the answer out in its own worker thread, at the lowest priority, and sends it back with the lease's token. A late answer from a copy whose lease lapsed is refused. When samples came in meanwhile, the next run follows at once.
4. A copy whose lease another copy holds asks again on a later page of that key, at most every ten seconds (`LOOKUP_GAP_MS`).

A copy that has just started, or every copy after a release, therefore uses the stored answers from its first pages, and each answer is worked out once, not once per copy. The Page Builder's warm after a switch reaches one copy per language; the answers it fills serve every copy. If the store does not answer, the copy works pages out on its own for a minute (`STORE_DOWN_MS`) and then asks again. Without the key, every copy keeps its own answers, as described in [Styles, dark mode and fonts](./styles-and-fonts.md#critical-css).

An answer's key holds the stylesheets' hashed names, so a release whose CSS changed asks for new answers. Rows not written for a month expire. Raising `STORE_FORMAT` makes every copy ignore the stored answers when the way answers are made changes.

## The old-address lists

Each copy's old-address resolver reads two lists from the API every 15 seconds: the redirect rows and the live product and category addresses. The API keeps each list per copy for at most five seconds (`LegacyAddressesService`), so the work does not grow with the number of shop copies, and answers with an ETag. The shop sends back the tag it holds (`If-None-Match`) and keeps its lists when the API answers 304. A saved redirect reaches every API copy at once: every redirect write raises the change topic `legacy-redirects`, through a wrapper on the redirect store.

## After a crowd

A copy is as fast after a crowd as before it, and its memory settles. The JavaScript heap, inspected after a full garbage collection, returns to its level from before the crowd (about 120 MB), so nothing leaks. Two limits keep a crowd from leaving a copy slow:

- **Memory.** Pages in progress hold their memory until they are sent. With nothing limiting them, a crowd grows the heap to its limit; Node keeps a grown heap for a while after collecting it, so the copy's memory stays up, and at the limit the copy crashes with every page in progress lost. The page queue bounds the pages in progress, so the heap stays small and the copy does not crash.
- **CPU.** After every start (a release, a restart, a crash), each copy works out its critical CSS: it opens its own pages and runs Beasties in a worker thread, which ends once it has had nothing to do for five minutes. Left at normal priority on one core, that work keeps the copy's CPU fully used for several minutes and takes more CPU time than the page draws; a crowd that brings other page shapes starts more runs, and a copy that crashes under a crowd starts all of it again while shoppers are arriving. Three rules keep the work behind shoppers' pages. The worker runs at the lowest CPU priority on Linux, so it uses only the time page draws leave over. The warm-up opens its pages only while no shopper's page is being drawn or waiting (`WARM_QUIET_MS`), since shoppers' own visits start the runs their pages need. The queue keeps the copy from crashing in the first place.

The table compares one copy run like a production copy (pinned to one core, 768 MB, the built image's Node), with two shoppers browsing all the time and 60 arriving at once for a minute:

| Phase                      | Without the queue and priorities                    | With them                                    |
| -------------------------- | --------------------------------------------------- | -------------------------------------------- |
| Browsing while it warms up | 0.57 s median, 3.2 pages a second                   | 0.28 s median, 6.7 pages a second            |
| Browsing once warm         | 0.32 s median, 355 MB                               | 0.24 s median, 349 MB                        |
| 60 shoppers at once        | crashed twice; 4,184 failed requests; 10.8 s median | no crash; every extra request answered `503` |
| Browsing after the crowd   | 0.48 to 0.62 s median, 500 to 512 MB and rising     | 0.23 to 0.24 s median, 420 MB and flat       |

To check a copy, run it with `--inspect` and a steady stream of requests, send a burst well above `ST_PAGE_DRAWS_AT_ONCE`, then compare the median page time and the heap after a collection (`HeapProfiler.collectGarbage`, then `process.memoryUsage().heapUsed`) before and after the burst. To see the CPU side, pin the copy to one core (`docker run --cpuset-cpus`), not a CPU quota (`--cpus`): under a quota every thread spends the same allowance, so thread priorities change nothing, while on a server's shared cores they do.

## Limitations

- The queue counts one copy's pages. Spreading requests over copies is Nginx's work.
- The critical CSS worker's priority is lowered on Linux only, where each thread has its own; on a Mac the worker keeps the process's priority.
- Shared critical CSS needs `SHOP_SERVER_TOKEN` on both the API and the shop's server; with it missing on either, each copy keeps its own answers.
