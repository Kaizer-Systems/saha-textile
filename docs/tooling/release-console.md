---
title: Release Console
description: The single-operator dashboard for projects, repositories, releases, servers and cloud accounts; what it is made of, how it runs, the rules it keeps, a map of every screen and the pages that document each part.
status: implemented
audience: [operator, frontend, backend]
last_verified: '2027-01-02'
search_keywords: release console overview dashboard operator projects repositories releases servers fleet deploy rollback secrets cloudflare digitalocean github infisical mac helper server agent screens map
source_of_truth:
    - apps/release-console
    - apps/release-console-api
    - apps/release-console-agent
    - packages/release-console-contracts
    - .release-console.json
    - docker/release-console
    - docker/release-console-agent
    - scripts/release-console
    - scripts/deploy/move-part.sh
    - apps/api/src/ops/jobs-paused.controller.ts
    - .github/workflows/ci.yml
---

# Release Console

The Release Console is a private dashboard, with an account and a PIN for each person who uses it, for projects, their repositories, releases, servers and cloud accounts. From it the operator deploys and rolls back each environment, creates and watches servers, reads logs and traces, changes DNS and firewalls, and manages secret names. It runs as one Docker container on the operator's Mac, and the same image can run on a server behind Cloudflare Access. It is in English only.

This section is for the operator who releases and watches the platform from the console, and for developers who change the console itself. This page is its front door: which page documents each part, what the console is made of, the rules it keeps and where every screen is.

## Pages in this section

### Getting in

| Page                                                                                | What it answers                                                                                                 |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [Run the Release Console and sign in](./release-console/running-and-signing-in.md)  | Start, stop, signing in, accounts and profiles, a forgotten PIN, sessions, the reload banner, the installed app |
| [Devices, passkeys and the device check](./release-console/devices-and-passkeys.md) | The device list, adding a device, joining by QR code, the check before a change                                 |
| [Levels, menus and screen layout](./release-console/navigation-and-screens.md)      | The three levels, the top bar and rail, phone and tablet layouts, environment tags, Attention, loading          |

### Setting up

| Page                                                                        | What it answers                                                                            |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [Projects and repositories](./release-console/projects-and-repositories.md) | The model, the Add a project wizard, Connect, repository settings, `.release-console.json` |
| [Connections and keys](./release-console/connections-and-keys.md)           | Keys in Infisical, the key file, linking and checking a key, what each key needs           |
| [Secrets and rotation](./release-console/secrets-and-rotation.md)           | Secret names, saving values, GitHub secrets and variables, rotating passwords and keys     |

### Releasing

| Page                                                                             | What it answers                                                                       |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [Releases, approvals and rollback](./release-console/releases.md)                | Live deploy, waves, blank values, approving, a failed release, rollback, the calendar |
| [Code, pull requests and pipelines](./release-console/code-and-pull-requests.md) | The Code screen, pull requests, pipelines, job logs, dependencies, images             |
| [Coverage screen](./release-console/coverage.md)                                 | The coverage tree and map, a file's gaps and tests, running a test file               |

### Servers

| Page                                                                          | What it answers                                                                             |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Servers](./release-console/servers.md)                                       | Creating a server step by step, first boot, the observer, reaching a server, destroying one |
| [Layout and data moves](./release-console/layout-and-data-moves.md)           | Which server runs which parts, guideline checks, moving the database, Redis or search       |
| [Load balancing and scaling](./release-console/load-balancing-and-scaling.md) | Cloudflare's rotation, copies in traffic, scaling a part, scaling settings                  |
| [Fleet](./release-console/fleet.md)                                           | The live machine pages, the Live map, restarting a container                                |
| [The server agent](./release-console/server-agent.md)                         | What the agent reads and sends, frames, linking an agent, its settings                      |

### Watching

| Page                                                                              | What it answers                                                                    |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [Alerts and push notifications](./release-console/alerts-and-push.md)             | The rules, the Alerts screen, every push kind, quiet hours                         |
| [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md)    | Overview, services, live logs, APM, traces, the database monitor, health, uptime   |
| [Shop screens](./release-console/shop-screens.md)                                 | Job queues, schedules, switches, messages, client versions, search engines         |
| [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md) | The DigitalOcean, Cloudflare and Governance screens and the engine that draws them |

### Running and changing the console

| Page                                                                            | What it answers                                                                        |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [This Mac and the Mac helper](./release-console/this-mac-and-the-helper.md)     | The helper, its jobs and inspection tools, the screens that read this Mac              |
| [The console on its own server](./release-console/console-on-its-own-server.md) | Server mode, On the Mac only, two-step cloud changes, moving the console, Deploy tools |
| [Console API and settings](./release-console/api-and-settings.md)               | Who may call a route, the route index, the content security policy, every setting      |
| [Developing the Release Console](./release-console/developing-the-console.md)   | The packages, how a screen is built, where a change goes, checks and tests             |

## What it is made of

| Part          | Package                              | Where it runs                                                                     |
| ------------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| Console app   | `apps/release-console`               | Angular, client-only; served by the console's own API process                     |
| Console API   | `apps/release-console-api`           | NestJS on Fastify, with its own SQLite database                                   |
| Mac helper    | `scripts/release-console/runner.mjs` | Node on the Mac, `127.0.0.1:4419`; reads the Mac and Docker, runs the local stack |
| Server agent  | `apps/release-console-agent`         | One small read-only container on each server; sends signed figures to the console |
| Shared shapes | `packages/release-console-contracts` | zod schemas used by the app, the API and the agent                                |
| Image         | `docker/release-console/`            | One image, one container (app + API + database), `127.0.0.1:4400`                 |

```mermaid
flowchart LR
    Browser["Browser or installed app"] --> API["Console API + app<br/>one container"]
    API --> DB[("console.db<br/>SQLite")]
    API --> Helper["Mac helper<br/>127.0.0.1:4419"]
    Helper --> Mac["This Mac, Docker,<br/>the local stack"]
    Agent["Server agent<br/>one per server"] -- "signed frames" --> API
    API --> Vendors["GitHub, DigitalOcean,<br/>Cloudflare"]
    API --> Ops["Shop API<br/>/ops (its own key)"]
    Infisical[("Infisical")] -- "key file" --> API
```

The console is not part of the shop. The shop's apps never import it, and it asks the shop's API through the operations address alone, with a key of its own (`OPS_CONSOLE_TOKEN` on the shop's side). That key opens counts and statuses, and one change: the notice that background jobs are paused, which a Redis move puts up for an hour at most.

## Start it

```bash
pnpm console:up
```

From the repository's main folder, this writes the console's key file from Infisical with your own login, starts the Mac helper, builds and starts the container on `127.0.0.1:4400`, and waits until it answers. `pnpm console:down` stops both; the database volume is kept.

[Run the Release Console and sign in](./release-console/running-and-signing-in.md) has the full procedure, the first run and the lock.

## The rules the console keeps

| Rule                                      | What it means                                                                                                                                                                                                     |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An account and a PIN for each person      | Everyone signs in with their own email or login ID and a 6-digit PIN, and has the same full rights. Five wrong tries lock that account for 15 minutes                                                             |
| Every change asks again                   | Reading needs a session. Every change that reaches beyond the console asks for your PIN, your password or the device's passkey again: the **device check**                                                        |
| Keys never pass through the console       | Vendor keys are saved in Infisical and read from a key file. The console's database holds only links, and no answer of its API contains a key value                                                               |
| Secret values are never read              | Secrets screens show names and states only. A value typed for saving is handed on through standard input and never kept                                                                                           |
| Fixed commands only                       | The Mac helper runs a fixed list of commands: its read-only tools, and the jobs that start, stop and build on the Mac. It never runs a typed command. Each server's agent only reads, and takes no command at all |
| The container never holds Docker's socket | On the Mac the helper reads Docker for the console. On a server the agent reads it, through six read-only calls                                                                                                   |
| Everything is audited                     | Every change writes a line to the audit with the name of the person who made it, never with a password, a token or a secret's value                                                                               |
| Two steps on the server                   | On the console's own server, a change to servers, DNS, Cloudflare or a secret shows what it changes and waits 5 seconds before the device check, and every other device is told                                   |
| Refused by design                         | Removing the project's live domain, revoking the token the console uses, emptying a bucket, opening SSH or the database ports to the internet, load-testing production, and making a key or token                 |
| Figures are never invented                | A figure nothing measured is "—", never 0                                                                                                                                                                         |

## Map of the screens

A repository's menu holds the groups below. A screen's address is `/p/:project/r/:repo/<screen>`.

### Overview

| Screen       | What it shows                                                | Page                                                                                    |
| ------------ | ------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| **Overview** | The health orb, five live figures and a card per environment | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#overview) |

### Ship

| Menu     | Screen                       | What it is for                                                                         | Page                                                                                                                    |
| -------- | ---------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Code     | **Code**                     | The repository's files, history, branches, tags and releases                           | [Code, pull requests and pipelines](./release-console/code-and-pull-requests.md#the-code-screen)                        |
| Code     | **Pull requests**            | Open and closed pull requests, and each one's page                                     | [Code, pull requests and pipelines](./release-console/code-and-pull-requests.md#pull-requests)                          |
| Code     | **Pipelines**                | Workflow runs; starting and re-running one                                             | [Code, pull requests and pipelines](./release-console/code-and-pull-requests.md#pipelines)                              |
| Code     | **Job logs**                 | A finished job's log and its error lines                                               | [Code, pull requests and pipelines](./release-console/code-and-pull-requests.md#job-logs)                               |
| Code     | **Coverage**                 | How much of the code the tests run                                                     | [Coverage screen](./release-console/coverage.md)                                                                        |
| Release  | **Approvals**                | Deploys waiting for the operator                                                       | [Releases](./release-console/releases.md#approving-a-deploy)                                                            |
| Release  | **Live deploy**              | Starting and following a deploy                                                        | [Releases](./release-console/releases.md#live-deploy-on-a-server)                                                       |
| Release  | **Release steps**            | Each step of the release                                                               | [Releases](./release-console/releases.md#when-a-release-fails)                                                          |
| Release  | **What changed**             | What a promotion would carry                                                           | [Releases](./release-console/releases.md#what-changed)                                                                  |
| Release  | **Release impact**           | A release's hour before against its hour after                                         | [Releases](./release-console/releases.md#the-release-screens)                                                           |
| Release  | **Rollback**                 | The two ways back                                                                      | [Releases](./release-console/releases.md#rollback)                                                                      |
| Plan     | **Release calendar**         | The month's releases and freezes                                                       | [Releases](./release-console/releases.md#the-release-calendar)                                                          |
| Plan     | **Rehearsal**, **Load test** | A dress rehearsal and a load test started through GitHub (marked "appears when built") | [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md#screens-drawn-from-live-product-reads) |
| Packages | **Images and Marketplace**   | The repository's container images on GHCR                                              | [Code, pull requests and pipelines](./release-console/code-and-pull-requests.md#images-and-marketplace)                 |
| Packages | **Dependencies**             | Security alerts and how far packages are behind                                        | [Code, pull requests and pipelines](./release-console/code-and-pull-requests.md#dependencies)                           |

### Watch

| Menu         | Screen                  | What it is for                                                                            | Page                                                                                                                    |
| ------------ | ----------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Problems     | **Issues**              | Error lines of this Mac's stack grouped into issues                                       | [This Mac and the Mac helper](./release-console/this-mac-and-the-helper.md#screens-drawn-from-the-helpers-tools)        |
| Problems     | **Alerts**              | The rules, and what fires                                                                 | [Alerts and push notifications](./release-console/alerts-and-push.md#the-alerts-screen)                                 |
| Problems     | **Incident room**       | The shop API's state, the bad minutes of the last hours and a timeline that takes notes   | [This Mac and the Mac helper](./release-console/this-mac-and-the-helper.md#screens-drawn-from-the-helpers-tools)        |
| Performance  | **APM**                 | Requests, percentiles, errors and Apdex per service and route                             | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#apm)                                      |
| Performance  | **Traces**              | The slowest and failed requests, a request's waterfall, the service map                   | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#traces)                                   |
| Performance  | **Database monitor**    | Sizes, operation counts, slow-query shapes and index use                                  | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#database-monitor)                         |
| Performance  | **Shopper experience**  | Page speed and browser errors from Cloudflare Web Analytics (marked "appears when built") | [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md#screens-drawn-from-live-product-reads) |
| Availability | **Health**              | One tile per part                                                                         | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#health)                                   |
| Availability | **Uptime and journeys** | Each address's last 60 checks                                                             | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#uptime-and-journeys)                      |
| Availability | **Service goals**       | Goals over the last 7 days from this Mac's request log (marked "appears when built")      | [This Mac and the Mac helper](./release-console/this-mac-and-the-helper.md#screens-drawn-from-the-helpers-tools)        |
| —            | **Dashboards**          | The shop and the system on one page                                                       | [This Mac and the Mac helper](./release-console/this-mac-and-the-helper.md#screens-drawn-from-the-helpers-tools)        |

### Run

| Menu             | Screen             | What it is for                                                      | Page                                                                                                                    |
| ---------------- | ------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Servers          | **Fleet**          | The environment's machines and containers, live                     | [Fleet](./release-console/fleet.md#fleet-command)                                                                       |
| Servers          | **Scaling**        | Scaling settings and activity                                       | [Load balancing and scaling](./release-console/load-balancing-and-scaling.md#the-scaling-screen)                        |
| Servers          | **Live map**       | Every container and the connections between them                    | [Fleet](./release-console/fleet.md#live-map)                                                                            |
| Servers          | **Server agents**  | Each server's agent and its key                                     | [Fleet](./release-console/fleet.md#server-agents)                                                                       |
| Servers          | **Services**       | The parts map                                                       | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#services)                                 |
| Servers          | **Processes**      | A honeycomb of processes or containers by CPU                       | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#processes)                                |
| Servers          | **Infrastructure** | Every container with its figures                                    | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#server-and-infrastructure)                |
| Servers          | **Server**         | The machine's figures and history                                   | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#server-and-infrastructure)                |
| Servers          | **Terminal**       | The helper's fixed commands, their output masked                    | [This Mac and the Mac helper](./release-console/this-mac-and-the-helper.md#the-inspection-tools)                        |
| Load balancing   | **Load balancing** | How visitors are spread over servers and copies                     | [Load balancing and scaling](./release-console/load-balancing-and-scaling.md#the-load-balancing-screen)                 |
| Layout           | **Layout**         | Which server runs which parts                                       | [Layout and data moves](./release-console/layout-and-data-moves.md)                                                     |
| Logs and traffic | **Live logs**      | Several containers' logs in one stream                              | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#live-logs)                                |
| Logs and traffic | **Network**        | The containers' traffic, connections and outside services           | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#the-traffic-map)                          |
| Logs and traffic | **Cache and CDN**  | Cloudflare's cache hit rate and purge (marked "appears when built") | [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md#screens-drawn-from-live-product-reads) |
| Data             | **Database**       | MongoDB's rings, and its migrations                                 | [Logs, traces and monitoring](./release-console/logs-traces-and-monitoring.md#the-database-rings)                       |
| Data             | **Search index**   | Meilisearch's indexes and failed tasks                              | [This Mac and the Mac helper](./release-console/this-mac-and-the-helper.md#screens-drawn-from-the-helpers-tools)        |
| Data             | **Photos**         | The photo pipeline's queue                                          | [This Mac and the Mac helper](./release-console/this-mac-and-the-helper.md#screens-drawn-from-the-helpers-tools)        |
| Data             | **Job queues**     | Each background queue, and the nightly backups                      | [Shop screens](./release-console/shop-screens.md#job-queues)                                                            |
| Data             | **Schedules**      | Every job the shop runs by the clock                                | [Shop screens](./release-console/shop-screens.md#schedules)                                                             |
| Controls         | **Switches**       | The shop's message kill switches                                    | [Shop screens](./release-console/shop-screens.md#switches)                                                              |
| Controls         | **Secrets**        | Secret names, saving values, rotation                               | [Secrets and rotation](./release-console/secrets-and-rotation.md)                                                       |
| Controls         | **Drift**          | Staging against production (marked "appears when built")            | [This Mac and the Mac helper](./release-console/this-mac-and-the-helper.md#screens-drawn-from-the-helpers-tools)        |

### Cloud, Edge and Secrets

| Group                         | Screens                                                                         | Page                                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Cloud · DigitalOcean**      | Droplets (with Create droplet), and a screen per DigitalOcean product           | [Servers](./release-console/servers.md), [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md#digitalocean) |
| **Edge · Cloudflare**         | The account's screens and a screen per area of the domain, with Server rotation | [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md#cloudflare)                                            |
| **Secrets · Infisical Cloud** | Secrets, the same screen as Run › Controls › Secrets                            | [Secrets and rotation](./release-console/secrets-and-rotation.md)                                                                       |

### Shop

| Screen              | What it is for                                                          | Page                                                              |
| ------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **Payments**        | Whether each gateway answers, on this Mac (marked "appears when built") | [Shop screens](./release-console/shop-screens.md#payments)        |
| **Messages**        | Each channel's messages of the last 7 days                              | [Shop screens](./release-console/shop-screens.md#messages)        |
| **Client versions** | Which builds of the shop and admin still call in                        | [Shop screens](./release-console/shop-screens.md#client-versions) |
| **Search engines**  | The sitemap check and pages not found                                   | [Shop screens](./release-console/shop-screens.md#search-engines)  |

### Governance

| Screen                | What it is for                                      | Page                                                                                         |
| --------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Who has access**    | An access review                                    | [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md#governance) |
| **Audit**             | Every action, newest first                          | [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md#governance) |
| **Privacy requests**  | Cookie consent totals (marked "appears when built") | [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md#governance) |
| **Costs and quotas**  | DigitalOcean's usage, balance and invoices          | [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md#governance) |
| **Domains and email** | Certificates and each domain's TLS check            | [Cloud, edge and governance screens](./release-console/cloud-and-edge-screens.md#governance) |

### Console and project pages

| Level   | Pages                                                                                                                                             | Page                                                                                            |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Console | All projects, Add a project, Attention, Audit, Devices and alerts, Profile, Console settings                                                      | [Levels, menus and screen layout](./release-console/navigation-and-screens.md#the-three-levels) |
| Project | Overview, Repositories, Environments, Attention, Audit, Project settings (Connections, Repositories, Environments, Project menus, Remove project) | [Projects and repositories](./release-console/projects-and-repositories.md)                     |

## Where the data lives

| What                                                                                                                     | Where                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Accounts (names, pictures, PIN and password hashes, lock state), projects, key links, audit trail, stats and run history | `console.db` (SQLite) in the console's data folder: the Docker volume `saha_textile_release_console_data`, or `CONSOLE_DATA_DIR` |
| Key values                                                                                                               | Infisical only (`saha-textile-tools · prod · /release-console`), read by the console from its key file                           |
| Server figures while no console answers                                                                                  | Each agent's own volume, for 7 days                                                                                              |

## Checks

In CI, one job runs the console's tests at 100% coverage when its code changed, and another runs `pnpm check:console` (lint, types, tests and build) when the console's packages or shared setup files changed. The shop's own lint and type check leave its app, API and contracts out. The console's browser tests run with `pnpm e2e:console`. [Developing the console](./release-console/developing-the-console.md#checks) has the details.

## Limitations

- Every account has the same full rights. There are no roles, so nobody can be given a view-only account.
- It is in English only.
- Screens exist for GitHub, DigitalOcean, Cloudflare and Infisical Cloud. Another vendor can be chosen for a repository and shows **Screens later**.
- Traces, the helper's inspection tools and Live deploy's Local tab read the Mac only.
- Eight screens carry the "appears when built" chip: Rehearsal, Load test, Shopper experience, Service goals, Cache and CDN, Drift, Payments and Privacy requests.

## Where to go next

- [Deployment overview](../deployment/overview.md): the images and stacks the console releases.
- [Release pipeline](../deployment/release-pipeline.md): how a change reaches the point where the console deploys it.
- [Deploy and recovery](../deployment/deploy-and-recovery.md): what a deploy and a rollback do on the server.
- [Server scaler](../deployment/server-scaler.md): the program on each server behind the console's scaling screens.
- [Operations overview](../operations/overview.md): the runbooks for secrets, settings and backups.
