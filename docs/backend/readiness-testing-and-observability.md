---
title: Readiness, observability, and verification
wide: true
description: Health endpoints, logging, metrics, test layers and the backend definition of done.
status: implemented
audience: [beginner, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/api/src/health
    - apps/api/src/ops
    - apps/api/src/tracing.ts
    - apps/api/src/bootstrap.ts
    - apps/api/src/infra/persistence.module.ts
    - apps/api/src/infra/structured-logger.ts
    - apps/api/package.json
    - packages/adapters-queue-bullmq/src/bullmq-queue-stats.ts
    - .github/workflows/ci.yml
    - packages/contracts/test
    - packages/core-domain/test
    - packages/adapters-db-mongo/test
    - packages/adapters-db-mongo/vitest.config.mts
    - playwright.config.ts
    - docker/mongo/docker-compose.yml
    - scripts/mongo-up.sh
---

# Readiness, observability, and verification

This page describes the API's health endpoints, logging, metrics and test layers. A process that answers HTTP is live. A service that can perform its work is ready.

## Health endpoints

| Probe           | Question                           | Dependencies                                    | Deployment action                    |
| --------------- | ---------------------------------- | ----------------------------------------------- | ------------------------------------ |
| `/health/live`  | Is the process running?            | None                                            | Restart only when failing            |
| `/health/ready` | Can this instance receive traffic? | MongoDB, Redis; search and PayPal reported only | Remove from traffic, block promotion |
| `/health`       | Alias of `/health/live`            | None                                            | Prefer `/health/live`                |

A MongoDB or Redis outage does not stop the process. `/health/ready` returns `503` while it lasts, so an orchestrator does not restart healthy containers. A search outage shows in the reply but does not return `503`, because the shop lists from MongoDB without it. A deploy starts the search container and waits for it before the apps, and its search release step must pass; its last check of the API then takes `degraded` from search alone, and every other line must be `up`. A ready copy says so within 1.5 seconds even while another server is frozen (it keeps its connections open and says nothing): each search copy and the search change queue have 1 second. Redis has 1.5 seconds, and without it the copy is not ready. The servers' [health watchers](../deployment/server-scaler.md#server-health-watchers) and each server's scaler wait 2 seconds, so one frozen server never makes the others look unwell. A copy that is told to stop answers `503` with `{ "status": "draining" }` from the first moment of the stop ([Many copies of the API](./many-copies.md#ready-then-drain)).

Where PayPal is on, the reply has a `paypal` line with how PayPal answered this copy's last sign-in: `up` with "not signed in yet" or "signed in", or `degraded` when PayPal refused the keys (with the names of the settings to check) or did not answer. It never fails the check: the shop sells without PayPal, and the copy's next PayPal call signs in again. The check asks PayPal nothing itself. `ProviderSignIns` keeps the line and writes each failed sign-in to the log.

Health output never contains credentials, connection strings, network details, provider responses or stack traces.

## Request observability

Every request receives a correlation id, returned in the `x-request-id` header. The API accepts an inbound id only through a trusted proxy and only if it matches a strict pattern. Pino redacts authorization, cookie and CSRF headers, and password, PIN, code and token body fields.

Structured logs should answer:

- Which route or use case ran.
- Which actor type or audience was involved.
- The outcome and stable error category.
- Latency by application and adapter.
- The retry or idempotency result.
- Dependency health and timeout class.
- Safe resource and correlation identifiers.
- Whether an audit or outbox record was written.

Redact tokens, cookies, OTPs, passwords, raw IPs, provider secrets, payment payloads, full address and customer bodies, and sensitive query values.

## Operations counts

The Release Console and the on-server scaler read routes that answer with counts, times and statuses, and with no personal data. They use a bearer key instead of a session. They answer at most 60 calls a minute for each server or address across every API copy ([who is counted](#who-is-counted)), and a Redis outage lets the call through to the key check.

The operations address has two keys, so that the key kept on the operator's computer cannot do what the servers do:

| Key                 | Held by                                                     | Opens                                                                                            |
| ------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `OPS_CONSOLE_TOKEN` | The Release Console                                         | The routes marked `@OpsCaller('console')`: its reads below and the background-jobs-paused notice |
| `OPS_TOKEN`         | The servers: the server scripts, the scaler and its watcher | Every route under `/ops`                                                                         |

- A route with no `@OpsCaller` mark is the servers' own. The console's key on a servers' route is a wrong key (401).
- A route answers 404 while no key that opens it is set. The two keys are never the same value: the API refuses to start with one value for both.
- The servers' routes (`/ops/locks`, `/ops/watch`, `/ops/certificates`, `/ops/sale-events`) answer on the private network only. The edge answers 404 for every address under `/ops` except the console's ([Hosting topology](../deployment/production-topology.md#nginx-edge)), and `scripts/deploy/edge-config.test.mjs` fails while the edge's list and the marks differ.

| Route                      | Answer                                                                                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /ops/jobs`            | Waiting, active, delayed, failed and completed counts for the media queue, the document queue and the queue of long documents                                                                                                                         |
| `GET /ops/messages`        | Message counts per channel (SMS, email, WhatsApp) and status for the last `hours` hours, from the outbox; a message reported `undelivered` counts as failed. Also the 20 newest messages: time, channel, category, template and status, never to whom |
| `GET /ops/timed-jobs`      | Every timed job of the API and the worker: how its last run ended, when, for how long, on which copy, what it said (masked), and when it is next due; running and late are judged on the database's clock                                             |
| `GET /ops/timed-jobs/:job` | One job's totals over the 14 days kept, the newest 50 runs that failed or were cut short, and its newest 50 runs; 404 for an unknown name                                                                                                             |
| `GET /ops/sale-events`     | Sale events coming up and running, soonest start first: each one's id, start and end, nothing else. The on-server scaler raises the shop's minimum copies before a sale starts                                                                        |

### Who is counted

On the private network every server's scaler calls the API from the same address, so `OpsTokenGuard` counts the servers by name. It counts in Redis through `SharedLimit`, in this order:

1. Every call takes a place in its address's count (`ops:<address>`), 60 a minute, before its key is looked at. A caller past the limit gets 429 whatever key it sends, so a guess past it learns nothing.
2. The key is compared. A missing or wrong key keeps the place and answers 401.
3. When the key is the servers' own and the call names its server in the `x-ops-server` header, the place is given back and the call takes one in that server's own count (`ops:server:<name>`), also 60 a minute.

The name is believed only after step 2. From a caller without the servers' key it changes nothing: the console's key, a wrong key and no key are all counted by address. A call with the servers' key and no name, or with text that is not a layout's server name, is counted by address too, as on a layout of one server.

The scaler and its watcher take the name from `scaler/host/self.json` (`apps/server-scaler/src/own-server.ts`); the server scripts take it from `LAYOUT_SERVER` (`docker/production/bin/env-lock.sh`).

For example, three healthy servers send 22 calls a minute each, 66 from one address. Each is counted to 22 of its own 60. A visitor who sends 63 calls with a made-up key and a new server name each time gets 60 refusals with 401 and then 429.

The same guard and limit cover the rest of the operations address: for the console, the shop's switches with the names of saved settings that cannot be read (`GET /ops/switches`) and the background-jobs-paused notice (`/ops/jobs-paused`); for the servers, the health watchers (`/ops/watch`), and the locks and the certificate below. The [route inventory](../api/route-inventory) lists each one.

## Environment-wide locks

The server scripts take locks on the same address, with the servers' key and the same limits, so that across every server of an environment only one change runs at a time (`environment`: a deploy, restart, scale, traffic change or move), only one backup runs per database (`backup`) and only one edge renews the public certificate (`certificate`):

| Route                           | Body                           | Answer                                                                                |
| ------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------- |
| `POST /ops/locks/:name/take`    | `{ holder, kind, ttlSeconds }` | 200 `{ token, until }`, or 409 `{ holder, kind, until }` naming the run that holds it |
| `POST /ops/locks/:name/renew`   | `{ token, ttlSeconds }`        | 200 `{ until }`, or 409 with the same body (all null when nobody holds it any more)   |
| `POST /ops/locks/:name/release` | `{ token }`                    | 204; a stale token (one that has lost the lock) changes nothing                       |

- `name` is `environment`, `backup` or `certificate`; `kind` is one of `deploy`, `restart`, `scale`, `traffic`, `move`, `backup`, `certificate`; `ttlSeconds` is 30 to 900.
- `holder` names the run, not only the server (for example `server-a:deploy:4127`): the same holder taking the lock again while it holds it gets it again with a new token, so a script retrying after a lost answer is not locked out.
- A lock lapses by itself at `until`, measured by the database's clock, so a script that stops never leaves the environment locked. Renew it at about a third of its time.
- The locks are `ops-lock:<name>` rows in `jobLeases`, beside the timed jobs' leases and never meeting them ([Many copies of the API](./many-copies.md)).
- Every take, refused take (`warn`) and release is written to the audit trail (`auditLogs`, audience `system`, entity type `ops_lock`) with the lock, the kind and the holder; never the token.

## The shared public certificate

In public TLS mode with several edges, the certificate is renewed once per environment: the edge that renews it under the `certificate` lock hands it over, and every other edge takes that copy while it has more than 30 days left.

| Route                          | Body           | Answer                                                                          |
| ------------------------------ | -------------- | ------------------------------------------------------------------------------- |
| `GET /ops/certificates/public` | —              | 200 `{ pem, key, storedAt }` (both files in base64), or 404 when none is stored |
| `PUT /ops/certificates/public` | `{ pem, key }` | 204                                                                             |

- Both files travel in base64; the certificate must be a PEM certificate and the key a PEM private key, at most 32 KiB each.
- The certificate is kept as handed over (it is public); the key is sealed at rest with `OPS_SEAL_KEY` (AES-256-GCM, the same sealing as the e-document keys, in `sharedCertificates`) and never logged. A key sealed with `OPS_SEAL_KEY_PREVIOUS` during a planned change is sealed again under the new key when read.
- Without `OPS_SEAL_KEY` both routes answer 404 and each edge renews its own certificate.
- Each hand-over is written to the audit trail (`ops.certificate.store`, entity type `ops_certificate`) with the certificate's SHA-256 fingerprint; never the key.

## Request tracing

Tracing is off unless `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` names a trace store. When it is set, each entry point (API and worker) starts OpenTelemetry before the application loads, and traces incoming requests (not the health probes), outgoing requests, MongoDB and Redis. Database calls show only their shape, with every value replaced by `?`. Redis calls show only the command, never its arguments. Addresses are masked with the same placeholders as the logs. Nothing is sent when the setting is empty.

## Recommended metrics

- Request rate, latency and errors by normalized route and status.
- Authentication success, failure and lockout, without identifiers.
- Rate-limit rejections by bucket.
- MongoDB pool, operation and transaction latency and failures.
- Search latency, errors and no-result rate.
- Notification usage and failures by channel and category.
- Job lag and last-success time.
- Readiness changes.

Avoid high-cardinality labels such as user id, order id, email, token, full URL or search query.

## Test layers

```mermaid
flowchart TD
    E2E["Few end-to-end journeys"] --> Integration["HTTP + real replica-set integration"]
    Integration --> Contract["Port, adapter, OpenAPI, contract tests"]
    Contract --> Unit["Many pure domain/application unit tests"]
```

| Layer                | Location                                                                                      | Covers                                                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Unit                 | `test` in the API and in each package, a few beside the source; beside the source in the apps | Pure rules, services, stores, components, contracts                                                                                 |
| Integration          | `packages/adapters-db-mongo/test`                                                             | Repositories, indexes and transactions against a replica set                                                                        |
| API on a replica set | `apps/api/test/*-replica-set.test.ts`                                                         | A save sent twice at once, stopped between its writes, and changed beside it                                                        |
| API end-to-end       | `apps/api/e2e`                                                                                | Session rotation, media pipeline and sharing, banners, review photos, catalogue, the sandbox                                        |
| Browser end-to-end   | `e2e`                                                                                         | Playwright on desktop and phone: listings, product pages, sign-in, addresses, stock alerts, SEO; admin journeys including the Inbox |
| Portal               | `scripts/validate-developer-portal.mjs`                                                       | Metadata, sources, links and interactive component data                                                                             |

Run them with:

```bash
pnpm test                 # all unit tests
pnpm e2e                  # Playwright, against a running shop
pnpm e2e:session-rotation # session and security scenarios
# The MongoDB integration tests, through the test login
node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo test
```

Playwright uses the installed Chrome. Set `E2E_BASE_URL` to test a production build. Integration tests need the replica set: run `pnpm mongo:up` first. They run only when `RUN_DB_IT` is `1`, which the test login sets for the command it starts; `RUN_DB_IT=1 pnpm test` runs none of them, because Turborepo hands a task no setting it does not know. See [Database tests](./testing-and-coverage.md#database-tests).

The MongoDB integration tests share one replica set, so `packages/adapters-db-mongo/vitest.config.mts` runs the test files one at a time when `RUN_DB_IT=1` (up to four at once without it) and gives setup hooks 30 seconds. A file that needs a database of its own connects with `connectMongo({ dbName, autoIndex: false })` and builds only the indexes it uses with `Model.syncIndexes()`. Building every model's indexes on a fresh database queues over 500 index builds, MongoDB runs three at a time, and the other files then time out in their setup hooks. A query that reads a whole collection belongs in such a file, or filters to its own records, because other files write to the shared test database at the same time.

The Playwright projects are `desktop` and `phone` for the shop, and `admin` for files matching `admin.spec.ts`. The `admin` project signs in once through `admin-setup` and reuses that session, which `e2e/admin-session.ts` renews on a run longer than its token. Some admin files run after the rest in projects of their own: `admin-shop-details` (it empties the shop's details to test a first fill), `admin-many-products` (an attribute on more products than follow it in one step, which fill the first pages of the product list while it runs), `admin-tax-invoices` (the order specs that take an order to Packed on the screens, by its stock-out note's tax invoice; they give the pieces they sell a cost as test data, which the business flows' own cost check must not meet, so they run after them), `admin-money-screens` (it dates the books from last month and switches payroll and the locations on) and `admin-visual` (the light and dark comparison, once nothing else is changing data). With `E2E_API_COPIES` set, a `races` project sends its requests to both API copies. `pnpm e2e:stack` builds the apps, seeds `saha_textile_e2e`, creates a throwaway administrator, runs the suite and stops everything. Pass `--keep` to leave the stack running, or a spec path and `--project` to run one file.

The stack's default addresses are the API on `https://localhost:4000`, the shop on `https://localhost:4200` and the admin on `https://localhost:4300`. Each is a setting of `pnpm e2e:stack`, so a whole run in any mode can stand beside local servers:

| Setting                      | Names                                            | Unset                    |
| ---------------------------- | ------------------------------------------------ | ------------------------ |
| `E2E_API_URL`                | The API, or the front of its copies              | `https://localhost:4000` |
| `E2E_BASE_URL`               | The shop as a browser reaches it (the TLS proxy) | `https://localhost:4200` |
| `E2E_ADMIN_URL`              | The admin                                        | `https://localhost:4300` |
| `E2E_STOREFRONT_PORT`        | The shop's server behind the proxy               | `4210`                   |
| `E2E_API_COPY_PORTS`         | With `--two-copies`, each API copy's port        | `4101,4102`              |
| `E2E_STOREFRONT_COPY_PORTS`  | With `--two-copies`, each storefront copy's port | `4211,4212`              |
| `E2E_GATEWAY_SIMULATOR_PORT` | The gateway round's simulator                    | `4736`                   |
| `E2E_DATABASE`               | The database, ending in `_e2e`                   | `saha_textile_e2e`       |
| `E2E_SEARCH_INDEX`           | The search index, ending in `_e2e`               | `products_e2e`           |

An address is always `https://localhost:<port>`, and two parts given the same port stop the run before anything is built. The built apps follow the settings without a rebuild:

- The API listens on its port and answers the run's shop and admin: in its CORS list the local shop and admin give way to the run's own.
- Each storefront copy gets the public settings its server side reads (`SAHA_TEXTILE_PUBLIC_CONFIG`) and the admin that may frame its previews (`ADMIN_ORIGIN`).
- The TLS proxy answers the shop's `/config.json` itself, as the edge does on a server. The shop's own server sends the built file at the length recorded at build time, so it cannot be handed another.
- The built admin's `config.json` is written when it names other addresses.
- The gateways' and the mailbox's return addresses use the run's API and admin.
- Playwright is handed the three addresses and the database name.

Run a second stack from a checkout of its own, such as a worktree: the build writes each app's `dist`, which is what local servers started from the same folder serve. Give it its own database and search index, and its own Redis, so its queues never meet another stack's workers:

```bash
E2E_API_URL=https://localhost:4100 E2E_BASE_URL=https://localhost:4260 E2E_ADMIN_URL=https://localhost:4310 \
E2E_STOREFRONT_PORT=4270 E2E_API_COPY_PORTS=4121,4122 E2E_STOREFRONT_COPY_PORTS=4271,4272 \
E2E_GATEWAY_SIMULATOR_PORT=4746 E2E_DATABASE=saha_textile_mywork_e2e E2E_SEARCH_INDEX=products_mywork_e2e \
pnpm e2e:stack -- --two-copies
```

A worker's health port is fixed at 4001; a worker that finds it taken goes on without its health answers.

`E2E_DATABASE` names the database that the tests write their test data to through `e2e/database.ts`, and that `pnpm e2e:stack` seeds and starts its API on. Unset, it is `saha_textile_e2e`. Both refuse a name that does not end in `_e2e`, so a mistyped setting cannot reach the working database. The lock that keeps Home steady during a run (`e2e/home-lock.ts`) is named after the same database, so a second stack never waits for the first one. Without the setting, a second stack's tests would write to the shared `saha_textile_e2e` while its pages came from its own database.

`pnpm lint` type-checks the `e2e` folder through `pnpm check:e2e-types`. The folder resolves `mongoose` from the database adapter, so database rows are typed.

Test helpers read shared values from the application rather than copying them. For example, `e2e/support.ts` takes the cookie policy version from the storefront's cookie catalogue, so a policy change cannot silently break every test that accepts cookies.

The architecture is covered by further tests. A runtime-purity test compiles `packages/core-domain` and rejects imports outside its own modules and Node built-ins. Deployment hardening is tested by starting the real API and worker entry points.

### What each layer can show

Unit tests show rules and refusals. Provider popups, user-gesture limits, reload behaviour and multi-page social journeys need a real browser, and sometimes real provider accounts.

## Transaction test pattern

For every atomic workflow:

1. Start the Docker MongoDB replica set with `pnpm mongo:up`.
2. Seed isolated test data.
3. Inject a failure after each participating write.
4. Assert that every collection rolled back.
5. Run the success path and assert all records.
6. Repeat the request and assert the idempotent outcome.
7. Exercise concurrent requests.

## Test matrix by area

| Area          | Tests to have                                                                  |
| ------------- | ------------------------------------------------------------------------------ |
| Startup       | Config, proxy and client IP, CORS, headers, rate limits, safe errors, shutdown |
| Auth          | Cookies, CSRF, rotation and reuse, audience, password, PIN, OTP, revocation    |
| Catalogue     | Public visibility, admin writes, redirects                                     |
| Search        | Normalization, publication and removal, rebuild, outage behaviour              |
| Cart          | Guest ownership, merge, stock and status corrections                           |
| Checkout      | Quote version, idempotency, transaction, snapshots, stock and payment rollback |
| Providers     | Signature, timeout, retry, correlation, reconciliation, secret redaction       |
| Data          | Validators, indexes, migrations, backup and restore, TTL                       |
| Documentation | OpenAPI checks, operation completeness, portal validation                      |

## Manual runtime checks

1. Start the required local services.
2. Read `/openapi.json` to find routes.
3. Check liveness and readiness separately.
4. Exercise anonymous, customer A, customer B, staff and admin identities.
5. Test negative cases before the happy path.
6. Capture request ids and sanitized results.
7. Stop one dependency at a time and observe the behaviour.
8. Restore the dependency and confirm recovery.

## Definition of done

A backend capability is complete when:

- Architecture and ownership are correct.
- Security controls are enforced on the server.
- Contracts and response safety are explicit.
- Durable writes are atomic where required.
- Retry, idempotency and failure recovery are defined.
- Tests cover positive and negative cases.
- Health and telemetry can distinguish failure.
- OpenAPI and portal pages match the behaviour.

## Limitations

- CI runs lint, the script tests, type checks, the tests at 100% coverage against MongoDB, Redis and search (each test area only when its code changed), the production builds, the developer portal's build, the browser suite on those builds with the pages that can stay blank on a development server and every kind of PDF read back, the business flows with two of every part, the Layouts check (every layout file planned, each server's link settings through `nginx -t`), the shop's speed gate on pull requests only, and the Release Console's own job when it or the shared set-up changes. It does not deploy. [What CI runs](./testing-and-coverage.md#what-ci-runs) lists the jobs.
- Readiness does not check Spaces.
- The API exports structured logs, optional traces and the `/ops` counts. It has no metrics endpoint.
