---
title: This Mac and the Mac helper
description: How the Release Console reads and drives an environment that runs on the operator's Mac; the Mac helper's place, its fixed commands and inspection tools, the jobs it runs, the screens that read this Mac, and the figures the console keeps.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
search_keywords: release console mac helper runner 4419 runner-token local environment this mac docker stats inspect fixed commands terminal jobs pipeline stack test-file figures history local stack pnpm dev
source_of_truth:
    - scripts/release-console/runner.mjs
    - scripts/release-console/inspect.mjs
    - scripts/release-console/mac-stats.mjs
    - apps/release-console-api/src/runner
    - apps/release-console-api/src/local
    - apps/release-console-api/src/local-stack
    - apps/release-console-api/src/products/run.ts
    - apps/release-console-api/src/products/watch.ts
    - apps/release-console/src/app/screens/local-screens.ts
    - apps/release-console/src/app/screens/trouble.ts
    - packages/release-console-contracts/src/local.ts
---

# This Mac and the Mac helper

For an environment that runs on the operator's computer, the console reads the Mac and Docker, and runs the local stack and the local pipeline. It does none of this itself: the console runs in a container that never holds the Docker socket. A small process on the Mac, the **Mac helper**, does it on the console's behalf. This page describes the helper and the screens that read this Mac.

## The Mac helper

The helper is `scripts/release-console/runner.mjs`, started by `pnpm console:up` (or on its own with `pnpm console:runner`).

| Rule             | Detail                                                                                                                                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it listens | `127.0.0.1:4419` only                                                                                                                                                                                                         |
| Who may call it  | Only requests that carry the token in `docker/release-console/env/runner-token`, which the helper writes on its first start                                                                                                   |
| What it runs     | A fixed list of commands: read-only Mac and Docker figures, container logs, the inspection tools, the local stack's own commands, `pnpm pipeline:local`, and what a new server, GitHub and Infisical need from this Mac       |
| Where it runs    | From the repository's main folder only. It refuses to start from a git worktree, because it drives the stack and the pipeline in its checkout                                                                                 |
| How it reads     | Its read-only tools run without blocking, and one reading of the Mac, Docker or the shop's health is shared between requests that arrive within two seconds, so it answers at once even while `docker stats` is still running |

The console's container reaches it at `http://host.docker.internal:4419` (`CONSOLE_RUNNER_URL`).

The Docker socket is never given to the console's container: holding it equals root on the Mac.

### Jobs the helper runs

The console starts a job with `POST /api/local/run/:action` after the device check. Anything outside this list is refused.

| Action             | Runs                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------ |
| `stack-env`        | Writes the stack's files from Infisical                                              |
| `stack-up`         | Starts the local stack                                                               |
| `stack-stop-apps`  | Stops the stack's own services                                                       |
| `stack-start-apps` | Starts the stack's own services                                                      |
| `pipeline`         | `pnpm pipeline:local`: a full run, from a stage (`from`), or one stage only (`only`) |
| `tracing-on`       | Turns tracing on for this Mac                                                        |
| `tracing-off`      | Turns tracing off                                                                    |
| `test-file`        | `vitest run` on one test file in its own workspace                                   |

The pipeline's stages are `checks`, `proof`, `images`, `release`, `deploy` and `record`.

- One pipeline run at a time, and one test run at a time.
- The helper never starts the checks stage while a `pnpm dev` server of this checkout is running, because that stage rebuilds the apps under it.
- Stopping the stack never stops the search server that `pnpm dev` also uses.
- `test-file` refuses anything that is not a `*.spec` or `*.test` file inside a workspace of `apps/` or `packages/` in this copy.

The helper also runs the GitHub Connect script and the sitemap check, which need no device check ([Projects and repositories](./projects-and-repositories.md#connect-the-github-sign-in), [Shop screens](./shop-screens.md#search-engines)).

### The inspection tools

The helper's inspection routes (`/inspect/*`) run fixed commands only, on containers named `saha-textile-*` and databases named `saha_textile_*`:

- processes;
- container facts: environment names, never values;
- TCP connections and networks;
- a MongoDB report, with every value in a query shape replaced by `?`;
- the profiler switch;
- Redis queues with failed jobs and schedules;
- Meilisearch;
- patches;
- the terminal's fixed commands, with their output masked like the logs;
- a container restart.

Passwords are read inside their own container.

### What never leaves the helper

- A container's setting values. The console sees how many settings a container has, by name only.
- The query string of an nginx error line. The helper strips the query from the request and upstream parts and keeps only the referrer's host before any log line reaches the console.
- Any file git ignores. The helper refuses it, so env files and keys never reach a screen.
- A secret's value on its way to Infisical or GitHub: it is handed to the next tool on standard input and never kept.

## Screens that read this Mac

| Screen                                   | Shows                                                                                                      | Described in                                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Ship › Release › Live deploy (Local tab) | `pnpm pipeline:local` from the console, and the stack controls                                             | [Releases](./releases.md#live-deploy-on-this-computer)                                   |
| Run › Servers › Fleet, Live map          | The Mac as a server, its containers and their connections                                                  | [Fleet](./fleet.md)                                                                      |
| Run › Servers › Services                 | The parts map                                                                                              | [Logs, traces and monitoring](./logs-traces-and-monitoring.md#services)                  |
| Run › Servers › Server (Metrics tab)     | CPU, memory, swap, load, the start-up disk and network rates, Docker's virtual machine, and history charts | [Logs, traces and monitoring](./logs-traces-and-monitoring.md#server-and-infrastructure) |
| Run › Servers › Infrastructure           | Every Saha Textile container with its figures                                                              | The same                                                                                 |
| Run › Logs and traffic › Live logs       | Containers' logs                                                                                           | [Logs, traces and monitoring](./logs-traces-and-monitoring.md#live-logs)                 |
| Watch › Availability › Health            | One tile per part                                                                                          | [Logs, traces and monitoring](./logs-traces-and-monitoring.md#health-and-uptime)         |
| Watch › Problems › Alerts                | The rules for this computer                                                                                | [Alerts and push notifications](./alerts-and-push.md#rules-for-this-computer)            |
| Watch › Performance › APM, Traces        | The stack edge's request log, and the local trace store                                                    | [Logs, traces and monitoring](./logs-traces-and-monitoring.md#apm)                       |
| Run › Controls › Secrets                 | The environment's secret names                                                                             | [Secrets and rotation](./secrets-and-rotation.md)                                        |
| Ship › Code › Coverage (This Mac)        | The latest `pnpm coverage` of this copy                                                                    | [Coverage screen](./coverage.md)                                                         |

### Screens drawn from the helper's tools

These tabs are drawn by the product engine from the helper's fixed, read-only tools, with no key:

Processes, Server patches and links, Terminal, older log lines, Network, Database and drift, Search index, Photos, Switches, Drift, Issues, Incident room, Traces, Database monitor, Health failing, Uptime and journeys, Service goals, Dashboards, Payments, Who has access, Audit and Privacy requests.

## Figures the console keeps

| Figures                                 | Kept                                                         |
| --------------------------------------- | ------------------------------------------------------------ |
| The Mac's and the containers' readings  | 5-second points for 2 hours, then minute averages for 7 days |
| Request summaries per service and route | Minute summaries for 7 days                                  |
| Alerts that ended                       | 7 days                                                       |

`CONSOLE_COLLECT=off` stops the 5-second readings, the alert checks and the console's own checks.

## When the helper is not there

- A screen that needs the helper says so, with the steps to fix it ([Levels, menus and screen layout](./navigation-and-screens.md#when-something-fails)).
- The **Mac helper silent** alert fires after a minute without an answer.
- On the console's own server there is no helper. Anything that needs it answers "On the Mac only" ([The console on its own server](./console-on-its-own-server.md#on-the-mac-only)).

## Routes

### The console API

| Method | Path                                         | What it does                                              |
| ------ | -------------------------------------------- | --------------------------------------------------------- |
| GET    | `/api/local/helper`                          | Whether the Mac helper answers, and which dev servers run |
| GET    | `/api/local/mac`, `/api/local/docker`        | The Mac's and Docker's figures                            |
| GET    | `/api/local/shop-health`                     | The shop API's readiness                                  |
| GET    | `/api/local/history?source=&names=&minutes=` | A figure's history                                        |
| GET    | `/api/local/jobs`                            | Jobs run by the Mac helper                                |
| GET    | `/api/local/jobs/:id?after=`                 | One job's events after a position                         |
| POST   | `/api/local/run/:action`                     | Starts a job, after the device check                      |
| POST   | `/api/local/jobs/:id/stop`                   | Stops a job, after the device check                       |

### The helper's own routes

The console API is the helper's only caller. The helper answers `/health`, `/mac`, `/docker`, `/shop-health`, `/dev-servers`, `/logs`, `/jobs`, `/ops`, `/inspect/*`, `/coverage/*`, `/traces/*`, `/tracing/state`, `/git/branches`, `/git/file`, `/github/*`, `/secrets`, `/secrets/places`, `/secrets/save`, `/secrets/rotate`, `/agent-key`, `/server/*` (a new server's first-boot file, certificates, deploy identity, observer and host key), and `/layout/first-boot`, `/layout/server-keys` and `/layout/server-names`.

## Related pages

- [Run the Release Console and sign in](./running-and-signing-in.md)
- [Logs, traces and monitoring](./logs-traces-and-monitoring.md)
- [Console API and settings](./api-and-settings.md)
