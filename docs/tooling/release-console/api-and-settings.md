---
title: Console API and settings
description: Reference for the Release Console's own API; how it is served, who may call a route, the session and confirm headers, the three answers of a vendor read, an index of every route group with the page that documents it, the content security policy and every setting the API reads.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: release console api routes session header x-console-session x-console-idle x-console-confirm cors content security policy csp settings environment variables CONSOLE_API_PORT CONSOLE_ORIGIN CONSOLE_DATA_DIR CONSOLE_KEYS_FILE CONSOLE_RUNNER_URL CONSOLE_COLLECT vendor answer not connected
source_of_truth:
    - apps/release-console-api/src/main.ts
    - apps/release-console-api/src/app.module.ts
    - apps/release-console-api/src/lock/session.guard.ts
    - apps/release-console-api/src/lock/who.interceptor.ts
    - apps/release-console-api/src/lock/cloud-routes.ts
    - apps/release-console-api/src/app-files
    - apps/release-console-api/src/health/health.controller.ts
    - apps/release-console-api/src/common/parse.ts
    - apps/release-console-api/src/server-mode/server-env.ts
    - apps/release-console-api/src/keys/console-key-names.ts
    - apps/release-console/src/app/data/console-api.ts
    - packages/release-console-contracts/src
    - docker/release-console/compose.yaml
    - docker/release-console/server.compose.yaml
---

# Console API and settings

The Release Console has its own API (`apps/release-console-api`, NestJS on Fastify, with its own SQLite database). It is separate from the shop's API and shares no code path with it. This page is the reference for how that API is called and configured. The routes themselves are documented on the page of the screens that use them; the index below says where.

## How the API is served

- Inside its image the API also serves the app, on one address (port 4400).
- On the Mac it is published on `127.0.0.1` only.
- It accepts browser requests only from the console page (`CONSOLE_ORIGIN`), with the methods GET, POST, PUT and DELETE and only the `content-type`, `x-console-session`, `x-console-idle` and `x-console-confirm` headers.
- Request bodies and every answer the app reads are parsed with the shared zod schemas of `packages/release-console-contracts`.
- A request body may be up to 40 MB, so a file of up to 25 MB can be sent as base64 for a commit or a release.

## Who may call a route

Every route needs an unlocked session unless it is marked open.

| Kind                  | What it needs                                                                                                                                             | Examples                                                                                                                                                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Open                  | Nothing                                                                                                                                                   | `GET /api/health`, `/api/lock/*`, a person's photo, the page a joining code opens, the passkey sign-in, joining a device, a notification's own buttons, `POST /api/agent/frames`, `GET /api/console/move/state`, the app's own files |
| Session               | The `x-console-session` header                                                                                                                            | Every read                                                                                                                                                                                                                           |
| Device check          | A session, and `pin` in the body: the PIN or password of the person asking, or a passkey's one-time code                                                  | Every change that reaches beyond the console                                                                                                                                                                                         |
| Confirm token         | On the console's own server: a device check, and the `x-console-confirm` header from 5 seconds after its preview                                          | Every cloud change                                                                                                                                                                                                                   |
| The Mac's Fleet token | On the console's own server: an Access token whose Client ID is `CONSOLE_ACCESS_READER_ID`. It reaches these routes without a session, and no other route | The agents' reads, an agent key offer and its state, the move's state                                                                                                                                                                |

A session belongs to one account, and every audit line a request writes carries that person's name. The app sends the seconds since the person last touched the page in `x-console-idle`; a caller that leaves it out counts as active at that moment.

A `401` sends the app back to the sign-in. On the console's own server, every request except `GET /api/health` must also carry Cloudflare's signed Access header.

The details are in [Run the Release Console and sign in](./running-and-signing-in.md), [Devices, passkeys and the device check](./devices-and-passkeys.md) and [The console on its own server](./console-on-its-own-server.md#cloud-changes-in-two-steps).

## What a vendor read answers

Every read of a vendor answers one of three shapes, so a screen can say why it has no data.

| `state`         | Holds               | The screen shows                                |
| --------------- | ------------------- | ----------------------------------------------- |
| `ok`            | `readAt` and `data` | The data                                        |
| `not-connected` | `message`           | **Not connected**, with a button to Connections |
| `error`         | `message`           | The vendor's reason                             |

No answer ever contains a key value.

## Route index

| Routes                                                                                                                                                   | Area                               | Documented in                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------- |
| `/api/health`, `/api/lock/*`, `/api/accounts*`                                                                                                           | Health, signing in, accounts       | [Run the Release Console and sign in](./running-and-signing-in.md#sign-in-routes) |
| `/api/devices/*`                                                                                                                                         | Devices, passkeys, joining         | [Devices, passkeys and the device check](./devices-and-passkeys.md#routes)        |
| `/api/push/*`, `/api/local/alerts*`                                                                                                                      | Push and alerts                    | [Alerts and push notifications](./alerts-and-push.md#routes)                      |
| `/api/projects`, `/api/projects/:id/repositories*`, `/api/repository-*`, `/api/local/github/*`, `/api/audit`                                             | Projects and repositories          | [Projects and repositories](./projects-and-repositories.md#routes)                |
| `/api/key-source`, `/api/projects/:id/keys*`, `/api/projects/:id/slots`                                                                                  | Keys                               | [Connections and keys](./connections-and-keys.md#routes)                          |
| `/api/attention`, `/api/projects/:id/attention`, `…/env-tags`                                                                                            | Attention, environment tags        | [Levels, menus and screen layout](./navigation-and-screens.md)                    |
| `…/server-deploy/:env*`, `…/releases`, `…/freezes/:env`, `/api/local/run/*`, `/api/local/jobs*`                                                          | Deploys and local jobs             | [Releases, approvals and rollback](./releases.md#routes)                          |
| `/api/local/secrets*`, `…/rotation/:env*`                                                                                                                | Secrets and rotation               | [Secrets and rotation](./secrets-and-rotation.md#routes)                          |
| `…/cloud/:slot/catalog`, `…/droplet-jobs*`, `/api/projects/:p/ssh-emails`                                                                                | Servers                            | [Servers](./servers.md#routes)                                                    |
| `…/layout/:env*`                                                                                                                                         | Layout and data moves              | [Layout and data moves](./layout-and-data-moves.md#routes)                        |
| `…/balancing/:env*`, `…/scaling/:env*`                                                                                                                   | Load balancing and scaling         | [Load balancing and scaling](./load-balancing-and-scaling.md#routes)              |
| `/api/local/mac`, `/docker`, `/container*`, `/cores`, `/disk`, `/links`, `/history*`, `…/server-restart/:env*`                                           | Fleet and restarts                 | [Fleet](./fleet.md#routes)                                                        |
| `/api/agent/*`, `/api/agents*`                                                                                                                           | The server agent                   | [The server agent](./server-agent.md#routes)                                      |
| `/api/local/logs`, `/requests`, `/traces*`, `/tracing`, `/db-report`, `…/server-state/:env*`, `…/families/overview`, `/checks`, `/releases`, `/database` | Logs, traces and monitoring        | [Logs, traces and monitoring](./logs-traces-and-monitoring.md#routes)             |
| `…/ops/:env/:kind`, `/api/local/client-builds`, `/not-found`, `/seo/sitemap-check`, `…/families/backups`, `/switches`                                    | Shop screens                       | [Shop screens](./shop-screens.md#routes)                                          |
| `…/github/code/*`, `…/github/pulls*`, `…/github/runs`, `…/security`, `…/families/outdated`, `/images`, `/job-log`, `/pipelines`                          | GitHub screens                     | [Code, pull requests and pipelines](./code-and-pull-requests.md#routes)           |
| `…/coverage/*`                                                                                                                                           | Coverage                           | [Coverage screen](./coverage.md#routes)                                           |
| `/api/product-screens`, `…/products/:screen/*`, `…/cloud/:slot/droplets`, `/account`, `…/edge/:slot/*`, the other `…/families/*`                         | Cloud, edge and governance         | [Cloud, edge and governance screens](./cloud-and-edge-screens.md#routes)          |
| `/api/local/helper`, `/api/local/shop-health`, `/api/local/services`, `/api/local/readiness`                                                             | This Mac                           | [This Mac and the Mac helper](./this-mac-and-the-helper.md#routes)                |
| `/api/console/mode`, `/api/cloud-change`, `/api/console/move*`                                                                                           | Server mode and moving the console | [The console on its own server](./console-on-its-own-server.md#routes)            |

`…` stands for `/api/projects/:p/repos/:r`. Any other GET is answered with the app's own files.

## Content security policy

The console's page allows only its own address for scripts, styles, fonts, API calls, live streams, the service worker and the manifest.

| Directive                    | Allows                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default-src`                | The console itself                                                                                                                                                                                                                                                                                                                        |
| `script-src`                 | The console itself. No `eval`: zod runs jitless                                                                                                                                                                                                                                                                                           |
| `style-src`                  | The console itself, and styles written inline by the app                                                                                                                                                                                                                                                                                  |
| `img-src`                    | The console itself, `data:`, `blob:`, Iconify, and GitHub's image hosts for README, pull request and comment pictures (`github.com` user-attachments and `/raw/`, `camo.githubusercontent.com`, `raw.githubusercontent.com`, `user-images.githubusercontent.com`, `private-user-images.githubusercontent.com`, `github.githubassets.com`) |
| `font-src`                   | The console itself                                                                                                                                                                                                                                                                                                                        |
| `connect-src`                | The console itself and Iconify                                                                                                                                                                                                                                                                                                            |
| `worker-src`, `manifest-src` | The console itself                                                                                                                                                                                                                                                                                                                        |
| `form-action`                | The console itself                                                                                                                                                                                                                                                                                                                        |
| `object-src`                 | Nothing                                                                                                                                                                                                                                                                                                                                   |
| `base-uri`                   | The console itself                                                                                                                                                                                                                                                                                                                        |
| `frame-ancestors`            | Nothing: the console cannot be framed                                                                                                                                                                                                                                                                                                     |

A provider whose logo Iconify lacks shows its name.

## Settings

### The API

| Setting                     | Default                                                                            | Meaning                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `CONSOLE_API_PORT`          | `4410` (`4400` in the image)                                                       | The port the API listens on                                                     |
| `CONSOLE_HOST`              | `127.0.0.1` (`0.0.0.0` inside the image)                                           | The address it listens on                                                       |
| `CONSOLE_ORIGIN`            | `http://localhost:4400`                                                            | The console page's address: the only origin browser calls are accepted from     |
| `CONSOLE_DATA_DIR`          | `~/Library/Application Support/Release Console` (`/data` in the image)             | The data folder: `console.db`, the repository copies, the check history         |
| `CONSOLE_APP_DIR`           | Unset; `/app/public` in the image                                                  | The built app the API serves. Unset, the API serves no app                      |
| `CONSOLE_KEYS_FILE`         | `docker/release-console/env/console.env` (`/run/secrets/console.env` in the image) | The key file                                                                    |
| `CONSOLE_RUNNER_URL`        | `http://127.0.0.1:4419` (`http://host.docker.internal:4419` in the image)          | The Mac helper's address                                                        |
| `CONSOLE_RUNNER_TOKEN_FILE` | `docker/release-console/env/runner-token`                                          | The helper's token                                                              |
| `CONSOLE_COLLECT`           | On                                                                                 | `off` stops the 5-second figures, the alert checks and the console's own checks |
| `CONSOLE_STACK_PREFIX`      | `saha-textile`                                                                     | The prefix of the stack's container names                                       |
| `CONSOLE_LOCAL_READY_URL`   | `http://localhost:4000/health/ready`                                               | The shop API's readiness address on this computer                               |
| `CONSOLE_LAYOUT_CODE`       | This checkout's copy; `/app/layout-code` in the image                              | Where the API loads the deploy's layout code from                               |
| `CONSOLE_PUBLIC_URL`        | Unset                                                                              | The console's public address, written into the key file by `pnpm console:env`   |

### Compose on the Mac

| Setting               | Default                              | Meaning                                 |
| --------------------- | ------------------------------------ | --------------------------------------- |
| `CONSOLE_PORT`        | `4400`                               | Port on `127.0.0.1`                     |
| `CONSOLE_RUNNER_PORT` | `4419`                               | The Mac helper's port                   |
| `CONSOLE_IMAGE`       | `saha-textile-release-console:local` | Image to run, for example a GHCR digest |

### Server mode, keys and push

- The server-mode groups (`CONSOLE_MODE`, `CONSOLE_ACCESS_*`, `CONSOLE_INFISICAL_*`, `CONSOLE_FLEET_*`) and the server's Compose settings (`CONSOLE_MEMORY`, `CONSOLE_HEAP_MB`, `CONSOLE_DATA_PATH`) are in [The console on its own server](./console-on-its-own-server.md#settings-on-the-server).
- The key names in the key file are in [Connections and keys](./connections-and-keys.md#the-keys).
- The push key pair (`CONSOLE_PUSH_*`) is in [Alerts and push notifications](./alerts-and-push.md#how-push-is-sent).
- The agent's settings are in [The server agent](./server-agent.md#its-settings).

Tests point `CONSOLE_DATA_DIR` and `CONSOLE_KEYS_FILE` at temporary files, so they never touch real data and never use a real token.

## Related pages

- [Developing the console](./developing-the-console.md)
- [Release Console overview](../release-console.md)
