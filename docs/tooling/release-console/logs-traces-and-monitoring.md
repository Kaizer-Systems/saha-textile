---
title: Logs, traces and monitoring
description: The Overview, Run and Watch screens that read a running environment in the Release Console; services, machine figures, live logs, the traffic map, APM, traces and how tracing is turned on, the database monitor, health, uptime and the console's own checks, on this Mac and on a server.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-26'
search_keywords: release console overview health orb services parts map server infrastructure processes live logs request id traffic map apm p95 apdex traces victoriatraces tracing diagnose database monitor slow queries health uptime checks check-history observer digitalocean monitoring
source_of_truth:
    - apps/release-console/src/app/screens/overview-screen.ts
    - apps/release-console/src/app/screens/services-screen.ts
    - apps/release-console/src/app/screens/local-screens.ts
    - apps/release-console/src/app/screens/fleet-logs.ts
    - apps/release-console/src/app/screens/apm-screen.ts
    - apps/release-console/src/app/screens/traces-screen.ts
    - apps/release-console/src/app/screens/db-monitor.ts
    - apps/release-console/src/app/screens/server-state.ts
    - apps/release-console/src/app/screens/families
    - apps/release-console-api/src/families
    - apps/release-console-api/src/local
    - apps/release-console-api/src/servers/server-state.controller.ts
    - apps/release-console-api/src/products/watch.ts
    - apps/release-console-api/src/products/run.ts
    - scripts/release-console/tracing.mjs
    - scripts/release-console/inspect.mjs
    - docker/production/bin/observe.sh
---

# Logs, traces and monitoring

These screens answer "what is the environment doing?": which parts run, what the machines use, what the logs say, how fast requests are and where their time goes. Each reads this Mac through the Mac helper, or a server through its agent, its read-only observer and DigitalOcean's monitoring. The live machine pages are described in [Fleet](./fleet.md), and alerts in [Alerts and push notifications](./alerts-and-push.md).

## Where each screen reads

| Environment   | Source                                                                                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| This computer | The Mac helper: the Mac, Docker, container logs, the stack edge's request log, the local trace store and the local MongoDB ([This Mac and the Mac helper](./this-mac-and-the-helper.md))                                  |
| A server      | Its agent's frames; its containers and their last 15 minutes of masked log lines through the observer; the machine's CPU, memory and disk from DigitalOcean's monitoring; the shop's queues from the API's `/ops` address |

On an environment that runs on a cloud, a screen that reads only this Mac says that no server is linked for it.

## Overview

The repository's Overview carries one block of shared pieces under its title.

- **The health orb** counts every container read: this Mac's, and each server's that its agent sent within two minutes.
- **Five figures** beside it:
    - requests a second: each environment's over the minutes its agents covered, added up;
    - p95 response: "the slowest minute's p95 · last 5 min", as the agents send one p95 a minute;
    - errors from the servers' edges over five minutes;
    - the containers up;
    - the open alerts, with the newest alert's title.
- The first three say "comes with the server agent" until an agent sends requests. The containers and the alerts carry their last 40 checks.
- **A card per environment.** This Mac with its memory ring ("—" in the ring where nothing measured the memory), CPU, disk and the shop API's answer (the stack's API when the stack runs, else the one `pnpm dev` serves). A server environment with its server's figures while its agent sends, **SILENT** with the time it last sent, or **NO SERVER**. Each card carries its environment's last 60 checks.

The phone shows the orb first, with this Mac's memory and CPU and the open alerts under it.

## Services, machines and processes

### Services

**Services** opens with the **parts map**: each part from the repository file, joined to its container by its compose service name, with its state and health. The file is read again every minute and the containers every 5 seconds.

### Server and Infrastructure

| Screen               | On this Mac                                                                                                                                                                     | On a server                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Server** (Metrics) | CPU, memory (in use, compressed, wired), swap, load, the start-up disk and network rates, Docker's virtual machine, and history charts for 15 minutes, an hour, a day or a week | The server's CPU, memory and disk from DigitalOcean's monitoring |
| **Infrastructure**   | Every Saha Textile container with its state, CPU, memory against its limit, network and disk rates and processes. A click shows its last hour                                   | Its containers through the observer                              |

Both draw each core's busy share as bars, red from 85% and amber from 60%, beside the disk donut. On this Mac the helper reads the cores from Node, half a second apart; on a server they come from its agent.

### Processes

**Processes** draws a honeycomb coloured by each cell's current CPU: the chosen container's processes on **Live metrics**, the containers on **CPU profile**.

## Live logs

**Run › Logs and traffic › Live logs** merges several containers into one stream, each in its own colour, oldest first by their own time, which it shows in India's time. Docker stamps UTC, and a time inside a line's own words stays as the app wrote it.

- **The title row** counts errors, warnings and info lines over the last hour (pressing one shows or hides that level), finds a request id, words or `/a regex/`, and pauses with the count of lines that arrived meanwhile.
- **Lines per minute** over the hour, with errors in red.
- **The streams**: front ends and the API to start with. Press one to follow it or not.
- **Saved views**: three to start with. **+ Save this view** keeps the Find and levels on the device.

| Tab                      | Shows                                     |
| ------------------------ | ----------------------------------------- |
| **Following**            | The live stream, followed every 3 seconds |
| **Errors only**          | Errors and warnings                       |
| **One request**          | One request's lines, from a request id    |
| **Scrolled back**        | Docker's kept log                         |
| **Past hour, yesterday** | Docker's kept log for an earlier span     |

`?container=` opens on one container, and `?tab=errors` on errors and warnings.

The apps' JSON lines and the edge's request lines are read into time, level, source and message. On a server's environment the lines come through its read-only observer, every line masked on the server, whichever part wrote it. Of a request's errors Nginx writes the critical ones only, so a slow or refused request is read from the request lines.

The phone shows stream chips, an errors chip and the stream. Tapping a line opens it whole.

### From a log line to its trace

A request id opens its trace in Watch › Performance › Traces. `GET /api/local/traces/request/:id` searches the shop's traces of the last day for any span tagged with that request id, so the API call a shop page made is found too. On a server, or when no trace carries it, the id shows only that request's lines.

## The traffic map

**Run › Logs and traffic › Network** draws the live map of the containers' traffic: the machine at the left, a box a running container with what it received and sent since it started, and a dotted line to each, the thicker the more it moved, violet to MongoDB, Redis and Meilisearch.

This Mac's figures come from Docker through the helper every 5 seconds. On a server environment the screen draws a map a server from its agent's latest frame.

## APM

**Watch › Performance › APM** has two tabs.

| Tab              | Shows                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Services**     | p95 and server-error charts, and per service requests a minute, p50, p95, p99, errors and Apdex, with the slowest routes |
| **One endpoint** | A route's calls, percentiles, errors and time histogram                                                                  |

### How APM is measured

The console reads the stack edge's request log once a minute through the Mac helper and keeps minute summaries per service and route for 7 days: requests, client and server errors, and a latency histogram from which p50, p95, p99 and Apdex (0.5 s target) are worked out.

- Routes drop query strings, IDs and anything containing `@`.
- The request lines themselves are never kept.
- The times are each request's total at the edge. Where the time went inside a request is shown by Traces.

A server environment's figures come from its agents' edge figures.

### The 24-hour charts and release flags

For the environment on the top bar over the last 24 hours, APM draws p95 response (the minutes with requests only: a quiet stretch is left out, never drawn as 0 ms) and requests a minute.

Each chart carries a violet flag at every release of the last seven days: a server environment's release tags (`<environment>-<date>-<time>-<commit>`, drawn as `staging-20261206-2214`), and this computer's passed local pipelines, named and said in India time. Hovering a flag says what the release brought: how many commits since the release before, and the newest three's first lines. The request log's own p95 and server-error charts carry this computer's flags too.

## Traces

**Watch › Performance › Traces** reads the local VictoriaTraces (on `127.0.0.1:10428`) through the Mac helper.

| Tab             | Shows                                          |
| --------------- | ---------------------------------------------- |
| **Slowest**     | The slowest requests of the last hour          |
| **Errors**      | The failed requests of the last hour           |
| **Waterfall**   | One request's spans                            |
| **Service map** | Which service calls which                      |
| **Diagnose**    | What stands out in one request, by fixed rules |

**Diagnose** names: the span that took most of the request, a call repeated three or more times, a slow database call, and an outside call far over its usual time.

Traces appear within half a minute.

### Turn tracing on for this Mac

On the Local tab, **Turn tracing on for this Mac** (with the device check) does the whole setup as one run, shown line by line in the Output panel:

1. It starts only the trace store (the stack's `traces` service, profile `tracing`). The store keeps 7 days of traces, in at most 2 GiB.
2. It writes the store's address, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://127.0.0.1:10428/insert/opentelemetry/v1/traces`, into `apps/api/.env.overrides`, and into `apps/api/.env` in place. The address is this Mac's own and not a secret, so it is not kept in Infisical.
3. It gives the local stack its own address inside Docker, then restarts the stack's API, worker and shop if they are running.
4. It waits up to a minute and names the apps that sent their first traces.

While tracing is on, a **Sending** list names any app that is not sending, and why.

- An API or shop started in a terminal is never stopped by the console. It sends from its next start.
- The shop's Vite dev server is never traced.
- **Turn tracing off** removes the address, restarts the stack's apps and stops the store. Recorded traces stay until they are 7 days old.
- If the store stops by itself (Docker or the Mac restarted), **Start it again** restarts it.

## The database

### Database monitor

**Watch › Performance › Database monitor** reads a database report: sizes, operation counts, slow-query shapes with every value shown as `?`, and index use.

| Where    | How                                                                                                                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A server | `observe.sh db-report` with the read-only monitor login                                                                                                                 |
| This Mac | The **Top queries** tab runs the same report against this Mac's MongoDB (`127.0.0.1:27018`) through the Mac helper, with the local monitor login `saha_textile_monitor` |

On this Mac the helper reads the monitor's password from `docker/dev-secrets/mongo-monitor-password` and passes it to `mongosh` on standard input, so the password never reaches the browser or a process list. Without that file, the tab says to run `pnpm secrets:setup-local -- --monitor-only`.

### The database rings

**Run › Data › Database** and the Database monitor draw three rings:

- MongoDB's open connections against all it can take;
- the share of pages its WiredTiger cache found among those asked for since it started;
- the replica set's healthy members, chipped with the member state. A replica set that lists no members has the empty ring.

The page reads them once a minute while its tab is in front, never in a hidden tab, and the console API keeps each report a minute. This Mac's figures come from the helper's MongoDB report on the shop's own MongoDB container. A server's come from `observe.sh db-report` with the read-only monitor login, which gives the connections and how long MongoDB has run; its cache and members rings say "—".

## Health and uptime

### Health

**Watch › Availability › Health** shows one tile per part: Docker, each container, the shop API under `pnpm dev` and under the stack. Each part is a row of its last 60 checks.

### Uptime and journeys

Each address on **Checks** carries its last 60 checks under it:

| Colour | Meaning              |
| ------ | -------------------- |
| Green  | Answered under 3 s   |
| Amber  | Answered more slowly |
| Red    | Failed               |
| Grey   | Before a check       |

### The console's own checks

Once a minute (not when `CONSOLE_COLLECT=off`) the console checks:

- every address Uptime lists;
- this computer's stack API and its containers;
- each Health part;
- the open alerts;
- each environment's servers: an agent that sent within two minutes passes, a silent one fails.

It also records each server's nightly backup as its agent reports it.

| Kept                   | How much           |
| ---------------------- | ------------------ |
| Results of each check  | The last 60        |
| Backups of each server | Its last 30 nights |

They live in `check-history.json` in the console's data folder (owner-only), written at most every five minutes and when the API stops, through a temporary file renamed over it. A check nothing ran for a day (a container that is gone) and a server with no backup in 30 days are forgotten. A write that fails, or a check that throws, is logged and the console keeps running. Uptime's **Checks** tab also records the checks it makes when it opens.

## What a piece shows when nothing was read

A piece draws only what was read: a figure nothing measured is "—", a ring nothing filled stays empty and reads "—", and a check that has not run is a grey beat. The phone draws the same pieces one per row.

## Limitations

- Traces are read on this Mac only. A server's tab shows a note in their place.
- A server's Database monitor gives no cache or members figure.
- The helper's screens (Processes, Terminal, older log lines, Search index, Photos and others) read this Mac only.

## Routes

| Method | Path                                                      | What it does                                                                                                                     |
| ------ | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/local/services?repo=`, `/api/local/readiness?repo=` | The repository's containers on this computer; the shop API's readiness for the shop's own stack, `unknown` for others            |
| GET    | `/api/local/helper`, `/api/local/shop-health`             | Whether the Mac helper answers (and which dev servers run); the shop API's readiness                                             |
| GET    | `/api/local/logs?container=&tail=&since=`                 | A Saha Textile container's log                                                                                                   |
| GET    | `/api/local/requests?minutes=`                            | Per service and route from the edge's request log: requests a minute, p50, p95, p99, error rates, Apdex, and a per-minute series |
| GET    | `/api/local/traces`, `/api/local/traces/:id`              | The slowest and the failed requests; one request's waterfall and diagnosis                                                       |
| GET    | `/api/local/traces/request/:id`                           | The trace a log line's request id belongs to: `{ id }`, null when none carries it                                                |
| GET    | `/api/local/tracing`                                      | The tracing switch's state on this Mac                                                                                           |
| POST   | `/api/local/run/tracing-on`, `/api/local/run/tracing-off` | Turns tracing on or off, after the device check                                                                                  |
| GET    | `/api/local/db-report`                                    | The database report on this Mac                                                                                                  |
| GET    | `/api/projects/:p/repos/:r/server-state/:env`             | A server environment's state: its containers, machine figures and queues                                                         |
| GET    | `/api/projects/:p/repos/:r/server-state/:env/logs`        | One service's log lines through the observer                                                                                     |
| GET    | `/api/projects/:p/repos/:r/server-state/:env/db-report`   | The database report through the observer; answers `{ error }` when the server has no monitor login                               |
| GET    | `/api/projects/:p/repos/:r/families/overview`             | The Overview's pieces                                                                                                            |
| GET    | `/api/projects/:p/repos/:r/families/checks?ids=`          | The last results of the checks named in `ids` (up to 100)                                                                        |
| GET    | `/api/projects/:p/repos/:r/families/releases?env=`        | APM's release flags                                                                                                              |
| GET    | `/api/projects/:p/repos/:r/families/database?env=`        | The database rings                                                                                                               |

## Related pages

- [Fleet](./fleet.md)
- [Alerts and push notifications](./alerts-and-push.md)
- [This Mac and the Mac helper](./this-mac-and-the-helper.md)
- [Readiness, testing and observability](../../backend/readiness-testing-and-observability.md)
