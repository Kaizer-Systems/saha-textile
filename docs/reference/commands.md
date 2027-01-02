---
title: Commands
description: Every pnpm command a developer or operator runs, grouped by task, with what each does and when to use it.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
search_keywords: pnpm commands scripts cheat sheet dev lint typecheck test coverage e2e build mongo redis stack secrets deploy server layout console portal seed search rebuild local refresh format
source_of_truth:
    - package.json
    - turbo.json
    - apps/api/package.json
    - apps/storefront/package.json
    - apps/admin/package.json
    - apps/developer-portal/package.json
    - packages/adapters-db-mongo/package.json
    - packages/email-templates/package.json
    - packages/gateway-simulator/package.json
    - scripts/pipeline/stages.mjs
    - .github/workflows/ci.yml
---

# Commands

This page lists the commands of the repository by the task they serve. Each row says what the command does and when to reach for it. The page that owns a subject explains it; this page is the index.

## Conventions

- Run every command from the repository root with pnpm. The repository uses no other package manager.
- Arguments for a command follow `--`: `pnpm secrets:status -- staging`.
- A command of one workspace is run with a filter: `pnpm --filter @saha-textile/api search:rebuild`.
- `server:create`, `server:destroy`, `secrets:generate`, `db:copy` and `spaces:copy` change nothing without an explicit word (`--yes`, `--write`, `--apply`, `--confirm`): without it they report what they would do.
- The `mongo:*` commands on data or indexes work the other way round: they write unless given `-- --dry-run`. The seeds, `search:rebuild`, `secrets:rotate` and `layout:move` act at once.
- Commands that read Infisical print setting names and counts, never a value.

## Set up a machine

| Command                    | What it does                                                                                          | When                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `pnpm install`             | Installs every workspace's packages                                                                   | After cloning, and after a pull that changes them        |
| `pnpm setup:local-https`   | Issues local certificates from a certificate authority that only this machine trusts                  | Once per machine, and when the certificate ends          |
| `pnpm secrets:pull`        | Writes the API's settings file from the `local` Infisical project                                     | Once, then whenever a setting changes                    |
| `pnpm secrets:setup-local` | Gives the machine's own MongoDB, Redis and search real logins                                         | Once per machine                                         |
| `pnpm mongo:up`            | Starts the local MongoDB replica set and waits until it is healthy                                    | Before the API or any database test                      |
| `pnpm redis:up`            | Starts the local Redis and waits until it is healthy                                                  | Before the worker or an upload                           |
| `pnpm local:refresh`       | Runs the release steps on the local database: roles, indexes, migrations, rule sets, the search index | After a pull that adds a model, index, migration or role |

[Local development](../getting-started/local-development.md) walks through the whole set-up.

## Develop

| Command                                               | What it does                                                                                         |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                            | Refreshes the API's settings file, then starts every workspace's development server                  |
| `pnpm dev:storefront`                                 | Starts the storefront with hot reload on port 4200                                                   |
| `pnpm dev:admin`                                      | Starts the admin with hot reload on port 4300                                                        |
| `pnpm --filter @saha-textile/api dev`                 | Starts the API alone in watch mode on port 4000                                                      |
| `pnpm --filter @saha-textile/api worker:dev`          | Starts the worker in watch mode, beside the API                                                      |
| `pnpm start:storefront`                               | Builds the storefront for production, serves it, and rebuilds on a source change                     |
| `pnpm start:admin`                                    | The same for the admin                                                                               |
| `pnpm console`                                        | Starts the Release Console's app and API in development mode                                         |
| `pnpm --filter @saha-textile/gateway-simulator start` | Starts the payment gateway simulator, which stands in for CCAvenue and PayPal in local and test runs |

## Check

Run `pnpm lint` and `pnpm typecheck` before a change is finished.

| Command               | What it does                                                                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint`           | Runs every repository guard below, then each workspace's ESLint                                                                                                        |
| `pnpm lint:shop`      | The same without the Release Console's app, API and contracts; its server agent stays in. CI runs this one                                                             |
| `pnpm typecheck`      | Compiles each workspace's code without writing output, and its test files too, except those of `packages/contracts` and the Release Console's app, agent and contracts |
| `pnpm typecheck:shop` | Leaves out the same three workspaces                                                                                                                                   |
| `pnpm check:console`  | Lints, type-checks, tests and builds the Release Console's four workspaces                                                                                             |
| `pnpm format:check`   | Checks formatting without changing a file                                                                                                                              |
| `pnpm format`         | Formats every file with Prettier                                                                                                                                       |

### Repository guards

Each guard runs alone under its own name and as part of `pnpm lint`. Each script names its allow marker or allowlist file for a deliberate exception.

| Command                          | Fails when                                                                                                                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check:nitro-handlers`      | A file in the storefront's server routes or middleware is not a request handler                                                                                                    |
| `pnpm check:naming`              | An identifier or text uses the brand name in shortened form                                                                                                                        |
| `pnpm check:account-naming`      | Customer and operator account names are mixed up                                                                                                                                   |
| `pnpm check:browser-auth`        | Browser code holds a token, sends a bearer header or calls across audiences                                                                                                        |
| `pnpm check:i18n-parity`         | A translation key is missing from one language file                                                                                                                                |
| `pnpm check:route-contracts`     | A route has an unnamed request shape or an unstable operation id                                                                                                                   |
| `pnpm check:route-authorization` | An admin route declares no permission                                                                                                                                              |
| `pnpm check:route-inventory`     | The route inventory page differs from the controllers. `pnpm docs:routes` rewrites the page                                                                                        |
| `pnpm check:permission-registry` | A permission code is used outside the registry                                                                                                                                     |
| `pnpm check:icon-titles`         | An icon-only admin action has no translated hover name                                                                                                                             |
| `pnpm check:law-values`          | Shipping source holds a State code, legal date, rate or money limit as a literal                                                                                                   |
| `pnpm check:single-copy`         | Code is right only while one copy of a part runs. `pnpm report:single-copy` lists every finding without failing                                                                    |
| `pnpm check:release-steps`       | The data migrations are out of id order, repeated, or missing from [Release steps](../deployment/release-steps.md)                                                                 |
| `pnpm check:query-fields`        | A database query filters on a field its model's schema does not declare, or cannot be read                                                                                         |
| `pnpm check:steps-read-inside`   | A transaction reads or saves without its session, or twice at once with it, with no reason in `scripts/reads-outside-steps.json`; or it hands over waiting work before it is saved |
| `pnpm check:saves-whole`         | An operation of the shop's or the Release Console's API saves in several places outside a transaction, with no reason in its list                                                  |
| `pnpm check:refusal-words`       | A refusal of the API or a request check is an English sentence, or a code with no words in the language files                                                                      |
| `pnpm check:date-boxes`          | A template holds a date, month or time box that can be typed into, such as `<input type="date">`, or greys a form's box itself                                                     |
| `pnpm check:day-rules`           | A route that writes takes a day, a month or a moment that no date rule or refusal holds, with no reason in `scripts/day-rules.json`                                                |
| `pnpm check:adds-once`           | A route that writes neither adds once (`@AddsOnce`) nor has its reason in `scripts/adds-once.json`, or no test saves it twice                                                      |
| `pnpm check:forms-carry-copy`    | An admin save writes over a record without the copy it was made from, with no reason in `scripts/forms-carry-copy.json`                                                            |
| `pnpm check:days`                | Shipping source reads a day, a month or an hour without India's zone, or writes one of the shared day helpers again                                                                |
| `pnpm check:infisical-names`     | The settings the code reads differ from the Infisical names inventory                                                                                                              |
| `pnpm check:e2e-types`           | The browser tests or their helpers have a type error                                                                                                                               |

## Test

| Command                                               | What it does                                                                                                                                                                            | Needs                                                    |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `pnpm test`                                           | Runs every workspace's unit tests                                                                                                                                                       | Nothing                                                  |
| `pnpm coverage`                                       | Runs the tests with coverage and fails a workspace below the floor, listing each file with missed lines. In a git worktree, name the test server with `MONGODB_HOST` and `MONGODB_PORT` | `pnpm mongo:up`                                          |
| `pnpm coverage -- --area=shop`                        | The same for one of CI's areas: `shop`, `admin`, `api`, `database`, `console` or `shared`                                                                                               | `pnpm mongo:up` for two of them                          |
| `pnpm coverage -- api contracts`                      | The same for the named workspaces                                                                                                                                                       | `pnpm mongo:up` for the API                              |
| `pnpm test:scripts`                                   | Runs the tests of the repository's own scripts                                                                                                                                          | Nothing                                                  |
| `pnpm e2e`                                            | Runs the browser tests against apps that are already running                                                                                                                            | The shop, admin and API                                  |
| `pnpm e2e:stack`                                      | Builds the apps for production, seeds a throwaway database, serves everything, runs the browser tests and stops                                                                         | MongoDB, Redis, search, Chrome                           |
| `pnpm e2e:stack -- --keep`                            | The same, leaving the stack running afterwards                                                                                                                                          |                                                          |
| `pnpm e2e:stack -- --serve`                           | Starts that stack and waits, without running a test                                                                                                                                     |                                                          |
| `pnpm e2e:stack -- <spec> --project=desktop`          | Runs one spec on that stack                                                                                                                                                             |                                                          |
| `pnpm e2e:stack -- --two-copies`                      | Runs two of every app part, then the races between the API copies and the duplicate checks                                                                                              |                                                          |
| `pnpm e2e:stack -- --two-copies --pull-the-plug`      | The same while copies are killed and started again during the run                                                                                                                       |                                                          |
| `pnpm e2e:stack -- --speed`                           | Runs the speed gate (Lighthouse on the shop's Home) in place of the tests                                                                                                               |                                                          |
| `pnpm e2e:stack -- --slow-pages=4`                    | Slows every page's CPU four times, for a case that fails only on CI's shared machines                                                                                                   |                                                          |
| `pnpm e2e:session-rotation`                           | Builds the API and checks session rotation against the real application and database                                                                                                    | `pnpm mongo:up`                                          |
| `pnpm --filter @saha-textile/api e2e:media`           | Takes a photo through the media pipeline and removes it again. `e2e:media-sharing` does the same for shared files                                                                       | The development bucket, MongoDB, Redis, a running worker |
| `pnpm --filter @saha-textile/api e2e:banners`         | Uploads and saves home banners, reads them back and removes them. `e2e:review-photos` does the same for a review's photos. Both take `-- --keep` and `-- --clean`                       | The same                                                 |
| `pnpm --filter @saha-textile/api e2e:catalog-chunk-f` | Writes a throwaway product and its redirects, checks them and deletes them                                                                                                              | `pnpm mongo:up`                                          |
| `pnpm --filter @saha-textile/api e2e:sandbox`         | Checks the API sandbox against running APIs named in `SANDBOX_API_URL` and `PLAIN_API_URL`                                                                                              | An API in sandbox mode                                   |
| `pnpm e2e:console`                                    | Runs the Release Console's browser tests                                                                                                                                                |                                                          |
| `pnpm e2e:console:loaders`                            | Also checks every screen's loader in every state. Slow, about ten minutes                                                                                                               |                                                          |

A test that needs a database uses a test database and the machine's test login. An opt-in database suite runs through the test-login helper:

```bash
node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo test
```

## Build

| Command                                                            | What it does                                                               |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `pnpm build`                                                       | Builds every workspace, each after the packages it depends on              |
| `pnpm build:product-apps`                                          | Builds the storefront, the admin and the API                               |
| `pnpm --filter @saha-textile/api generate:openapi`                 | Builds the API, writes its OpenAPI document and checks its stability rules |
| `pnpm --filter @saha-textile/email-templates build`                | Checks every email template and writes its registrable HTML                |
| `pnpm --filter @saha-textile/adapters-db-mongo generate:catalogue` | Writes the database catalogue from the models                              |

## Local services and data

| Command                        | What it does                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| `pnpm mongo:up`                | Starts the local replica set                                                       |
| `pnpm mongo:status`            | Shows the container's state and the replica set's health                           |
| `pnpm mongo:down`              | Stops it. The data volume is kept                                                  |
| `pnpm mongo:wipe`              | Stops it and deletes its data volumes. Asks first unless given `--yes`             |
| `pnpm mongo:reconcile-indexes` | Brings the database's indexes in line with the models. `-- --dry-run` reports only |
| `pnpm redis:up`                | Starts the local Redis                                                             |
| `pnpm redis:down`              | Stops it                                                                           |
| `pnpm local:refresh`           | Runs every release step on the local database. `-- --without-search` skips search  |

### Local accounts and demo data

Each of these is for a developer machine. The API's tools refuse to run without `--i-am-local`, in a production build, or against a database that is not on the machine; the catalogue seeds refuse a database whose name does not contain `local`.

| Command                                                                 | What it does                                                                                                   |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @saha-textile/api seed:local-auth-accounts`              | Writes one account per sign-in shape                                                                           |
| `pnpm --filter @saha-textile/api reset:local-customer`                  | Returns a customer account to "never signed up"                                                                |
| `pnpm --filter @saha-textile/api invite:local-admin`                    | Makes a staff invitation through the real invite service and prints its link. It sends nothing                 |
| `pnpm auth:set-local-credentials`                                       | Sets a known password, and for an admin a PIN, on a local account                                              |
| `pnpm --filter @saha-textile/adapters-db-mongo seed:demo-catalogue`     | Loads the demo catalogue                                                                                       |
| `pnpm --filter @saha-textile/adapters-db-mongo seed:showcase-catalogue` | Loads the 1,000-product showcase catalogue                                                                     |
| `pnpm --filter @saha-textile/adapters-db-mongo align:filter-values`     | Makes the showcase catalogue's filter values agree with its titles. Needs `-- --i-am-local`; takes `--dry-run` |
| `pnpm --filter @saha-textile/api seed:local-catalog-photos`             | Puts real photos through the media pipeline for the demo rows                                                  |
| `pnpm --filter @saha-textile/api seed:local-home-banners`               | Fills every empty home banner slot with a stand-in image                                                       |
| `pnpm --filter @saha-textile/api seed:local-product-questions`          | Loads demo shopper questions and their answers from a file                                                     |
| `pnpm --filter @saha-textile/api seed:local-opening-stock`              | Turns the demo catalogue's typed stock into a posted opening-stock load                                        |

### Tools for any database

These are safe to run again. All but two read the API's settings file, `apps/api/.env`; `seed:system-roles` and `category:places` take `MONGODB_*` from the terminal instead, as `pnpm mongo:reconcile-indexes` and the one-off data migrations below do.

| Command                                                                      | What it does                                                    |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `pnpm --filter @saha-textile/api bootstrap:first-admin -- --email <address>` | Creates the first administrator and prints its credential once  |
| `pnpm --filter @saha-textile/adapters-db-mongo seed:system-roles`            | Seeds the system roles. Run it after adding a permission        |
| `pnpm --filter @saha-textile/api search:rebuild`                             | Rebuilds the search index from the database                     |
| `pnpm --filter @saha-textile/adapters-db-mongo ratings:recompute`            | Recomputes every product's rating from its approved reviews     |
| `pnpm --filter @saha-textile/adapters-db-mongo category:places -- --dry-run` | Names categories whose line of parents is wrong, writes nothing |
| `pnpm --filter @saha-textile/api postal-places:load`                         | Loads the order globe's postal places into the database         |

### One-off data migrations

Each brings a database that holds an earlier shape to the declared one, and is safe to run again. The `mongo:*` ones take `-- --dry-run`.

| Command                                                                   | What it does                                                                                           |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `pnpm mongo:align-collections`                                            | Renames collections from default names to the declared names                                           |
| `pnpm mongo:split-admin-users`                                            | Moves operator rows out of `customers` into `adminUsers`                                               |
| `pnpm mongo:rename-admin-user-permissions`                                | Renames stored `user.*` permission grants to `admin_user.*`                                            |
| `pnpm mongo:extract-credentials`                                          | Moves embedded password, PIN and identity fields into the credential collections                       |
| `pnpm --filter @saha-textile/adapters-db-mongo migrate:french-to-bengali` | Moves stored French text of a local database to Bengali. It only counts until it is given `-- --write` |

Migrations that every database must run are release steps, not commands; see [Release steps](../deployment/release-steps.md#data-migrations).

## The full local stack and the proofs

| Command                                 | What it does                                                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm stack:certs`                      | Issues certificates for the stack's three local hosts                                                                                         |
| `pnpm stack:env`                        | Writes the stack's settings files from the `local` Infisical project                                                                          |
| `pnpm stack:up`                         | Builds the images, starts the whole shop behind its edge and waits until it is healthy                                                        |
| `pnpm stack:status`, `pnpm stack:logs`  | Shows the containers, or follows their logs                                                                                                   |
| `pnpm stack:down`                       | Stops the stack. Volumes are kept                                                                                                             |
| `pnpm production:proof`                 | Runs the real production stack on one machine with values made for the run: deploy, rollback, a failed deploy, backup, restore, scaling       |
| `pnpm production:proof clean`           | Removes what a proof run left behind                                                                                                          |
| `pnpm split-server:proof`               | Runs the production images on three stand-in servers, then the drills. `clean` and `logs` as for the proof                                    |
| `pnpm pipeline:local`                   | Walks the last commit through the stages it goes through on GitHub and ends with it running on the full stack                                 |
| `pnpm pipeline:local -- --from <stage>` | Starts at one stage: `checks`, `proof`, `images`, `release`, `deploy` or `record`. `--only` runs one, `--branch <name>` builds another branch |
| `pnpm local-auth:proof`                 | Proves the "logins required" layers of the local MongoDB and Redis on throwaway copies                                                        |

[Deployment overview](../deployment/overview.md#images-and-the-local-production-shaped-stack) describes the stack and [Any number of copies](../maintenance/any-number-of-copies.md) the split-server run.

## Secrets and settings

| Command                                                         | What it does                                                                        |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `pnpm secrets:status [-- <tier>]`                               | Shows which names each Infisical project has filled, and whether a release is ready |
| `pnpm secrets:pull [-- --dry-run]`                              | Rewrites the API's settings file from the `local` project                           |
| `pnpm secrets:setup-local`                                      | Makes the machine's own service logins                                              |
| `pnpm secrets:generate -- <tier> [--write]`                     | Fills a server project's own secrets, once, before its first deploy                 |
| `pnpm secrets:rotate -- <tier> --names <ids>`                   | Writes replacement values for a server project's secrets                            |
| `pnpm secrets:release -- <tier> --images <file> --out <folder>` | Writes a server's release folder. The deploy workflow runs it                       |

[Secrets and configuration](../operations/secrets-and-configuration.md) explains each one.

## Copy data

| Command                                             | What it does                                                                      |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| `pnpm db:copy -- --from <place> --to <place>`       | Reports both databases. `--apply --confirm <database>` copies the shop's database |
| `pnpm spaces:copy -- --from <bucket> --to <bucket>` | Reports what a bucket copy would do. `--apply` does it                            |

Both are described in [Backups and restore](../operations/backups-and-restore.md#copying-data-between-environments).

## Servers and layouts

A deploy is started from the Release Console or from GitHub's **Run workflow**. These commands prepare what a deploy needs.

| Command                                                                  | What it does                                                                                        |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `pnpm server:plan -- <environment>`                                      | Prints the server, its firewall and what its first boot sets up. Touches nothing                    |
| `pnpm server:create -- <environment> --yes`                              | Creates the server and its firewall, with the first boot                                            |
| `pnpm server:destroy -- <environment> --yes`                             | Removes a staging or development server. Production is never removed by a script                    |
| `pnpm layout:plan -- <environment>`                                      | Prints what a deploy would do with the environment's layout: where each part runs and in what order |
| `pnpm layout:check -- plans`                                             | Plans every layout file as the deploy does and fails on one the deploy would stop on                |
| `pnpm layout:check -- links`                                             | Checks each server's link settings for every layout of several servers. Needs Docker                |
| `pnpm layout:first-boot -- <environment> <server> --out <file>`          | Writes one server's first-boot file with only the parts it runs                                     |
| `pnpm layout:move -- <environment> <part> <release folder> <release id>` | Moves the database, Redis or search to the server the layout puts it on                             |

See [Compose and Kubernetes](../deployment/compose-and-kubernetes.md#layouts-one-server-or-several) for layouts and [Deploy and recovery](../deployment/deploy-and-recovery.md) for what a deploy does on the server.

## Release Console

| Command                                      | What it does                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `pnpm console:up`                            | Writes the console's key file, starts its Mac helper and runs it as one container on this machine |
| `pnpm console:down`                          | Stops both. The console's database volume is kept                                                 |
| `pnpm console:logs`                          | Follows the console container's logs                                                              |
| `pnpm console:env`                           | Writes the console's key file from the `tools` Infisical project                                  |
| `pnpm console:runner`                        | Runs the Mac helper alone                                                                         |
| `pnpm console:tunnel -- start\|stop\|status` | Runs the console's tunnel connector on this machine, or stops it                                  |
| `pnpm console:move`                          | Moves the console's data between its server and this machine                                      |
| `pnpm console:reset-pin -- <login ID>`       | Makes a one-time code for a forgotten PIN, in the console's container on this machine             |
| `pnpm console:first-boot -- --out <file>`    | Writes the first-boot file of the console's own server                                            |

See [Release Console](../tooling/release-console.md).

## Developer portal

| Command                                                 | What it does                                                                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm portal:persistent`                                | Builds the whole portal and serves it on this machine behind its sign-in, rebuilding on a change                                                                          |
| `pnpm --filter @saha-textile/developer-portal validate` | Checks every page's front matter, sources, links, wording and freshness                                                                                                   |
| `pnpm docs:routes`                                      | Rewrites the API route inventory page from the controllers                                                                                                                |
| `pnpm portal:serve`                                     | Runs the portal's release image on this machine. `-- build`, `-- up --tunnel`, `-- down`, `-- status`                                                                     |
| `pnpm portal:access`                                    | Checks the portal's access settings file and prints the steps to apply it                                                                                                 |
| `pnpm portal:gate`                                      | Runs the portal's release gate: the access and origin checks a portal release must pass                                                                                   |
| `pnpm portal:answers`                                   | Runs the portal's own program on this machine: its sign-in and the live questionnaire's answers                                                                           |
| `pnpm portal:logins`                                    | Lists the portal's logins. `add`, `pin <id>` and `remove <id>` change them here and in Infisical                                                                          |
| `pnpm --filter @saha-textile/api sandbox:snapshot`      | Saves the API sandbox's demo copy. `sandbox:restore` puts it back, `sandbox:demo-orders` makes its orders and `sandbox:samples` writes a few documents of each collection |

See [Generated surfaces and runtime](../tooling/generated-surfaces-and-runtime.md) and [API sandbox](../api/sandbox.md).

## What CI runs

A pull request runs these jobs (`.github/workflows/ci.yml`). `pnpm pipeline:local -- --only checks` runs the shop's commands on a developer machine, without the Developer portal, Release Console and Layouts jobs, and a script test fails when the two lists differ.

| Job                                        | Command                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------ |
| Lint & Typecheck                           | `pnpm lint:shop`, `pnpm test:scripts`, `pnpm typecheck:shop`                         |
| Tests by area, then Tests at 100% coverage | `pnpm coverage`, one job for each area whose code changed                            |
| Production builds                          | `pnpm build:product-apps`                                                            |
| Developer portal                           | `node scripts/portal/build-site.mjs --out <folder>`                                  |
| Browser tests on production builds         | `pnpm e2e:stack`, then `node e2e/stack/dev-servers.mjs`, then the words of every PDF |
| Business flows with two of every part      | `pnpm e2e:stack -- --two-copies`, then the search copies on two servers              |
| Speed gate                                 | `pnpm e2e:stack -- --speed`, on pull requests only                                   |
| Release Console                            | `pnpm check:console`, only when the console or shared set-up changes                 |
| Layouts                                    | `pnpm layout:check -- plans`, then `links`                                           |

## Related pages

- [Repository scripts](./scripts.md)
- [GitHub workflows](./workflows.md)
- [Local development](../getting-started/local-development.md)
- [Operations overview](../operations/overview.md)
- [Environment variables](../operations/environment-variables.md)
