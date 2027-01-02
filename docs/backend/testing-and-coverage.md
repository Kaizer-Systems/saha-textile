---
title: Testing and coverage
description: The test layers and where each lives, how pnpm coverage measures every workspace against the 100% floor, database tests and their test databases, the opt-in suites, race tests, browser tests on production builds, the speed gate and what CI runs.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
search_keywords: tests vitest unit coverage 100 floor COVERAGE_FLOOR pnpm coverage denominator database tests RUN_DB_IT test database saha_textile_it test login race tests two copies playwright e2e stack speed gate lighthouse pagespeed CI jobs pipeline local
source_of_truth:
    - package.json
    - turbo.json
    - scripts/coverage.mjs
    - scripts/test-report
    - scripts/secrets/test-login.mjs
    - scripts/test-support/race.mjs
    - scripts/speed-gate.mjs
    - scripts/speed-floor.mjs
    - scripts/psi-check.mjs
    - scripts/pipeline/stages.mjs
    - packages/adapters-db-mongo/vitest.config.mts
    - packages/adapters-db-mongo/test/test-database-guard.ts
    - apps/api/test/accuracy/boot.ts
    - playwright.config.ts
    - e2e/stack/run.mjs
    - e2e/stack/dev-servers.mjs
    - .github/workflows/ci.yml
    - .github/workflows/speed-nightly.yml
    - .github/workflows/speed-release.yml
    - .github/workflows/two-copies-nightly.yml
---

# Testing and coverage

Every workspace is tested with Vitest and held at 100% coverage. The API's and the adapters' database tests run on MongoDB databases of their own. The browser suite runs on production builds, once with one copy of every part and once with two. This page is the map of those layers: where a test goes, how to run it, how coverage is measured, and what CI runs on a pull request.

## The layers

| Layer               | Where                                                                                             | Runs with                                                      | Needs                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Unit and service    | `test/*.test.ts` in each package and in `apps/api`; `*.spec.ts` beside source in the Angular apps | `pnpm test`, or `vitest run` inside the workspace              | Nothing outside the process                                                                                   |
| Database            | The same folders, in files that open MongoDB                                                      | `RUN_DB_IT=1`, through the test login                          | The local replica set (`pnpm mongo:up`)                                                                       |
| Other opt-in suites | See [Opt-in suites](#opt-in-suites)                                                               | Their own `RUN_…_IT` switch                                    | Redis, Meilisearch or Chrome                                                                                  |
| Race tests          | Database tests that call one use case from several callers at once                                | With the database tests                                        | The replica set                                                                                               |
| API scenarios       | `apps/api/e2e`                                                                                    | `pnpm e2e:session-rotation` and the `e2e:*` scripts of the API | The built API and the replica set; the media scenarios also need Redis, a running worker and a storage bucket |
| Browser             | `e2e/*.spec.ts`, `e2e/two-copies/*.race.spec.ts`                                                  | `pnpm e2e:stack`                                               | Chrome, MongoDB, Redis, Meilisearch                                                                           |
| Speed               | `scripts/speed-gate.mjs`                                                                          | `pnpm e2e:stack -- --speed`                                    | The same stack                                                                                                |
| Scripts             | `scripts/**/*.test.mjs`                                                                           | `pnpm test:scripts` (Node's test runner)                       | Nothing                                                                                                       |
| Portal              | `scripts/validate-developer-portal.mjs`                                                           | `pnpm --filter @saha-textile/developer-portal validate`        | Git                                                                                                           |

[Readiness, observability, and verification](./readiness-testing-and-observability.md#test-layers) holds the test matrix by area, the transaction test pattern and the manual run-time checks. [Frontend quality and definition of done](../frontend/quality-and-definition-of-done.md) holds what to test in a screen and the light and dark mode checks.

## Unit tests

```bash
pnpm test                                   # every workspace, through Turborepo
pnpm --filter @saha-textile/api test        # one workspace
pnpm --filter @saha-textile/api exec vitest run test/cash.test.ts   # one file
```

- **Where a test goes.** A package and the API keep tests in `test/`, named `<subject>.test.ts`. The storefront, the admin and the Release Console keep `<file>.spec.ts` beside the file it tests. Nothing that is a test or a helper goes under the storefront's `src/server/middleware` or `src/server/routes`: Nitro registers every file there as a request handler.
- **Built packages.** A workspace's tests read the other workspaces from their built output. `pnpm test` builds them first (`test` depends on `^build` in `turbo.json`); before running Vitest directly in a fresh checkout, run `pnpm turbo run build --filter="./packages/*"`.
- **The build cache.** Every working copy on a computer shares one Turborepo cache. A cached build keeps `dist/` and the compiler's own record of it (`*.tsbuildinfo`) together, both listed under `outputs` in `turbo.json`. Without the record, a copy that went back to older code and then forward again kept old files in `dist/`, and the cache handed them to the other copies.
- **What a unit test covers.** Core rules are tested with plain values and in-memory ports. An API service is tested with its ports replaced by in-memory implementations, so a refusal, a permission and a posting are each asserted without a database. An adapter is tested against its provider's client replaced at the boundary.
- **Nothing answers from outside.** A test gives every gateway and search server its component or service reaches for. One left real asks the address of the local API: on a developer's machine the running API answers and hides the gap, and in CI nothing does, so the test waits until its time is over. The admin's test set-up (`apps/admin/src/test-setup.ts`) ends such a request at once, as with no network: a spec that needs an answer gives one.
- **The day.** A test that expects a day, a month or a year sets its own clock (`vi.useFakeTimers` with `setSystemTime`) or works the day out from today in India (`todayInIndia` of `@saha-textile/core-domain/days`). It holds on every day, the first of January and of April included, and while the computer's clock still shows the day before India's.
- **Time.** A test in the admin, the API and the Mongo adapter may take 15 seconds (`testTimeout` in their Vitest settings), because CI runs them with coverage on a few shared cores.
- **Names.** `mock`, `fake`, `dummy` and `stub` are fine inside tests and test helpers and nowhere else ([Engineering standards](../governance/engineering-standards.md#names)).

## Coverage

Every workspace must reach 100% of statements, branches, functions and lines, and its tests must pass. The floor is `COVERAGE_FLOOR` in `scripts/coverage.mjs`. A percentage is rounded down, so one missed statement anywhere fails its workspace.

```bash
pnpm coverage                      # every workspace
pnpm coverage -- api contracts     # only those
pnpm coverage -- --area=shop       # one of CI's test areas
```

The names are the keys of `WORKSPACES` in `scripts/test-report/areas.mjs`: `storefront`, `admin`, `api`, `release-console`, `release-console-api`, `release-console-agent`, `server-scaler`, `portal-service`, `core-domain`, `contracts`, `http-transport`, `email-templates`, `gateway-simulator`, `release-console-contracts` and every `adapters-*` package. An unknown name stops the run. `--tests` makes the command fail for failing tests only; CI uses it and judges the floor in a step of its own.

### What a run does

For each workspace, `scripts/coverage.mjs`:

1. Runs `vitest run` with V8 coverage over `src/**`, leaving out `*.d.ts` and `*.spec.ts`.
2. **For an Angular app**, first writes a temporary spec, `src/zz-denominator.spec.ts`, that imports every source file, and deletes it afterwards. Vitest leaves out a file no spec imports, so without it an untested file would not count and the figure would read high. Specs, type declarations, test set-up, the `main` entry points, server code, the service worker and `interfaces/` are not imported. A file Vitest cannot parse fails the run, so the count cannot shrink quietly.
3. **For the admin**, makes the generated dark stylesheet (`pnpm run styles`) when it is missing, because one spec reads it.
4. **For `api` and `adapters-db-mongo`**, sets `RUN_DB_IT=1` and points the run at the test database `saha_textile_it` with the test login, so their database tests run and count.
5. Prints one line per workspace, `PASS` or `FAIL` with the four percentages, then every file below 100% with the numbers of its missed lines.
6. Writes `coverage/<workspace>/coverage-summary.json`, `coverage-final.json` and `tests.json` (each test's outcome), and `coverage/meta.json` describing the run. The Release Console's Coverage screen reads these; CI puts its areas' reports together and keeps them as the `coverage` artifact for 90 days.

A workspace fails when its tests fail, when a source file was dropped from the count, when nothing was measured, or when any metric is below the floor. The command exits 1 when any workspace fails.

### The rule for a change

Whatever a change adds or edits is covered fully in the same change.

1. Run `pnpm coverage -- <workspace>` for every workspace the change touched.
2. Check that none of the changed files appears in the list of files with missed lines.
3. Cover a missed line with a test. Never exclude a file and never add an `istanbul`, `v8` or `c8` ignore comment: a branch that can never run is restructured so that it is gone.

### The test areas in CI

CI runs the unit tests as one job for each area of the code, side by side. The first job, **What changed**, compares the change with its base (`scripts/test-report/changed-areas.mjs`); the job of an area whose code did not change is skipped.

| Job                                   | Workspaces                                                                                                    | Services                    |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Shop tests                            | `storefront`                                                                                                  | None                        |
| Admin tests                           | `admin`                                                                                                       | None                        |
| API, worker, Redis and search tests   | `api` (which holds the worker), every `adapters-*` but the database's, `email-templates`, `gateway-simulator` | MongoDB, Redis, Meilisearch |
| Database tests                        | `adapters-db-mongo`                                                                                           | MongoDB                     |
| Release Console tests                 | `release-console`, `release-console-api`, `release-console-agent`, `release-console-contracts`                | None                        |
| Shared rules and small services tests | `core-domain`, `contracts`, `http-transport`, `server-scaler`, `portal-service`                               | None                        |

An area's code is more than its own folders, so that a skipped test is one the change cannot break:

- **The shared packages it is built from**, read from the `package.json` files. A change to `core-domain` or `contracts` tests every area but the Release Console, which reads only the day rules of `core-domain`. A change to `adapters-db-mongo` tests the API too.
- **Files elsewhere that its code or tests read**, listed as `reads` in `scripts/test-report/areas.mjs`. A script test fails when a file is read and not listed.
- **The shared set-up**: the lock file, the root `package.json`, the TypeScript, Turborepo and Node settings, the coverage scripts and `ci.yml`. A change to one of these runs every area.

A run whose base cannot be read (started by hand, or a branch's first push) runs every area. A pull request is compared with the branch it goes into, so a long one runs every area it has touched since it was opened, on each push.

Each area's job has two steps that can fail, so the red one says which it is: **Tests** for a failing test, **Every line is tested (100%)** for a missed line. The last job, **Tests at 100% coverage**, answers for all of them: it passes when every area passed or was skipped.

## Database tests

A database test runs a repository, a use case or the whole API against a real MongoDB replica set, because transactions, unique indexes and conditional writes cannot be shown with an in-memory port.

| Fact                | Detail                                                                                                                                                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The switch          | `RUN_DB_IT=1`. Without it a database suite is skipped (`describe.runIf` or `describe.skipIf`), so `pnpm test` passes on a machine with no MongoDB                                                                                            |
| The server          | The local Docker replica set: `pnpm mongo:up` (`pnpm mongo:status`, `pnpm mongo:down`)                                                                                                                                                       |
| Test database names | A name ending in `_it`, `_e2e` or `_test`. The shared one is `saha_textile_it`; a suite that needs its own names it, such as `saha_textile_it_purchasing_flow` or `saha_textile_it_refund_races`                                             |
| The guard           | `packages/adapters-db-mongo/test/test-database-guard.ts` is loaded before every test file and refuses `RUN_DB_IT=1` on any other name, so a run can never open the working database                                                          |
| The test login      | A MongoDB login that exists only on a developer's machine, made by `pnpm secrets:setup-local`. It may read, write and drop any database there; the adapter refuses it on a database that is not a test database. CI's MongoDB takes no login |
| One file at a time  | With `RUN_DB_IT=1` the Mongo adapter's files run one after another (`fileParallelism` off in its `vitest.config.mts`), because they share one database and fixed keys; hooks get 30 seconds                                                  |

Run a database suite through the test login, which sets `MONGODB_URI`, `MONGODB_DB_NAME` and `RUN_DB_IT=1` for that command only:

```bash
node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo test
node scripts/secrets/test-login.mjs run saha_textile_it -- pnpm --filter @saha-textile/api exec vitest run test/purchasing-flow.test.ts
```

Rules for writing one:

- **A database of its own for anything that reads a whole collection.** Other files write to the shared test database at the same time. A file with its own database connects with `connectMongo({ dbName, autoIndex: false })` and builds only the indexes it uses with `Model.syncIndexes()`; building every model's indexes on a fresh database queues far more index builds than MongoDB runs at once, and other files then time out in their hooks.
- **Otherwise filter to the file's own records**, by ids the test makes.
- **Follow the transaction pattern** for an atomic workflow: a failure injected after each write, every collection rolled back, the success path, the repeated request, then concurrent requests ([Transaction test pattern](./readiness-testing-and-observability.md#transaction-test-pattern)).

### Accuracy suites

`apps/api/test/accuracy*.test.ts` run the whole API, composed as in production, on a test database of their own, with nothing listening on a port: the services are called as the controllers call them. Each suite takes a company through a year of business and checks the books it leaves. The helper `bootOn()` in `apps/api/test/accuracy/boot.ts` **empties its database first**, so give it only a database made for it:

```bash
node scripts/secrets/test-login.mjs run saha_textile_accuracy_kr_test -- pnpm --filter @saha-textile/api test -- accuracy
```

## Opt-in suites

These need a service that a plain `pnpm test` does not start, and are skipped without their switch.

| Switch                   | Suite                                                                                                                                                           | Needs                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `RUN_DB_IT=1`            | Every database test of `apps/api` and `packages/adapters-db-mongo`                                                                                              | The replica set and a test database                                           |
| `RUN_REDIS_IT=1`         | `shared-limit-redis.test.ts` and `request-limit.test.ts` in the API; `bullmq-media-queue.test.ts`                                                               | Redis (`pnpm redis:up`, with `REDIS_PASSWORD`); database 15 is the tests' own |
| `RUN_SEARCH_IT=1`        | `listing-parity.test.ts`: the same catalogue through the search engine and MongoDB gives one page                                                               | `MEILISEARCH_HOST` and `MEILISEARCH_API_KEY`                                  |
| `RUN_SEARCH_COPIES_IT=1` | `search-copies-two-servers.test.ts`: two search servers kept in step                                                                                            | `MEILISEARCH_HOSTS` naming two servers with one key                           |
| `RUN_PDF_IT=1`           | `prints-say-their-words.test.ts` in the API: every kind of print from a real browser, its words read back out of the file; `chromium-document-renderer.test.ts` | Chrome (`PDF_CHROMIUM_CHANNEL=chrome`)                                        |

## Race tests

Code that must act once however many copies run is tested by calling it from several callers at the same moment. `scripts/test-support/race.mjs` gives `raceAtOnce`, `expectOneWinner` and `expectOnce`; a race test makes each caller its own service instance on one test database and asserts one winner and one effect. Claims, leases and "once per" rules are tested this way. [Any number of copies](../maintenance/any-number-of-copies.md#race-tests-per-claim) documents the helper, and [Many copies of the API](./many-copies.md#testing) lists the API's own suites.

## Browser tests

The Playwright suite drives the installed Chrome against a running shop and admin.

```bash
pnpm e2e:stack                                         # build, seed, start everything, test, stop
pnpm e2e:stack -- e2e/cart.spec.ts --project=desktop   # one file, one project
pnpm e2e:stack -- --keep                               # leave the stack running afterwards
pnpm e2e:stack -- --serve                              # start the stack and wait; no tests
pnpm e2e:stack -- --slow-pages=3                       # every page's CPU slowed three times, as on a busy CI runner
pnpm e2e                                               # the suite alone, against servers already running
```

`pnpm e2e:stack` (`e2e/stack/run.mjs`) builds the three apps for production, empties and seeds the database `saha_textile_e2e`, makes a throwaway administrator, fills the search index `products_e2e`, runs the release steps a deployment runs, starts the API, one worker, the shop behind a TLS front and the admin, runs the suite and stops everything. It never touches the working database: `E2E_DATABASE` and `E2E_SEARCH_INDEX` may name another database and index, which must end in `_e2e`. Messages go to the console provider and one-time codes use the stack's fixed code.

| Project               | Runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `desktop`, `phone`    | Every shop spec at laptop and phone size. A test tagged `@desktop-only` or `@phone-only` runs in one                                                                                                                                                                                                                                                                                                                                                                                                    |
| `admin-setup`         | Signs the test administrator in once and saves the session                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `admin`               | Files named `*admin.spec.ts`, with that session                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `admin-shop-details`  | The shop-details spec, after the other admin specs, because it empties the shop's details                                                                                                                                                                                                                                                                                                                                                                                                               |
| `admin-many-products` | An attribute renamed on one product more than follow it in one step, until the shop shows the new name on the last, which the running worker writes; after the other admin specs, because its products fill the first pages of the product list                                                                                                                                                                                                                                                         |
| `admin-tax-invoices`  | The order specs that pack on the screens and the one that switches Tax invoices off, one file at a time, after `admin`, `admin-shop-details` and `admin-many-products`                                                                                                                                                                                                                                                                                                                                  |
| `admin-money-screens` | The payroll, cash, transfer, purchase return, credit note, GST return and payout screens, the payments to suppliers with TDS, and what suppliers are owed and customers owe (opening balances, advances, set-offs, small suppliers), after `admin-tax-invoices`, because it dates the books from last month and switches payroll on. The spec that changes the numbers of Settings › Date rules runs here too: every page follows them at once. So does the one that renames the company and a supplier |
| `admin-visual`        | The light and dark comparison, after everything else, when no test is changing data                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `races`               | `e2e/two-copies/*.race.spec.ts`, only with two copies                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

The run has no retries and four workers; a failing test keeps its trace and a screenshot under `node_modules/.cache/playwright`.

The projects in `playwright.config.ts` run in an order, because some specs change what the whole shop does: the shop on desktop and phone with the administrator's sign-in, then the admin, then Shop details and the attribute on many products, the tax invoices, the money screens and last the admin's pictures. `dependencies` gives that order, and Playwright by itself leaves out every project behind one with a failure. A whole run therefore starts Playwright once for each step: every step runs whatever the one before it said, one red step makes the run red, and the last lines name the red ones. Only when the administrator could not sign in do the admin's steps not run. Each later step keeps its traces in a folder of its own beside the first one's. With a spec, a project or a flag named, Playwright runs once with what was named.

The admin's cases share one sign-in: `e2e/admin.setup.ts` saves the session, and each case starts its browser from it. An admin access token lasts 15 minutes (`JWT_ACCESS_TTL`) and a refresh token works once, so a shared session cannot be refreshed: the second case to try hands in a used token, and the API ends the session. `e2e/admin-session.ts` (`globalSetup` in `playwright.config.ts`) therefore signs in again when half of the token's life is over and puts the new session in the saved one's place.

After a whole run, the specs that pay at a gateway run once more in a **gateway round**: the API restarts on the gateways' test settings and the gateway simulator (`packages/gateway-simulator`) plays CCAvenue and PayPal. A spec whose every case pays, such as `e2e/pay-at-gateway.admin.spec.ts` (the last piece kept for the shopper who pressed Pay, and what a refused Pay says), is listed in that round alone. The steps such specs share, from a shopper's own browser to the payment page's button, are in `e2e/test-gateway.ts`. [Readiness, observability, and verification](./readiness-testing-and-observability.md#test-layers) lists the settings for the stack's addresses and how to run a second stack on its own ports beside local servers.

**A case that fails only on CI.** CI's runners share a few slow cores, so a page there takes several times as long to run its scripts, and a race the suite never loses on a fast computer is lost there now and then. `--slow-pages=<rate>` slows the CPU of every page Chrome opens by that rate through the DevTools protocol (`e2e/stack/slow-pages.mjs`, loaded into Playwright's processes only; the stack's servers keep their own speed). It goes with any other flag and with spec paths, so one case can be repeated under it: `pnpm e2e:stack -- --slow-pages=3 e2e/consent.spec.ts --project=desktop --repeat-each=20`. With `E2E_STACK_LOGS` naming a folder, each part of the stack (the API or each copy, the workers, the storefront, the fronts, the admin) also writes what it prints to its own file there; without it that output is thrown away.

### Two of every part

`pnpm e2e:stack -- --two-copies` runs the same suite with two copies of the API, the storefront and the worker behind round-robin fronts and every timed job 60 times as often, then the races between the API copies and `scripts/assert-no-duplicates.mjs`, which fails when the database shows anything done twice. A nightly run adds a drill that kills and restarts copies during the suite, and a second job runs the production images on three stand-in servers. [Any number of copies](../maintenance/any-number-of-copies.md#two-of-every-part-in-ci) owns the detail.

## The speed gate

`scripts/speed-gate.mjs` runs Lighthouse on the shop's Home, in English and Bengali, on the production builds of the e2e stack, and compares the median of the runs with the floor in `scripts/speed-floor.mjs`:

| Measure                            | Floor |
| ---------------------------------- | ----- |
| Performance                        | 97    |
| Accessibility, Best Practices, SEO | 100   |
| Cumulative layout shift            | 0     |

```bash
pnpm e2e:stack -- --speed                          # the gate on a fresh stack
node scripts/speed-gate.mjs https://localhost:4200 # against a shop already running
```

| Setting                                                  | Effect                                                                                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `--enforce`, or `SPEED_GATE_ENFORCE=true` with the stack | A score below the floor exits 1. Without it the gate reports only                                                   |
| `SPEED_GATE_RUNS`                                        | Runs per row, compared by median (default 3)                                                                        |
| `SPEED_GATE_PAGES`                                       | Other pages, as `label=path;label=path` (default the English and Bengali Home)                                      |
| `SPEED_GATE_LAYOUTS=1`                                   | Home with each Page Builder template and a stress layout, each made live in turn                                    |
| `SPEED_GATE_LAYOUT_CASES`                                | Only the named layouts, such as `current,stress`                                                                    |
| `SPEED_GATE_PART`, `SPEED_GATE_PARTS`                    | One share of the layouts, for parallel jobs                                                                         |
| `SPEED_GATE_FULL=1`                                      | The full table: ten screen sizes from a 360 px phone to a 3840 px screen, upright and on their side, light and dark |

By default a row is a 390 × 844 phone and a 1440 × 900 computer in light mode. Lighthouse sometimes stops without a report; a stopped run is tried again and never counts as a score, and three in a row fail the gate.

Three workflows use it:

- **On every pull request** (`speed` in `ci.yml`): the layouts split over seven parallel jobs. It fails the pull request only while the repository variable `SPEED_GATE_ENFORCE` is `true`.
- **Every night** (`speed-nightly.yml`): the full size table on Home as seeded and on the stress layout, one run each, report only.
- **Before a release** (`speed-release.yml`, started by hand): `scripts/psi-check.mjs` asks Google's PageSpeed Insights about the addresses given, on the real domain, with the same floor.

## Script tests

`pnpm test:scripts` runs the `*.test.mjs` files beside the repository's own scripts with `node --test`: the secrets renderer, the deploy and layout planners, the server scripts, the guards themselves and the test helpers. They use made-up values only. One of them, `scripts/pipeline/stages.test.mjs`, fails when the commands listed for a local run and the commands CI runs drift apart.

## What CI runs

`.github/workflows/ci.yml` runs on every pull request to `main`, `dev` or `staging` and on every push to `main` or `dev`; the image build for `staging` calls it first. A newer push to the same branch cancels the run in progress.

| Job                                   | Command                                                                                                                                                                                                         | Fails when                                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Lint & Typecheck                      | `pnpm lint:shop`, `pnpm test:scripts`, `pnpm typecheck:shop`                                                                                                                                                    | A guard, ESLint, a script test or a type fails                                                              |
| The test areas (six jobs)             | `pnpm coverage -- --area=<area> --tests`, then `node scripts/test-report/floor.mjs`; only the areas whose code changed                                                                                          | A test fails, or a workspace is below the floor                                                             |
| Tests at 100% coverage                | `node scripts/test-report/join-areas.mjs`, after the six                                                                                                                                                        | An area's job did not pass and was not skipped                                                              |
| Production builds                     | `pnpm build:product-apps`                                                                                                                                                                                       | The storefront, the admin or the API does not build                                                         |
| Developer portal                      | `node scripts/portal/build-site.mjs`, on the whole git history                                                                                                                                                  | A page is stale or breaks a rule of the validator, or a part of the portal does not build                   |
| Browser tests on production builds    | `pnpm e2e:stack`, with MongoDB, Redis, Meilisearch and a local S3 stand-in; then `node e2e/stack/dev-servers.mjs`; then the PDF suites (`chromium-document-renderer.test.ts`, `prints-say-their-words.test.ts`) | A browser test fails, a page stays blank on a development server, or a PDF lacks a word that is on its page |
| Business flows with two of every part | `pnpm e2e:stack -- --two-copies`, then the two-server search test                                                                                                                                               | A test, a race or a duplicate check fails                                                                   |
| Speed gate (seven parts)              | `pnpm e2e:stack -- --speed`, on pull requests                                                                                                                                                                   | A score is below the floor while enforcement is on                                                          |
| Release Console                       | `pnpm check:console`, only when the console or shared set-up changed                                                                                                                                            | Its lint, types, tests or build fail                                                                        |
| Layouts                               | `node scripts/deploy/layout-check.mjs plans` and `links`                                                                                                                                                        | A layout file does not plan cleanly, or a server-to-server link fails `nginx -t`                            |

CI does not deploy. [Engineering standards](../governance/engineering-standards.md#the-lint-guards-one-by-one) explains each guard of the first job, and [GitHub workflows](../reference/workflows.md) lists every workflow with what starts it.

### The same checks on a developer's machine

`pnpm pipeline:local` runs the stages a change goes through on GitHub, in order, and stops at the first that fails. Its first stage is the CI jobs' own commands (`scripts/pipeline/stages.mjs`); the later stages prove a deploy, a rollback, a backup and a restore on throwaway values, build the images and run them on the full local stack. `-- --only checks` runs the first stage alone, and `-- --from <stage>` starts at a later one.

## Before a pull request

1. `pnpm lint`
2. `pnpm typecheck`
3. `pnpm coverage -- <each workspace you touched>`; none of your files has a missed line.
4. `pnpm e2e:stack -- <the specs your change touches>`, and `pnpm e2e:stack -- --two-copies` for anything that sends, posts, charges, imports or runs on a timer.
5. `node e2e/stack/dev-servers.mjs` after a change to an app's modules or their imports, once the packages both apps read are built.
6. The PDF suites ([Opt-in suites](#opt-in-suites)) after a change to a paper that prints, to its fonts or to the PDF renderer.
7. `pnpm --filter @saha-textile/developer-portal validate` when a portal page or one of its sources changed.

The browser suite walks production builds, and a unit test loads one file at a time, so neither sees two modules that import each other: the build orders them, while the development server sends each one as the browser asks for it, and the page can stay blank. The same goes for a value taken from the roots of `contracts` or `core-domain`, which the build bundles and the development server sends as it is. `e2e/stack/dev-servers.mjs` starts each app's development server on a port of its own (4301 for the admin, 4201 for the shop; `E2E_DEV_ADMIN_PORT` and `E2E_DEV_SHOP_PORT` name others) and opens, in Chrome:

- the admin's sign-in page and, signed in, each page that takes such a value: orders, users, roles, notification templates, settlements, statement import, the currency exchange and payroll;
- the shop's home page, a Page Builder preview link that is live, the same link once it has ended, and the home page again.

It fails on an error the page did not catch, an empty page, a shop page the browser never took over, or an ended preview link that is not a plain `404` or that stops the shop's server. It needs no database and no API: the script itself answers who is signed in and what the preview link holds (`E2E_DEV_API_PORT`, 4109).

## Limitations

- The Redis and search suites run in the API area's job, which starts both services, and the PDF suites in the browser job, on the runner's own Chrome. A plain `pnpm coverage` on a developer's machine leaves all of them out. The Chromium of the server's image is not the runner's: a sign that only the image's own fonts lack is caught by `prints-have-their-fonts.test.ts`, which needs no browser.
- The speed gate reports without failing a pull request until the repository variable `SPEED_GATE_ENFORCE` is set to `true`.
- Sign-in through a social provider and a payment at a real gateway are not in the automated suite: a provider's own pages need a real account. The gateway simulator stands in for the gateways.
