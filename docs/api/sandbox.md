---
title: API Sandbox
wide: true
description: The separate copy of the API on demo data that the portal's API reference sends to, how it signs people in, what it never sends, and how its demo data resets.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-02'
source_of_truth:
    - apps/api/src/sandbox
    - apps/api/src/config/sandbox-mode.ts
    - apps/api/src/config/app-config.ts
    - apps/api/src/app.module.ts
    - apps/api/src/infra/notification-factory.ts
    - apps/api/src/edocs/edoc-gateways.ts
    - apps/api/src/sandbox-data.ts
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

| Control               | What it does                                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Send to               | **Sandbox · demo data** (the default) or **Your computer** (`https://localhost:4000`). Only these two can be chosen. With Your computer the sandbox controls are hidden. |
| Signed in as          | Administrator, Store manager, Accountant, Customer or Signed out. One click ends this browser's sessions and opens a session for that demo person, with no password.     |
| Demo data resets in … | The time to the next nightly reset, from `GET /sandbox/status`. It says when the sandbox is not answering.                                                               |
| Would have sent (n)   | Opens a drawer listing every message, booking or document the sandbox would have sent, newest first, with who it was for (partly hidden) and what it would have said.    |

After a reload the bar asks the API's own identity routes (`GET /auth/admin/me`, `GET /auth/storefront/me`) who this browser is signed in as. An admin session locks after 15 minutes without activity, as on the live admin; choose the role again to start a new session.

## Sandbox routes

These exist only when `SANDBOX_MODE=true`: `AppModule` imports the sandbox module in sandbox mode alone, so the live and staging APIs have no such routes. They are not in the published OpenAPI document.

| Method | Route                 | Access                                    | Purpose                                                                                     |
| ------ | --------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| `GET`  | `/sandbox/status`     | Public                                    | The roles, the outbox count, when the data last reset and when it next resets               |
| `POST` | `/sandbox/sign-in-as` | Public (CSRF when a shop session is live) | Sign in as a demo role, or sign out; answers the person and the CSRF token for their writes |
| `GET`  | `/sandbox/outbox`     | Public                                    | Would have sent: the newest 50 entries and the total                                        |
| `POST` | `/sandbox/reset`      | Admin, `setting.edit`, Administrator role | Reset now: put the saved demo copy back                                                     |

## Demo people

The sandbox makes each demo person on first use, with a password nobody knows:

| Role          | Sign-in                                   | Can do                                                                                                  |
| ------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Administrator | `administrator@sandbox.saha-textile.test` | Everything: the seeded Administrator role holds every permission                                        |
| Store manager | `store-manager@sandbox.saha-textile.test` | The shop day to day; no books, staff access, company settings or cost prices, so Accounts answers `403` |
| Accountant    | `accountant@sandbox.saha-textile.test`    | The books, GST, cash and money; orders, stock and purchases read-only                                   |
| Customer      | `customer@sandbox.saha-textile.test`      | A shop session                                                                                          |

The Store manager and Accountant roles are made from `SANDBOX_ROLE_DEFINITIONS` in `apps/api/src/sandbox/sandbox-people.ts` when the demo data has no role with those keys.

## Never the live data

- **The database.** With `SANDBOX_MODE=true` the API refuses to start unless `MONGODB_DB_NAME` ends in `_sandbox`. The sandbox store checks the connection's database name again before every read or write, and a restore empties only that database. On the server the sandbox has its own database login, which can reach `saha_textile_sandbox` and nothing else.
- **No live keys.** It refuses to start with `MSG91_AUTH_KEY`, `GOOGLE_MAIL_CLIENT_SECRET`, `CLOUDFLARE_PURGE_TOKEN` or `RESEND_API_KEY` set, with `PAYPAL_ENV=live`, with a CCAvenue host that is not a test host, or on `DEPLOY_ENV=production`. Its secrets are its own folder in the staging project, holding test keys only.
- **Outside services swapped, not switched off.** In sandbox mode the notification factory returns the outbox sender (SMS, email and WhatsApp), and the e-document factory returns outbox gateways for the e-invoice and e-way bill portals, which answer with numbers marked `SANDBOX`. The worker builds its senders with the same switch. Gmail can never be connected, because its secret must be blank. Payments run in test mode only: PayPal's sandbox and CCAvenue's test hosts, when test keys are set. No courier adapter exists yet; when one is added, its factory must return an outbox booking in sandbox mode.
- **Same checks as live.** Nothing about sign-in, CSRF, permissions, ownership, validation or rate limits is relaxed.

## The demo data and resets

Everyone shares one sandbox, so what one person changes, others see until the next reset.

The demo data is built once from the seed scripts the local stack uses, then saved as one file. On a developer machine, with the sandbox's database settings in the environment (a name ending in `_sandbox`):

```bash
pnpm --filter @saha-textile/api release:steps -- --without-search
pnpm --filter @saha-textile/adapters-db-mongo seed
pnpm --filter @saha-textile/adapters-db-mongo seed:demo-catalogue
pnpm --filter @saha-textile/api seed:local-opening-stock -- --i-am-local
pnpm --filter @saha-textile/api search:rebuild
pnpm --filter @saha-textile/api sandbox:snapshot --output demo.json.gz
```

The seed scripts accept a database whose name ends in `_sandbox` as well as `_local`. `seed:local-catalog-photos` and `seed:local-home-banners` can add photos and banners; they upload through the media pipeline, so the sandbox's bucket then needs the same files (`pnpm spaces:copy`).

`SANDBOX_SNAPSHOT_FILE` names the saved copy. The sandbox puts it back every night at 03:00 India time, and the Administrator demo role can reset at once through `POST /sandbox/reset`. A reset empties every collection (indexes stay) and writes the saved documents back, so sessions end and the outbox empties; then the search index is rebuilt from the database. On a new server, fill the sandbox once with `node dist/sandbox-data.js restore --input <file>`.

Reset now is the `POST /sandbox/reset` route; the bar above Scalar has no button for it.

## Sample rows for the database catalogue

`pnpm --filter @saha-textile/api sandbox:samples --output samples.json [--per-collection 3]` writes a few documents of every collection of the sandbox database, in readable Extended JSON, with secret-looking fields (passwords, PINs, tokens, hashes, keys) replaced by `[hidden]`. It reads only a database whose name ends in `_sandbox`, never the shop's.

## Hosting

The sandbox runs on the staging server, as its own containers from the shop's API image: `sandbox-api` and `sandbox-worker` in `docker/production/sandbox.compose.yaml`, with its own secrets file, Redis number (`REDIS_DB`) and search index (`MEILISEARCH_INDEX`), and the saved copy on its own volume. The portal's server block includes `docker/production/nginx/sandbox-api.conf`, which serves it at `/sandbox/api/`, behind the portal's private access, so its cookies are the portal host's own and Scalar's requests are same-origin.

It goes live with the developer portal's own release, after the portal's private access is in place. Until then `bin/deploy.sh` starts neither file. The database login is made once with:

```js
db.getSiblingDB('saha_textile_sandbox').createUser({
	user: 'saha_textile_sandbox',
	pwd: passwordPrompt(),
	roles: [{ role: 'readWrite', db: 'saha_textile_sandbox' }],
});
```

## Checks

- Unit tests: `apps/api/test/sandbox*.test.ts`, `packages/adapters-db-mongo/test/sandbox-store.persistence.test.ts`, `packages/contracts/test/sandbox.test.ts`.
- End to end against running APIs: `pnpm --filter @saha-textile/api e2e:sandbox` with `SANDBOX_API_URL`, and optionally `PLAIN_API_URL` (an API without sandbox mode) and `API_ENTRY`. It checks sign-in as each role, the live `403` answers, the outbox, that only the Administrator can reset and a reset ends every session, that a plain API has no sandbox routes, and that sandbox mode refuses a database whose name lacks `_sandbox`.

## Related pages

- [OpenAPI and Scalar](./openapi-and-scalar)
- [Scalar](/tools/scalar)
- [Route inventory](./route-inventory)
