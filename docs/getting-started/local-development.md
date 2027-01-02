---
title: Local development
description: Local setup checklist for the monorepo and developer portal.
search_keywords: 'mongo rs0 config.json env docker setup pnpm mongo:up check:naming replica set'
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - package.json
    - pnpm-workspace.yaml
    - docker/mongo/docker-compose.yml
    - scripts/mongo-up.sh
    - scripts/secrets/test-login.mjs
    - scripts/pipeline/local.mjs
    - scripts/pipeline/stages.mjs
    - scripts/secrets/release.mjs
    - scripts/secrets/cli.mjs
    - scripts/secrets/pull.mjs
    - scripts/secrets/local-setup.mjs
    - apps/api/src/release-steps.ts
    - e2e/database.ts
    - e2e/stack/run.mjs
    - playwright.config.ts
    - apps/api/src/reset-local-customer.ts
    - apps/api/src/set-local-test-credentials.ts
    - apps/api/src/invite-local-admin.ts
    - apps/api/src/seed-local-auth-accounts.ts
    - apps/api/src/seed-local-catalog-photos.ts
    - apps/api/src/worker.ts
    - apps/api/.env.example
    - apps/portal-service/logins.mjs
    - scripts/portal/mac-door.mjs
    - scripts/serve-developer-portal-persistent.mjs
    - scripts/portal/build-site.mjs
    - apps/portal-service/mac.mjs
    - apps/storefront/public/config.example.json
---

# Local development

This page explains how to set up and run the Saha Textile monorepo on a developer machine. You need Node 24, pnpm and Docker Desktop.

## Ports

| Service                             | Address                  |
| ----------------------------------- | ------------------------ |
| API (`pnpm dev`, NestJS watch mode) | `https://localhost:4000` |
| Storefront (`pnpm dev:storefront`)  | `https://localhost:4200` |
| Admin (`pnpm dev:admin`)            | `https://localhost:4300` |
| Persistent developer portal         | `http://127.0.0.1:3457`  |
| MongoDB replica set                 | `127.0.0.1:27017`        |
| Meilisearch                         | `127.0.0.1:7700`         |

The storefront and admin serve TLS from the certificates that `pnpm setup:local-https` issues from a machine-local mkcert authority. When the certificates are missing they fall back to HTTP. The production-build servers (`pnpm start:storefront`, `pnpm start:admin`) keep the same ports. `pnpm e2e:stack` serves its own production build of the storefront on port 4210. With `-- --two-copies` it also starts two API copies (ports 4101 and 4102, behind 4000) and two storefront copies (4211 and 4212, behind 4210). The media worker answers health checks on port 4001; a second worker on the same machine runs without them.

## Repository commands

Use pnpm from the repository root.

```bash
pnpm install
pnpm turbo run lint typecheck test
```

`pnpm lint` runs the repository guards before package linting:

| Guard                       | What it rejects                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------ |
| `check:nitro-handlers`      | A file in the storefront's server routes or middleware that is not a handler                           |
| `check:naming`              | Identifiers and text that use the brand name in shortened form                                         |
| `check:account-naming`      | Customer and operator naming mix-ups                                                                   |
| `check:browser-auth`        | Browser tokens, bearer headers, browser session storage, cross-audience calls                          |
| `check:i18n-parity`         | Translation keys missing from a locale file                                                            |
| `check:route-contracts`     | Unnamed controller-local request shapes and unstable operation identifiers                             |
| `check:route-authorization` | Admin routes without a declared permission                                                             |
| `check:route-inventory`     | A route inventory page that differs from the controllers                                               |
| `check:permission-registry` | Permission codes outside the registry                                                                  |
| `check:icon-titles`         | An icon-only admin action without a translated hover name                                              |
| `check:law-values`          | A new State code, date, rate or money limit written into shipping source                               |
| `check:single-copy`         | Code that is only right while one copy of a part runs                                                  |
| `check:release-steps`       | Data migrations out of id order, repeated, or missing from the Release steps page                      |
| `check:query-fields`        | A database query that filters on a field its model's schema does not declare                           |
| `check:steps-read-inside`   | A transaction that reads or saves outside itself, with no reason written down                          |
| `check:saves-whole`         | An operation that saves in several places, each by itself, with no reason written down                 |
| `check:refusal-words`       | A refusal of the API, or a request check, said as an English sentence, or with no words for its screen |
| `check:date-boxes`          | A browser date, month or time box, which takes typing; a form's box that only its template greys       |
| `check:day-rules`           | A day a writing route takes, with no date rule or refusal that holds it and no reason written down     |
| `check:adds-once`           | A route that adds something and would add it twice when Save is pressed twice                          |
| `check:forms-carry-copy`    | A save that writes over a record and doesn't say which copy of it the form was made from               |
| `check:days`                | A day, a month or an hour read by another clock than India's                                           |
| `check:infisical-names`     | API settings that differ from the Infisical name inventory                                             |
| `check:e2e-types`           | Type errors in the Playwright specs and their helpers                                                  |

Each script documents its allow marker or allowlist file for deliberate exceptions. Run the root lint command before you finish a change.

`pnpm typecheck` compiles the storefront's and the admin's code with `ngc` and then their test files with `tsconfig.spec.json`, so a test whose types disagree with the code fails the check even though Vitest, which strips types, still runs it.

A page of the shop or the admin takes only types from `@saha-textile/contracts` and `@saha-textile/core-domain`. Both packages are built as CommonJS, which a browser can't load. A value comes from an entry that is also built as ES modules: `@saha-textile/contracts/values` for lists and limits, and `@saha-textile/core-domain/purchasing`, `/access`, `/order-rules` and the other entries in that package's `exports` for rules. The admin's `storefront-setting.spec.ts` fails when a page imports a value from either package's root.

## Other commands

| Command                                                                                                      | What it does                                            |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| `pnpm dev:storefront`, `pnpm dev:admin`                                                                      | Start one app with hot reload                           |
| `pnpm start:storefront`, `pnpm start:admin`                                                                  | Serve one app's production build                        |
| `pnpm format:check`                                                                                          | Check formatting without changing files                 |
| `pnpm docs:routes`                                                                                           | Rewrite the API route inventory page from the code      |
| `pnpm check:account-naming`, `pnpm check:route-authorization`                                                | Run one repository guard (both also run in `pnpm lint`) |
| `pnpm e2e`                                                                                                   | Run the Playwright suite against a running shop         |
| `pnpm e2e:session-rotation`                                                                                  | Run the session rotation end-to-end suite               |
| `pnpm e2e:stack`                                                                                             | Build, seed a throwaway database, serve and test        |
| `pnpm e2e:stack -- --two-copies`                                                                             | The same with two of every app part, then the races     |
| `node e2e/stack/dev-servers.mjs`                                                                             | Open both apps on development servers of their own      |
| `pnpm split-server:proof`                                                                                    | Run the production images on three stand-in servers     |
| `pnpm report:single-copy`                                                                                    | List every single-copy finding without failing          |
| `pnpm local:refresh`                                                                                         | Run the release steps on this machine (below)           |
| `pnpm secrets:status`, `pnpm secrets:pull`, `pnpm secrets:setup-local`                                       | Read, pull and prepare settings through Infisical       |
| `pnpm stack:status`, `pnpm stack:logs`, `pnpm stack:down`                                                    | Inspect or stop the full local stack                    |
| `pnpm redis:down`                                                                                            | Stop local Redis                                        |
| `pnpm auth:set-local-credentials`                                                                            | Set local test credentials                              |
| `pnpm mongo:reconcile-indexes`                                                                               | Bring database indexes in line with the models          |
| `pnpm mongo:split-admin-users`, `pnpm mongo:rename-admin-user-permissions`, `pnpm mongo:extract-credentials` | One-off data migrations                                 |

## Refresh a local database after a pull

`pnpm local:refresh` runs the same release steps a deploy runs before the apps switch, against the database in `apps/api/.env`. In order, it:

1. seeds the system roles and permissions;
2. reconciles the database indexes with the models;
3. runs the pending data migrations;
4. builds the one-gift-card-per-order-line key and sets coupon use counts back to their use rows;
5. lists orders whose refunds do not tie with their payments;
6. builds the one-tax-invoice-per-order-line key, and lists orders under way that have no place to go from or hold pieces that were never on a stock-out note;
7. says how much opening stock still stands on the day it was keyed, and with `-- --opening-stock-day` moves it to the day before the books start;
8. installs new law rule sets and templates;
9. refreshes the search index.

[Release steps](/deployment/release-steps) describes each step. A step with nothing to do reports that and is skipped. The command stops at the first step that fails. The run holds the `release` lease on the database from its first step to its last, so a second run started meanwhile stops at once and names the holder. Run it after you pull changes that add a model, an index, a migration or a role. Add `-- --without-search` when no Meilisearch is running, and `-- --json` for machine-readable output.

## The local pipeline

`pnpm pipeline:local` walks a change through the same stages it goes through on GitHub, and ends with the result running on the full local stack with the local Infisical project's real values.

| Stage     | What it does                                                                                                                                                                                                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checks`  | The CI jobs' commands, in order (`scripts/pipeline/stages.mjs`). A test in `pnpm test:scripts` fails when this list and the workflows drift apart.                                                                                                                                    |
| `proof`   | `pnpm production:proof`: deploy, rollback, backup and restore on throwaway values, then its stack is removed.                                                                                                                                                                         |
| `images`  | The four images, built from the last commit as GitHub builds them, tagged `sha-<commit>` and `tree-<tree>` and pinned by digest in a registry on the machine (port 5056). Uncommitted changes are not in them; the stage says how many there are.                                     |
| `release` | A full release folder from the local project's real values (`scripts/secrets/release.mjs`), laid out like a droplet's, then the droplet's own `deploy.sh --check-only` on it. The folder describes the full stack: its hosts and port, its services and the proxy header it forwards. |
| `deploy`  | `pnpm stack:env`, then the full stack runs exactly those image digests.                                                                                                                                                                                                               |
| `record`  | Readiness and both `config.json` files checked through the stack's edge, and one line in `.local-release/runs.log`.                                                                                                                                                                   |

```bash
pnpm pipeline:local
pnpm pipeline:local -- --from images
pnpm pipeline:local -- --only release
pnpm pipeline:local -- --branch <name>
pnpm pipeline:local -- --json
```

- Every run starts with a pull: it fetches GitHub and moves the branch forward when GitHub's copy is ahead. It never merges, and stops when both sides have commits of their own.
- `--branch` builds another branch than the one checked out, without switching the folder.
- One run goes at a time.
- The release stage stops on any setting a release needs that the local project leaves blank, such as `MSG91_AUTH_KEY`, and on any address whose URL and host forms disagree. Anything filled in the local project's `/deployment` folder must agree with the stack's addresses.
- The `checks` stage builds the apps inside the folder it runs in, so run it where no server is using those builds. Another branch is checked in a clean copy of its last commit instead.
- `.local-release/` (gitignored) keeps the newest three release folders, the image list and the run log. Every message names settings and stages, never a value.

## Environment and services

### API environment file

The real `.env` is gitignored. Its values come from the `saha-textile-local` Infisical project, folder `/api`. Install the Infisical CLI, sign in once, then write the file:

```bash
brew install infisical/get-cli/infisical
infisical login
pnpm secrets:pull
```

`pnpm dev` refreshes the file the same way before it starts. When Infisical cannot be reached, the CLI's copy from its last successful read is used; when the CLI is missing or signed out, the existing file is used as it is.

- **Personal changes** go in `apps/api/.env.overrides` (gitignored), laid on top after each refresh. A line with an empty value, such as `CSRF_SECRET=`, removes that setting.
- **The previous file** is kept as `apps/api/.env.previous` after each refresh.
- **A hand-written file** is never replaced silently. `pnpm secrets:pull --dry-run` lists the setting names that would be added, removed or changed. When the file has settings that the local project leaves blank, the pull stops and names them; `pnpm secrets:pull --replace` switches anyway and keeps the old file as `apps/api/.env.before-infisical`.
- **Names only:** every `secrets:*` command prints setting names and counts, never a value. `pnpm secrets:status` shows which names are still blank in each project (`local`, `development`, `staging` or `production`; pass one name to see one project).

Without access to the Infisical project, copy the template and fill it by hand instead: `cp apps/api/.env.example apps/api/.env`.

Local defaults target the Docker MongoDB replica set below, `console` notifications (no real sends), and CORS for the storefront (`:4200`), admin (`:4300`), and persistent developer portal (`127.0.0.1:3457` / `localhost:3457`) so approved Scalar Test Requests can reach the local API.

### Local logins for MongoDB, Redis and search

The machine's own MongoDB, Redis and search server use real logins, in the same shape as a droplet's. `pnpm secrets:setup-local` makes them once:

- It fills every blank service setting in `apps/api/.env` with a strong random value (`MONGODB_USERNAME` and `MONGODB_PASSWORD`, `REDIS_PASSWORD`, `CSRF_SECRET` and similar), plus the local settings `REDIS_HOST`, `REDIS_PORT`, `DEPLOY_ENV=local` and `COOKIE_SECURE=true`. `MAILBOX_TOKEN_KEY` and `ADMIN_APP_URL` go in only together with the three `GOOGLE_MAIL_*` settings. A setting that already has a value is never changed, and the file as it was before the first run is kept as `apps/api/.env.before-local-setup`.
- It writes the gitignored `docker/dev-secrets/`: the replica-set keyfile, the database administrator's name and password, and the search server's `meilisearch.toml`. These are the local project's `/infrastructure` entries.
- It creates the administrator (`root`, in `admin`) and the app login (`readWrite` on its own database only) in the running MongoDB, plus a test login for the test runners' own databases, and checks that all three log in.
- It writes `docker/dev-secrets/for-infisical.env`, the `/api` settings the local project still lacks, ready to drop onto the project's `/api` folder.

Logins are required with `MONGO_AUTH=on` in `docker/mongo/.env` and `REDIS_AUTH=on` in `docker/redis/.env`, followed by `pnpm mongo:up` and `pnpm redis:up`. A folder without the switch refuses to restart a container that requires logins. `pnpm local-auth:proof` proves the switch on throwaway copies. Every folder that runs the API needs the logins and the search key in its `apps/api/.env`.

The search server (the full stack's Meilisearch on port 7700, which `pnpm dev` also uses) takes its master key from the local project's `/infrastructure/meilisearch.toml` through `pnpm stack:env`. Its admin key is the API's `MEILISEARCH_API_KEY`.

#### The test login

Test runners work on databases of their own (`saha_textile_e2e`, `saha_textile_it`, `saha_textile_test` and names derived from them), which the app login cannot reach. They log in with the machine's test login, `saha_textile_tests`, whose password `pnpm secrets:setup-local` makes once in `docker/dev-secrets/mongo-test-password`. MongoDB grants rights per database, not per name prefix, so this login can read, write and drop any database on the machine; each runner still refuses a database that is not a test database. The test login exists only on a developer machine, never in Infisical or on a droplet. Worktrees read the main folder's file. Without the file, as on CI, the address carries no login.

`pnpm coverage`, `pnpm e2e`, `pnpm e2e:stack` and `pnpm e2e:session-rotation` use the test login on their own. In a working copy (a git worktree), `pnpm coverage` runs the tests of the API and the Mongo adapter only on a server that is named: `MONGODB_HOST=127.0.0.1 MONGODB_PORT=<port> pnpm coverage -- api`. An opt-in database suite runs through `scripts/secrets/test-login.mjs run`, which gives the command the test address, `MONGODB_DB_NAME` and `RUN_DB_IT=1`, and accepts only a test database name:

```bash
node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo test
```

Two guards keep the working database out of reach. The Mongo adapter's test setup refuses `RUN_DB_IT=1` on any database that is not a test database, and the adapter itself refuses the test login on any other database; an address without `MONGODB_DB_NAME` opens the database the address names, never `saha_textile_local`. `node scripts/secrets/test-login.mjs <database>` prints the address alone, into a pipe only, for a tool that needs it.

#### End-to-end tests

`pnpm e2e` runs the Playwright suite against a running shop (`E2E_BASE_URL`, default `https://localhost:4200`) and the API on port 4000. `pnpm e2e:stack` builds production apps, serves them on their own ports and runs the suite against a throwaway database. Both write to `saha_textile_e2e`, or to the database named in `E2E_DATABASE`, which must end in `_e2e` so a mistyped value can never reach the working database. Set `E2E_DATABASE` for a run on its own ports with a database of its own. The stack also uses its own search index, `products_e2e`. Playwright needs the installed Chrome.

### Local MongoDB (Docker replica set)

The API requires a MongoDB 9.0.4 single-node replica set named `rs0`. Local and deployed environments use the same self-hosted Docker profile. Docker Desktop must be running. From the repository root:

```bash
pnpm mongo:up       # start rs0 and wait until healthy (rs.initiate is idempotent)
pnpm mongo:status   # compose state + replica-set status
pnpm mongo:down     # stop (data volume kept)
pnpm mongo:wipe     # stop + DELETE the data volume (destructive)
```

A local database that holds data under Mongoose-default collection names, such as `authsessions` and `inventoryledgers`, is moved to the declared names once:

```bash
pnpm mongo:align-collections -- --dry-run   # report only; changes nothing
pnpm mongo:align-collections                # rename legacy collections to the declared names
```

This command, `pnpm mongo:reconcile-indexes`, the other one-off data migrations and `seed:system-roles` read `MONGODB_*` from the terminal, not from `apps/api/.env`. Without them they open `saha_textile_local` on port 27017 with no login, which a server that requires logins refuses. `pnpm local:refresh` reads the file.

The migration is idempotent. It refuses to merge when both the legacy and declared collections hold data, and it does not run at application startup.

The host URI is `mongodb://127.0.0.1:27017/saha_textile_local?replicaSet=rs0&directConnection=true`. If a native `mongod` already owns port `27017`, set `MONGO_HOST_PORT` in a gitignored `docker/mongo/.env` and mirror it in `apps/api/.env` (`MONGODB_PORT`). Only the host-side port changes.

### Angular runtime config

The storefront and admin applications load `public/config.json` at startup. The committed file holds localhost defaults; copy `config.example.json` to customize it. This file is public, so it holds no secrets.

### Local identity testing

With the `console` notification provider no message leaves your machine, so you can fix the one-time code. Set `OTP_LOCAL_FIXED_CODE=123456` in `apps/api/.env`, and every signup, one-time-code login, step-up and contact-change code takes that value. Only generation changes: the code is still hashed, single-use, attempt-capped and short-lived. The API refuses to start with this setting under `NODE_ENV=production` or with any provider other than `console`.

Four local-only tools keep accounts testable; each refuses to run without `--i-am-local`, under `NODE_ENV=production`, or against a non-loopback MongoDB:

```bash
pnpm --filter @saha-textile/api seed:local-auth-accounts -- --i-am-local
pnpm --filter @saha-textile/api reset:local-customer -- --i-am-local --email you@example.com
pnpm --filter @saha-textile/api set:local-credentials -- --i-am-local --audience admin --email you@example.com
pnpm --filter @saha-textile/api invite:local-admin -- --i-am-local --email you@example.com [--role staff|admin | --role-key store-manager]
```

`invite:local-admin` runs the real invite service, with the same token, hash and audit record, and prints the accept link once (`--admin-url` overrides the default `https://localhost:4300`). An invite link travels only in the `admin_invite` email, and a local machine has no MSG91 to send it, so this tool is the local way to invite an admin. The invitation gives a role and follows the grant rules: it is sent in the name of an active Administrator in the local database, so create one first with `pnpm --filter @saha-textile/api bootstrap:first-admin -- --email you@example.com`. `--role staff` gives the system Staff role, `--role admin` the Administrator role, and `--role-key` any other role by its key. `--first-name` and `--surname` set the names the staff ID is made from. It also refuses databases whose names do not end in `_local`.

`seed:local-auth-accounts` writes one account per sign-in shape. `reset:local-customer` returns a real Google or Facebook account to "never signed up" (soft delete plus unlinking its identities) between test runs. `set:local-credentials` sets a known password, and for admins optionally a PIN, using the API's own argon2 hasher.

Social sign-in needs real provider accounts and a browser that allows the provider popups. Automated browsers usually block these popups, so test provider flows in an ordinary Chrome window. The storefront's server-side rendering calls the API over the local TLS certificate. Start it with `NODE_OPTIONS=--use-system-ca` so Node trusts the mkcert authority that `pnpm setup:local-https` installed.

### Local catalogue and search

Load the demo catalogue into your local database:

```bash
pnpm --filter @saha-textile/adapters-db-mongo seed:demo-catalogue
```

Storefront search needs Meilisearch. Set `MEILISEARCH_HOST` and `MEILISEARCH_API_KEY` in `apps/api/.env`, then build the index:

```bash
pnpm --filter @saha-textile/api search:rebuild
```

Without Meilisearch the API starts normally and search answers 503. The [local stack](/deployment/overview#images-and-the-local-production-shaped-stack) includes a Meilisearch container.

### Local media and demo photos

Image uploads use Redis, the media worker and the development Spaces bucket, even locally. Start Redis with `pnpm redis:up`, and start the worker with `pnpm --filter @saha-textile/api worker:dev` beside the API.

The storefront's products, cart, wishlist, compare list and orders come from the API. The account's Refund page still reads the demo file `refund.json`, whose rows show placeholder images. To replace the pictures in the demo files with real photos, put 3:4 JPEG or PNG files through the pipeline:

```bash
pnpm --filter @saha-textile/api seed:local-catalog-photos -- --i-am-local ~/photos/a.jpg ~/photos/b.jpg
```

On macOS, convert a phone HEIC first with `sips -s format jpeg photo.heic --out photo.jpg`. The tool uploads each photo as an admin upload would, waits for the worker, then writes their addresses into the demo files under `apps/storefront/public/assets/data`. Photos do not enter Git; only their CDN URLs do. `--assets=med_…,med_…` reuses uploaded photos, and `--clean` removes them and restores the placeholder. The tool refuses to run without `--i-am-local`, under `NODE_ENV=production`, against a non-loopback MongoDB, or against a database whose name does not end in `_local` or `_sandbox`.

The home page banners can use stand-in images. To fill every empty hero and promo slot through the pipeline:

```bash
pnpm --filter @saha-textile/api seed:local-home-banners -- --i-am-local
```

It leaves a slot that already holds a banner alone, and it has the same safety checks as the photo tool.

## Developer portal commands

Add your login once. The command asks for the name, email, login ID, role and a six-digit PIN, which it does not show:

```bash
pnpm portal:logins add
```

Then run the portal:

```bash
pnpm portal:persistent
```

The persistent server accepts loopback connections only. Its sign-in protects Docusaurus, every generated child site, assets, the OpenAPI and catalogue output, and reload events. The program in `apps/portal-service` checks each request; the server starts it on `127.0.0.1:8090` when it is not running yet. A session ends after 12 hours, when the browser closes or with the lock button, and locks after 15 minutes without use. This sign-in is independent of the Saha Textile API and MongoDB. See [Sign-in](/frontend/portal-experience-layer#sign-in).

Each rebuild runs the same composite build as the portal image (`scripts/portal/build-site.mjs`): the content validator, then Docusaurus with Storybook, TypeDoc, the Scalar API reference and the database catalogue mounted under it.

The same program answers the live CA questionnaire under `/live/`. `PORTAL_ANSWERS_URL` names another loopback address for it; the server then starts none. While the program does not answer, the portal shows a closed page and tries again. See [Live CA questionnaire](/tooling/live-ca-questionnaire#running-it-on-the-mac).

`pnpm portal:serve` runs the portal's release image on this machine at `http://127.0.0.1:8081` instead. See [Developer portal](/deployment/overview#developer-portal).

Use the package commands below for Docusaurus authoring and build checks. They do not build or serve the generated child sites:

```bash
pnpm --filter @saha-textile/developer-portal dev
pnpm --filter @saha-textile/developer-portal validate
pnpm --filter @saha-textile/developer-portal build
```

The production build runs the content validator first. The validator checks page metadata, source paths, links and wording before Docusaurus compiles pages.
