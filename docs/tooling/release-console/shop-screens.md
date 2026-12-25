---
title: Shop screens
description: The Release Console screens that read the shop itself; job queues, schedules, the message switches, messages, client versions and search engines, and the shop API's read-only operations address they use.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-25'
search_keywords: release console shop screens job queues schedules timed jobs switches kill switches messages client versions x-client-build search engines sitemap check pages not found redirect search console ops token operations address
source_of_truth:
    - apps/release-console/src/app/screens/ops-screens.ts
    - apps/release-console/src/app/screens/clients-screen.ts
    - apps/release-console/src/app/screens/seo-screen.ts
    - apps/release-console-api/src/projects/vendor-reads.service.ts
    - apps/release-console-api/src/products/timed-jobs.ts
    - apps/release-console-api/src/products/run.ts
    - apps/release-console-api/src/local/local.controller.ts
    - apps/release-console-api/src/local/request-log.ts
    - apps/api/src/ops
    - packages/release-console-contracts/src/ops.ts
    - packages/release-console-contracts/src/clients.ts
    - packages/release-console-contracts/src/seo.ts
    - scripts/release-console/sitemap-check.mjs
    - .release-console.json
---

# Shop screens

Most of the console reads machines and vendors. These screens read the shop itself: what its background queues hold, when its timed jobs last ran, which messages it sent, which builds of its apps shoppers still run, and how search engines find its pages. Their figures come from the shop API's read-only operations address, never from the shop's database.

Payments, Messages, Client versions and Search engines are this repository's own menus, listed in `menus` of its `.release-console.json`. They sit under **Shop** on the rail. Job queues, Schedules and Switches sit under **Run › Data** and **Run › Controls**.

## The operations address

The shop API serves the console a read-only operations address under `/ops`.

| Rule            | Detail                                                                       |
| --------------- | ---------------------------------------------------------------------------- |
| When it is on   | Only when the API's `OPS_CONSOLE_TOKEN` (or the servers' `OPS_TOKEN`) is set |
| Rate            | At most 60 reads a minute                                                    |
| What it answers | Counts and statuses only                                                     |

The console reads each environment with its own key, the same value as that environment's `OPS_CONSOLE_TOKEN`. That key opens the routes below and nothing else: the servers' own routes under `/ops` take the servers' key and are not reachable from outside the server.

| Environment          | Key in the console's key file  | Read through               |
| -------------------- | ------------------------------ | -------------------------- |
| This computer        | `CONSOLE_OPS_TOKEN_LOCAL`      | The Mac helper             |
| A development server | `CONSOLE_OPS_TOKEN_DEV`        | The server's `api…` domain |
| Staging              | `CONSOLE_OPS_TOKEN_STAGING`    | The server's `api…` domain |
| Production           | `CONSOLE_OPS_TOKEN_PRODUCTION` | The server's `api…` domain |

Without the environment's operations key, a screen says which one to add.

| Shop API route                          | Read by                                                                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /ops/jobs`                         | Job queues; the move watch                                                                                  |
| `GET /ops/messages`                     | Messages                                                                                                    |
| `GET /ops/switches`                     | Switches                                                                                                    |
| `GET /ops/timed-jobs`                   | Schedules, All jobs                                                                                         |
| `GET /ops/timed-jobs/<job>`             | Schedules, One job                                                                                          |
| `GET`, `PUT`, `DELETE /ops/jobs-paused` | The notice during a Redis move ([Layout and data moves](./layout-and-data-moves.md#background-jobs-paused)) |

## Job queues

**Run › Data › Job queues** shows each background queue as a ring (done of all the queue keeps; a queue that keeps nothing has the empty ring) with a bar of the jobs waiting.

Beside the queues, the last seven nightly backups show as beats and a timeline. A server's agent reports its last backup and its last failure with its reason. This computer keeps none.

The screen refreshes every minute.

## Schedules

**Run › Data › Schedules** lists every job the shop runs by the clock, for the environment the switch is on, read again every minute. Nothing here changes a job. Times are India's.

### All jobs

The jobs that need a look come first: the last run failed or was cut short, or the job has not started two minutes after its time. The others follow under "Shop and admin" (the API's jobs) and "Photos, search and reports" (the worker's).

Each row shows the last run, how long it took, the copy that ran it, the result and the next run.

### One job

Tapping a job opens **One job**: its runs of the last 14 days counted, with the usual and the longest time, what the job does, the runs that went wrong, then the latest 50. The **Job** pick by the title switches jobs.

- A job that finds nothing to do on most of its runs keeps a run only when it did something, failed or was cut short, and the page says so.
- "Cut short" is a run whose copy stopped part-way. The copy that takes the job over writes it, so it has no length.

How timed jobs run on any number of API copies is described in [Any number of copies](../../maintenance/any-number-of-copies.md).

## Switches

**Run › Controls › Switches** shows the shop's message kill switches (Settings › Communications' transactional and marketing messages, per channel): a switch chip per kind that glows while any of its channels sends. A channel never saved follows its default, on.

Changing a switch stays in the admin, which records who did it.

## Messages

**Shop › Messages** draws a ring for each channel's messages of the last 7 days (sent and failed). It never shows a destination, a message's text or a code. It refreshes every minute.

On an environment on this Mac, a honeycomb of the shop and admin builds still calling in sits beside it, read from this Mac's request log and chipped "this Mac". On a server's environment the rings stand alone.

## Client versions

**Shop › Client versions** lists which builds of the shop and the admin called in the last 24 hours, per app, with the installed app's share, read every minute.

How a build is counted:

1. Each app is stamped with its build at build time: `BUILD_ID`, the first 12 characters of the code fingerprint, the same for the same code. The release record maps it to its commit.
2. The app sends it as `x-client-build` only on calls that change something (cart, sign-in, orders), which the browser pre-checks anyway for their CSRF header.
3. The edge logs the value as `client_build`, and the console counts it with the request summaries.

Reads never gain a CORS pre-check, so the header costs the shop no extra request. Shoppers who only browse are not counted. A local `pnpm dev` build sends nothing.

## Search engines

**Shop › Search engines** runs the console's own checks.

### Check the sitemap

**Check the sitemap** has the Mac helper read the environment's `/sitemap.xml` (and every sitemap a sitemap index lists), then ask for each page it lists, one at a time and at most four a second, without following redirects.

- On this computer it checks the stack's shop with its own certificate. On a server it checks the environment's first domain.
- One check runs at a time.
- It needs no device check, because it only reads the project's own site.

The result counts the answers (200, redirect, not found, other) and lists the pages that did not answer 200.

### Pages not found

The shop's "page not found" answers of the last 24 hours come from the edge's request log, which the console reads every minute. They are kept per path for 7 days, with only the host a visitor came from (`google.com`, `this site`), never a query string. The list is read on opening and every 5 minutes.

| A missing path         | Shows                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| That the sitemap lists | Red, with **Open product** (or **Open page**) on the shop                                                              |
| Any other              | **Add redirect**, which opens the admin's Redirects page with that path already filled in (`/redirect/create?source=`) |

The edge logs the referring host alone (`referer_host`): it drops the scheme, sign-in, port, path and query before writing anything.

### Google's figures

`GOOGLE_SEARCH_CONSOLE_KEY` is a service-account key for `release-console-search` in the Google Cloud project `saha-textile-production`, added as a Restricted user on the `sc-domain:sahatextile.com` property. It is kept once, in `saha-textile-tools` › `/release-console`, because only the console reads it.

The organisation blocks service-account keys, so that rule is lifted for that one project only while the key is made, then restored.

Search Console sees the public site only, so its figures are the live website's whatever environment is open.

## Payments

**Shop › Payments** reads this Mac only. Its **Payment health** tab shows whether each gateway's address answers (CCAvenue for INR, PayPal for foreign currencies), the payments of the last 30 days by state from the local database, and the payment attempts pending for over 30 minutes.

## Limitations

- The console keeps the Search Console key, and no screen reads Search Console's figures. Search engines keeps a place for pages crawled a day, which Search Console's API does not provide.
- Payments does not read a server's payments, webhook deliveries or a gateway's settlement report. Its **Reconciliation** tab describes the daily comparison of orders with the gateway's settlement report and reads nothing. The screen's title carries the "appears when built" chip, and search marks it "later".
- The operations address answers counts and statuses. A single job, message or order is read in the admin.

## Routes

| Method | Path                                               | What it does                                                                                        |
| ------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| GET    | `/api/projects/:p/repos/:r/ops/:env/:kind?hours=`  | One environment's shop operations: `jobs` or `messages` (1 to 168 hours of messages; 24 by default) |
| GET    | `/api/projects/:p/repos/:r/families/backups?env=`  | The nightly backups                                                                                 |
| GET    | `/api/projects/:p/repos/:r/families/switches?env=` | The shop's switches                                                                                 |
| GET    | `/api/projects/:p/repos/:r/products/cron/tab/:tab` | Schedules: **All jobs** and **One job**                                                             |
| GET    | `/api/local/client-builds`                         | Which builds of the shop and admin called in the last hours                                         |
| GET    | `/api/local/not-found`                             | The shop's "page not found" answers of the last hours, by path and referring host                   |
| POST   | `/api/local/seo/sitemap-check`                     | Starts the sitemap check for one environment's site                                                 |

## Related pages

- [Connections and keys](./connections-and-keys.md)
- [Layout and data moves](./layout-and-data-moves.md)
- [Queues and worker](../../backend/queues-and-worker.md)
- [Any number of copies](../../maintenance/any-number-of-copies.md)
