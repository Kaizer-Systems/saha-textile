---
title: GitHub workflows
description: Reference of every GitHub Actions workflow in the repository, with what starts it, the form it shows, where it waits for approval and what it runs.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
search_keywords: github actions workflows ci deploy publish images rotation scale traffic deploy tools geo refresh speed gate nightly two copies workflow_dispatch inputs environment approval concurrency schedule cron
source_of_truth:
    - .github/workflows/ci.yml
    - .github/workflows/publish-images.yml
    - .github/workflows/deploy.yml
    - .github/workflows/deploy-tools.yml
    - .github/workflows/scale.yml
    - .github/workflows/traffic.yml
    - .github/workflows/rotation.yml
    - .github/workflows/geo-refresh.yml
    - .github/workflows/speed-nightly.yml
    - .github/workflows/speed-release.yml
    - .github/workflows/two-copies-nightly.yml
    - .github/actions/test-area/action.yml
    - scripts/pipeline/stages.mjs
    - scripts/test-report/areas.mjs
---

# GitHub workflows

The repository has eleven workflows in `.github/workflows/`. This page is the look-up for an operator or developer who needs to know what starts a workflow, what its form asks and what it does. [Release pipeline](../deployment/release-pipeline.md) tells the story from a merge to production; this page is the reference beside it.

## All workflows

| Workflow                              | File                     | Starts on                                                                                             | What it does                                                                      |
| ------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| CI                                    | `ci.yml`                 | A pull request into `main`, `dev` or `staging`; a push to `main` or `dev`                             | The checks every change must pass                                                 |
| Publish images                        | `publish-images.yml`     | A push to `staging` or `dev`; called by Deploy                                                        | Builds, proves and pushes the images                                              |
| Deploy                                | `deploy.yml`             | By hand, or from the Release Console                                                                  | Deploys, rolls back, moves a data part or restarts a container in one environment |
| Deploy tools                          | `deploy-tools.yml`       | By hand, or from the Release Console                                                                  | Starts or stops the Release Console or the developer portal on the tools server   |
| Scale                                 | `scale.yml`              | By hand, or from the Release Console                                                                  | Changes how many copies of one part run                                           |
| Traffic                               | `traffic.yml`            | By hand, or from the Release Console                                                                  | Takes one copy out of traffic, or puts it back                                    |
| Rotation                              | `rotation.yml`           | By hand, or from the Release Console                                                                  | Takes one server's address out of the public names it serves, or puts it back     |
| Geo data refresh                      | `geo-refresh.yml`        | The 2nd of each month, 09:00 IST; by hand                                                             | Rebuilds the country, State, phone and PIN data and publishes it when it changed  |
| Speed gate (nightly)                  | `speed-nightly.yml`      | Every night, 03:00 IST; by hand                                                                       | The speed gate's full table                                                       |
| PageSpeed Insights (before a release) | `speed-release.yml`      | By hand                                                                                               | Google's PageSpeed Insights on real addresses                                     |
| Two of every part (nightly)           | `two-copies-nightly.yml` | Every night, 04:00 IST; by hand; a push or pull request that changes a layout or the split-server run | The pull-the-plug drill and the three-server run                                  |

## Rules all workflows share

- **Logs are public.** The repository is public, so any signed-in GitHub user can read a run's log. Every step prints step names and pass or fail, never an address, a key or a container's log.
- **Actions are pinned.** Each third-party action is named by its full commit id.
- **A server is reached only from an approved job.** Every job that reaches a server runs in the GitHub Environment of that name (`development`, `staging`, `production` or `tools`) and waits there for the environment's reviewer.
- **No stored application secret.** A job that needs settings signs in to Infisical with its own identity token and reads only its environment's project. See [Secrets and configuration](../operations/secrets-and-configuration.md#signing-in).
- **One at a time.** Each workflow that changes something has a queue (its concurrency group); the two speed checks only measure and have none. A run that has started is never cancelled, except in CI, where a newer push to the same branch replaces the older run.

## CI

Runs on every pull request into `main`, `dev` or `staging` and every push to `main` or `dev`. Publish images calls it too.

| Job                                                                | Runs                                                                                                        |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Lint & Typecheck                                                   | `pnpm lint:shop`, `pnpm test:scripts`, `pnpm typecheck:shop`                                                |
| What changed                                                       | `scripts/test-report/changed-areas.mjs`: which test areas the change touches                                |
| Shop, Admin, API, Database, Release Console and Shared rules tests | `pnpm coverage -- --area=<area> --tests`, then the 100% floor. An area whose code did not change is skipped |
| Tests at 100% coverage                                             | `scripts/test-report/join-areas.mjs`: answers for the six areas and keeps their reports                     |
| Production builds                                                  | `pnpm build:product-apps`                                                                                   |
| Developer portal                                                   | `scripts/portal/build-site.mjs`, on the whole git history                                                   |
| Browser tests on production builds                                 | `pnpm e2e:stack`, then `e2e/stack/dev-servers.mjs`, then the words of every PDF                             |
| Business flows with two of every part                              | `pnpm e2e:stack -- --two-copies`, then the two-search-copies test                                           |
| Speed gate                                                         | `pnpm e2e:stack -- --speed`, in parallel parts. Pull requests only                                          |
| Release Console                                                    | `pnpm check:console`, only when the console or shared set-up changed                                        |
| Layouts                                                            | `scripts/deploy/layout-check.mjs plans`, then `links`                                                       |

The speed gate fails a pull request only while the repository variable `SPEED_GATE_ENFORCE` is `true`; otherwise it reports. `scripts/pipeline/stages.mjs` lists the same commands for `pnpm pipeline:local`, and a script test fails when that list and this workflow differ.

## Publish images

| Trigger             | What runs                                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| A push to `staging` | CI, then `pnpm production:proof` on freshly built images, then each image is pushed, tagged by commit and by code fingerprint |
| A push to `dev`     | The developer portal's image alone. It holds nothing back and builds none of the shop's images                                |
| Called by Deploy    | The same as a push to `staging`, for a commit on staging or development that has no images                                    |

Production never builds. It runs the digests staging published, found by the code fingerprint, because a merge into `main` is a different commit with the same tree.

## Deploy

One form serves six actions. Queue: one per environment for deploys, rollbacks and moves, and a separate one per environment for restarts, so a restart waiting for approval never holds a deploy back.

| Input              | Values                                                                  | Used by                                                                                           |
| ------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `environment`      | `staging`, `production`, `development`                                  | Every action                                                                                      |
| `action`           | `deploy`, `rollback`, `move`, `undo-move`, `remove-old-copy`, `restart` | Default `deploy`                                                                                  |
| `plan_only`        | Tick box                                                                | Prints the layout's plan and stops. Nothing is deployed                                           |
| `allow_blank`      | Setting names, comma-separated                                          | `deploy`: the required settings this deploy may run without. Only names tagged `may-deploy-blank` |
| `rotate`           | Tick box                                                                | `deploy`: change the database, Redis and search secrets on the server to Infisical's              |
| `restart_database` | Tick box                                                                | With `rotate`: restart MongoDB at once for a keyfile                                              |
| `part`             | `mongo`, `redis`, `search`                                              | `move`, `undo-move`, `remove-old-copy`: the data part                                             |
| `server`           | A server, as the layout names it                                        | `restart`. One server without a layout is `saha-textile-<environment>`                            |
| `container`        | A service (`worker`) or one copy of it (`api-2`)                        | `restart`                                                                                         |
| `request`          | The Release Console's id for the run                                    | `restart`, when the console started it                                                            |

| Action            | What it does                                                                                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy`          | Finds the commit's images, publishes them first when staging or development has none, writes and checks the release, ships it and checks the API through the public address |
| `rollback`        | Each server puts its previous release back from images on its disk                                                                                                          |
| `move`            | Moves a data part to the server this commit's layout puts it on, stage by stage, before that layout is deployed                                                             |
| `undo-move`       | Starts the part's kept old copy and points its name back                                                                                                                    |
| `remove-old-copy` | Removes the old copy and its data, once it has been kept for 7 days                                                                                                         |
| `restart`         | Restarts one service of a server's live release, or one copy of it                                                                                                          |

Each GitHub Environment accepts one branch, as a setting of the environment itself: `staging` for staging and `main` for production. Production stops when the commit's images were never published. [Deploy and recovery](../deployment/deploy-and-recovery.md) describes what happens on the server.

## Deploy tools

Runs in the `tools` environment. Queue: one for the whole workflow.

| Input    | Values              | Meaning                                                                                                                                     |
| -------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `action` | `start`, `stop`     | `start` runs this commit's image on the tools server, building it when the registry has none. `stop` stops it; its data stays on its volume |
| `part`   | `console`, `portal` | The Release Console, or the developer portal with its release gate                                                                          |

With `part: portal` the job also ships the portal's own program (its sign-in and the live questionnaire's answers) and then runs `pnpm portal:gate`. A failed check stops the portal.

## Scale, Traffic and Rotation

Three small forms for changes that need no deploy. Each has its own queue per environment, and each records who asked and why on the server.

| Workflow | Inputs                                                                                                                             | Sends the server                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Scale    | `environment`, `part` (`shop`, `api`, `admin`, `worker`), `copies` (1 to 4), `reason`, `request`                                   | `scale <part> <copies>`                                                                         |
| Traffic  | `environment`, `server`, `copy` (as Docker names it, such as `saha-textile-api-2`), `direction` (`out`, `in`), `reason`, `request` | `traffic <copy> out` or `in`                                                                    |
| Rotation | `environment`, `server`, `direction` (`out`, `in`), `reason`, `request`                                                            | `address`, to read the server's own public address. The job then changes the zone's DNS records |

`request` is the Release Console's own id for the change; leave it empty when starting the workflow on GitHub. The rules each change follows on the server (room for a scale up, never the last copy, never the last address of a name) are in [Deploy and recovery](../deployment/deploy-and-recovery.md#scaling-without-a-deploy).

## Scheduled workflows

| Workflow                    | When                             | What it does                                                                                                                                                              | Fails a pull request?                                                   |
| --------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Geo data refresh            | The 2nd of each month, 09:00 IST | Rebuilds the data from its pinned sources. When it changed, publishes it to every environment whose bucket keys GitHub holds, after safety checks on the size of the data | No                                                                      |
| Speed gate (nightly)        | Every night, 03:00 IST           | Lighthouse on the shop's Home with the live layout and the stress layout, every size upright and on its side, light and dark, on production builds                        | No. It reports unless `SPEED_GATE_ENFORCE` is `true`                    |
| Two of every part (nightly) | Every night, 04:00 IST           | Two of every app part with copies killed during the browser tests, then the production images on three stand-in servers with the same drills                              | Only the three-server run, on a change to a layout or to the run itself |

The geo refresh runs on GitHub's machines and needs no deploy: the API reads the published index again by itself. It reads repository secrets, not Infisical: `DATA_GOV_IN_API_KEY`, and `SPACES_KEY_<ENV>`, `SPACES_SECRET_<ENV>` and `SPACES_BUCKET_<ENV>` for `DEV`, `STAGING` and `PRODUCTION`, which are copies of each environment's media bucket keys. An environment without them is skipped and named in the run's summary.

## PageSpeed Insights (before a release)

| Input     | Meaning                                                                    |
| --------- | -------------------------------------------------------------------------- |
| `urls`    | The addresses to check, separated by spaces                                |
| `enforce` | Fail below the floor: Performance 97, the other scores 100, layout shift 0 |

Run it on staging's addresses before staging goes live, then on the shop's.

## What each environment holds

A GitHub Environment holds only the way in to its server; see [Environment variables](../operations/environment-variables.md#each-servers-own-folder) for the names. Everything else comes from Infisical when the job runs.

## Related pages

- [Release pipeline](../deployment/release-pipeline.md)
- [Deploy and recovery](../deployment/deploy-and-recovery.md)
- [Commands](./commands.md#what-ci-runs)
- [Any number of copies](../maintenance/any-number-of-copies.md)
- [Release Console](../tooling/release-console.md)
