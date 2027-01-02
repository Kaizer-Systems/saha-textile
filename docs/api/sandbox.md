---
title: API sandbox
wide: true
description: The separate copy of the API on demo data that the portal's API reference sends to, how it signs people in, what it never sends, and how its demo data resets.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/api/src/sandbox
    - apps/api/src/config/sandbox-mode.ts
    - apps/api/src/config/app-config.ts
    - apps/api/src/app.module.ts
    - apps/api/src/infra/notification-factory.ts
    - apps/api/src/edocs/edoc-gateways.ts
    - apps/api/src/sandbox-data.ts
    - apps/api/src/sandbox-demo-orders.ts
    - apps/api/e2e/sandbox.e2e.ts
    - packages/contracts/src/sandbox.ts
    - packages/core-domain/src/ports/sandbox.port.ts
    - packages/adapters-db-mongo/src/repositories/sandbox-store.ts
    - apps/developer-portal-scalar/src
    - docker/production/sandbox.compose.yaml
    - docker/production/nginx/sandbox-api.conf
---

# API sandbox

The sandbox is a separate copy of the API on demo data. The portal's [Scalar reference](/tools/scalar) sends to it by default, so anyone with portal access can call any route and see the real answer. It never touches the shop's data, and it never sends a message, a courier booking, an e-invoice or an e-way bill.

## What a request does

```mermaid
flowchart LR
    Scalar["Scalar on the portal"] -->|"/sandbox/api/… with the browser's cookies"| Edge["Portal's Nginx"]
    Edge --> Api["Sandbox API (SANDBOX_MODE=true)"]
    Api --> Db[("saha_textile_sandbox")]
    Api --> Outbox["Would have sent"]
```

1. Scalar sends to `/sandbox/api/…` on the portal's own address, with the browser's cookies (`credentials: 'include'` in Scalar's `customFetch`).
2. For a write, the same fetch adds the `x-csrf-token` header for the route's audience. The CSRF cookie is httpOnly, so the token comes from the API's own CSRF route (`GET /auth/csrf`, or `GET /auth/admin/csrf` for an admin route) or from the sign-in answer; a `403` with `reason: csrf_rejected` fetches a fresh token and retries once.
3. The sandbox checks the request as the live API does: sign-in, CSRF, permission codes, ownership, validation and rate limits. Only the data and the outside services differ.
4. The answer comes back to Scalar as it is.

## The bar above Scalar

| Control               | What it does                                                                                                                                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Send to               | **Sandbox · demo data** (the default) or **Your computer** (`https://localhost:4000`). Only these two can be chosen. With Your computer the sandbox controls are hidden.                                                                                                  |
| Signed in as          | Administrator, Store manager, Accountant, Customer or Signed out. One click ends this browser's sessions and opens a session for that demo person, with no password.                                                                                                      |
| Demo data resets in … | The time to the next nightly reset, from `GET /sandbox/status`; for a minute after a reset it reads **Reset · just now**. It says when the sandbox is not answering.                                                                                                      |
| Reset now             | Signed in as Administrator only. A pop-up under the button asks first ("Reset the sandbox? …", Cancel or Reset now); where the bar wraps the button to the left, the pop-up moves right to stay on the screen. Then the demo data is put back and everyone is signed out. |
| Would have sent (n)   | Opens a drawer listing every message, booking or document the sandbox would have sent, newest first, with who it was for (partly hidden) and what it would have said.                                                                                                     |

After a reload the bar asks the API's own identity routes (`GET /auth/admin/me`, `GET /auth/storefront/me`) who this browser is signed in as. An admin session locks after 15 minutes without activity, as on the live admin; choose the role again to start a new session.

## Sandbox routes

These exist only when `SANDBOX_MODE=true`: `AppModule` imports the sandbox module in sandbox mode alone, so the live and staging APIs have no such routes. They are not in the published OpenAPI document.

| Method | Route                 | Access                                    | Purpose                                                                                      |
| ------ | --------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET`  | `/sandbox/status`     | Public                                    | The roles, the outbox count, when the data last reset and when it next resets                |
| `POST` | `/sandbox/sign-in-as` | Public (CSRF when a shop session is live) | Sign in as a demo role, or sign out; answers the person and the CSRF token for their writes  |
| `GET`  | `/sandbox/outbox`     | Public                                    | Would have sent: the newest 50 entries and the total                                         |
| `POST` | `/sandbox/reset`      | Admin, `setting.edit`, Administrator role | Reset now: put the saved demo copy back; once every five minutes, written to the audit trail |

## Demo people

The sandbox makes each demo person on first use, with a password nobody knows:

| Role          | Sign-in                                   | Can do                                                                                                                                   |
| ------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Administrator | `administrator@sandbox.saha-textile.test` | Everything: the seeded Administrator role holds every permission                                                                         |
| Store manager | `store-manager@sandbox.saha-textile.test` | The shop day to day; no books, payroll, staff access, company settings or cost prices, so Accounts answers `403`                         |
| Accountant    | `accountant@sandbox.saha-textile.test`    | The books, GST, cash, money and payroll (with salesman commission); orders, stock and purchases read-only; attendance to read and export |
| Customer      | `customer@sandbox.saha-textile.test`      | A shop session                                                                                                                           |

The Store manager and Accountant roles are made from `SANDBOX_ROLE_DEFINITIONS` in `apps/api/src/sandbox/sandbox-people.ts` when the demo data has no role with those keys.

## Never the live data

- **The database.** With `SANDBOX_MODE=true` the API refuses to start unless `MONGODB_DB_NAME` ends in `_sandbox`. The sandbox store checks the connection's database name again before every read or write, and a restore empties only that database. On the server the sandbox has its own database login, which can reach `saha_textile_sandbox` and nothing else.
- **No live keys.** It refuses to start with `MSG91_AUTH_KEY`, `GOOGLE_MAIL_CLIENT_SECRET`, `GOOGLE_CONTACT_MAIL_KEY`, `CLOUDFLARE_PURGE_TOKEN` or `RESEND_API_KEY` set, with `PAYPAL_ENV=live`, with a CCAvenue host that is not a test host, or on `DEPLOY_ENV=production`. Its secrets are its own folder in the staging project, holding test keys only.
- **Outside services swapped, not switched off.** In sandbox mode the notification factory returns the outbox sender (SMS, email and WhatsApp), and the e-document factory returns outbox gateways for the e-invoice and e-way bill portals, which answer with numbers marked `SANDBOX`. The worker builds its senders with the same switch. A message switched off in Settings › Communications, and an SMS to a country on Settings › Countries we don't offer, are held back before the list, as on any server. Gmail can never be connected and no Contact Us message reaches it, because both its secrets must be blank. Payments run in test mode only: PayPal's sandbox and CCAvenue's test hosts, when test keys are set. No courier adapter exists; a courier adapter's factory must return an outbox booking in sandbox mode.
- **Same checks as live.** Nothing about sign-in, CSRF, permissions, ownership, validation or rate limits is relaxed.

## The demo data and resets

Everyone shares one sandbox, so what one person changes, others see until the next reset.

The demo data is built once from the seed scripts the local stack uses, then saved as one file. On a developer machine, with the sandbox's database settings in the environment (a name ending in `_sandbox`):

```bash
pnpm --filter @saha-textile/api release:steps -- --without-search
pnpm --filter @saha-textile/adapters-db-mongo seed
pnpm --filter @saha-textile/adapters-db-mongo seed:demo-catalogue
pnpm --filter @saha-textile/api search:rebuild
pnpm --filter @saha-textile/api sandbox:demo-orders -- --postal-places .geo-atlas/out/postal-places.ndjson.gz
pnpm --filter @saha-textile/api sandbox:snapshot --output demo.json.gz
```

`sandbox:demo-orders` can save the copy itself (`--snapshot demo.json.gz`); see [Demo orders](#demo-orders).

The sandbox leaves out `seed:local-opening-stock`: `sandbox:demo-orders` starts the books on 1 April 2025 and loads the demo catalogue's stock as opening stock, which stands on the day before, and stops if a load was posted after that day. The seed scripts accept a database whose name ends in `_sandbox` as well as `_local`. `seed:local-catalog-photos` and `seed:local-home-banners` can add photos and banners; they upload through the media pipeline, so the sandbox's bucket then needs the same files (`pnpm spaces:copy`).

`SANDBOX_SNAPSHOT_FILE` names the saved copy; the sandbox refuses to start without it. The sandbox puts it back every night at 03:00 India time, as the timed job `sandbox-nightly-reset` under its own lease, and the Administrator demo role can reset at once with **Reset now** in the bar (`POST /sandbox/reset`). A reset empties every collection (indexes stay) and writes the saved documents back, so sessions end and the outbox empties; then the search index is rebuilt from the database. The timed-job leases and their run records stay through a reset, and neither they nor the change records are saved into a copy or written back from one. On a new server, fill the sandbox once with `node dist/sandbox-data.js restore --input <file>`.

Reset now is checked on the server, whatever the bar shows:

- **Who.** The signed-in person must hold the Administrator role (`setting.edit` and an active assignment of the seeded Administrator role); anyone else gets `403`.
- **Where.** Only on a database whose name ends in `_sandbox`; the route exists only with `SANDBOX_MODE=true`, and the store refuses any other database again before it writes.
- **How often.** Once every five minutes, counted from the last reset of any kind; sooner gets `429` with `Retry-After`, and the bar says when it works again. The limit is kept in the process, not in `authRateLimits`, because a reset empties that collection too. A press while a reset is running joins it.
- **Audit.** Each reset writes one `sandbox.reset` row to the audit trail after the data is back (the reset empties the trail first): who pressed it, `trigger` `now` or `nightly`, the database and how many documents, with the address and browser as keyed hashes. The API log keeps a line as well.

## Demo orders

The demo data includes about 600 orders from October 2025 to November 2026, so Insights, the order globe and Accounts have figures. They are placed the way real orders are, through the admin's own routes, by `sandbox:demo-orders`:

```bash
pnpm --filter @saha-textile/api sandbox:demo-orders -- \
    --postal-places .geo-atlas/out/postal-places.ndjson.gz --snapshot demo.json.gz
```

It runs on a developer machine with the sandbox's settings, after the seed steps above, and refuses unless `SANDBOX_MODE=true`, the database name ends in `_sandbox`, PayPal's test keys are set (`PAYPAL_ENV=sandbox`) and 30 November 2026 has passed. In one process it:

1. **Sets the demo shop up** where something is missing, through Settings' own routes, dated 1 April 2025, the first day of the 2025–26 books: that day as the books' start, the demo catalogue's stock as one opening-stock load through the Opening stock check and post (OS/24-25/…, on 31 March 2025, at 55% of the selling price; the typed quantities come off the variants first, the one step no route takes, as in the local opening-stock seed), its value as the books' opening balance through Accounts › Import (Stock in hand against Capital, one opening journal as at 31 March 2025), a GSTIN and the Kolkata warehouse, tax invoices on, a bank for UPI, card and PayPal, PayPal for foreign currencies, pounds, dirhams, Singapore and Canadian dollars, the shop's two shipping rule sets with exports invoiced to an Indian address, an HSN code on each category (with its products), and three business buyers with credit.
2. **Places the orders** from a fixed seed (`--seed 20251001`, `--orders 600`): each step at its planned moment, through the admin's checkout (quote, then Place order), payment requests and their check, the status steps with the packing list, parcels and delivery, returns with their credit notes and refunds, cancellations and receipts on account. A replay clock makes the process read each step's moment, so order numbers, invoices, receipts, the books and stock carry that date.
3. **Loads the order globe's postal places** for the countries the orders go to (`--postal-places`), then **rebuilds the Insights summaries**, and with `--snapshot` **saves the demo copy** the nightly reset puts back.

What the orders are:

|             |                                                                                                                                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| When        | 1 October 2025 to 30 November 2026, three times as busy through Durga Puja to Kali Puja (both years), busier in the wedding months and at Poila Baisakh, and a little on Sundays                |
| Where       | About 85% to 20 Indian States and Union Territories, to real PIN codes; about 15% abroad (United States, United Kingdom, UAE, Singapore, Canada)                                                |
| Invoiced to | Abroad, the shop exports nothing: every foreign order is invoiced with GST to an Indian address. A third give it at checkout; for the rest, staff add the buyer's Indian address before packing |
| Paid by     | UPI, card or bank transfer in rupees; PayPal abroad, in test mode (below); a few business orders on account, settled later by a receipt                                                         |
| Ending      | About 70% delivered, 10% shipped, 8% open (the newest), 7% cancelled, 5% returned                                                                                                               |

PayPal's test mode here: the tool binds a stand-in for PayPal's payment requests in its own process, so a foreign order's request is paid in full, in its own currency, when staff check it, with references starting `TEST-`. Nothing goes to PayPal. The sandbox itself still uses PayPal's own sandbox for requests made from the reference.

A step the routes refuse is written down and that order goes no further; the run lists them at the end and exits with code 2. A full run places 600 orders in about 2,960 steps and seven minutes.

## Sample rows for the database catalogue

`pnpm --filter @saha-textile/api sandbox:samples --output samples.json [--per-collection 3]` writes a few documents of every collection of the sandbox database, in readable Extended JSON, with secret-looking fields (passwords, PINs, tokens, hashes, keys) replaced by `[hidden]`. It reads only a database whose name ends in `_sandbox`, never the shop's. Written to `packages/adapters-db-mongo/catalogue/sandbox-samples.json`, they are the **Sample documents** on each collection of the [database catalogue](/tools/database-catalogue).

## Hosting

The sandbox runs on the staging server, as its own containers from the shop's API image: `sandbox-api` and `sandbox-worker` in `docker/production/sandbox.compose.yaml`, with its own secrets file, Redis number (`REDIS_DB`) and search index (`MEILISEARCH_INDEX`), and the saved copy on its own volume. The portal's server block includes `docker/production/nginx/sandbox-api.conf`, which serves it at `/sandbox/api/`, behind the portal's private access, so its cookies are the portal host's own and Scalar's requests are same-origin.

The two containers take 1.5 GB of the server's memory: 512 MB for the API and 1 GB for the worker, the least that prints. The planner (`scripts/deploy/plan-layout.mjs`) doesn't count them yet, and a server of 4 GB has no room for them beside the shop's parts.

The sandbox is not part of the shop's stack, so `bin/deploy.sh` starts neither container. It is released with the developer portal, and only behind the portal's private access. Its database login is made once with:

```js
db.getSiblingDB('saha_textile_sandbox').createUser({
	user: 'saha_textile_sandbox',
	pwd: passwordPrompt(),
	roles: [{ role: 'readWrite', db: 'saha_textile_sandbox' }],
});
```

## Checks

- Unit tests: `apps/api/test/sandbox*.test.ts` (the demo orders' plan, run, tool and replay clock included), `packages/adapters-db-mongo/test/sandbox-store.persistence.test.ts`, `packages/contracts/test/sandbox.test.ts`.
- End to end against running APIs: `pnpm --filter @saha-textile/api e2e:sandbox` with `SANDBOX_API_URL`, and optionally `PLAIN_API_URL` (an API without sandbox mode) and `API_ENTRY`. It checks sign-in as each role, the live `403` answers, the outbox, that only the Administrator can reset and a reset ends every session, that a plain API has no sandbox routes, and that sandbox mode refuses a database whose name lacks `_sandbox`.

## Related pages

- [OpenAPI and Scalar](./openapi-and-scalar)
- [Scalar](/tools/scalar)
- [Route inventory](./route-inventory)
