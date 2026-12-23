---
title: Run the Release Console and sign in
description: Start and stop the Release Console on the Mac, set its PIN, unlock it, and understand its sessions, the device check before every change, the reload banner and the installed app.
status: implemented
audience: [operator, frontend, backend]
last_verified: '2026-12-23'
search_keywords: release console start stop console:up console:down console:logs console:env pin password lock screen session x-console-session lock-out device check reload banner installed app pwa service worker manifest mac helper runner
source_of_truth:
    - scripts/release-console/up.mjs
    - scripts/release-console/env.mjs
    - scripts/release-console/runner.mjs
    - docker/release-console/compose.yaml
    - docker/release-console/README.md
    - apps/release-console-api/src/lock
    - apps/release-console-api/src/health/health.controller.ts
    - apps/release-console/src/app/pages/lock-page.ts
    - apps/release-console/src/app/shared/pin-boxes.ts
    - apps/release-console/src/app/data/session.ts
    - apps/release-console/src/app/data/version-watch.ts
    - apps/release-console/src/app/pwa
    - apps/release-console/src/service-worker
    - apps/release-console/public/manifest.json
---

# Run the Release Console and sign in

The Release Console runs as one Docker container on the operator's Mac, beside a small helper process that reads the Mac and Docker for it. This page covers starting and stopping it, the PIN and password that guard it, how sessions end, and how the console behaves as an installed app. For the console on a server, see [The console on its own server](./console-on-its-own-server.md).

## Before you begin

- Docker Desktop is running.
- The Infisical command line is signed in with your own login. The console's keys are read with it; no machine identity is used.
- You are in the repository's main folder. The Mac helper drives the local stack and the local pipeline in its own checkout, so it refuses to start from a git worktree.

## Start, stop and follow the log

```bash
pnpm console:up
```

`pnpm console:up` does four things in order:

1. It writes the console's key file from Infisical (`pnpm console:env`). When Infisical does not answer, the last key file is kept and the run says so.
2. It starts the Mac helper on `127.0.0.1:4419`, unless one already answers there. The helper's log is `docker/release-console/runner.log`.
3. It builds and starts the console container on `127.0.0.1:4400`.
4. It waits until the console answers.

| Command             | What it does                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `pnpm console:up`   | Key file, Mac helper, build, start, wait until the console answers                                         |
| `pnpm console:down` | Stops the container and the Mac helper. The database volume is kept                                        |
| `pnpm console:logs` | Follows the container's log (the last 200 lines, then live)                                                |
| `pnpm console:env`  | Writes the key file again after a key changed in Infisical. The console reads the file whenever it changes |
| `pnpm console`      | Runs the app (Vite, port 4400) and the API (port 4410) without Docker, for work on the console itself      |

Under `pnpm console` the app finds its API at its own port plus 10.

### What runs on the Mac

| Part              | Where                                                          | Notes                                                                                               |
| ----------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Console container | `saha-textile-release-console`, `127.0.0.1:4400`               | The app and the API in one Node process. Read-only file system, no capabilities, 1 GB memory limit  |
| Database          | volume `saha_textile_release_console_data`, `/data/console.db` | Projects, key links, PIN and password hashes, the lock state, the audit trail, figures, run history |
| Mac helper        | `scripts/release-console/runner.mjs`, `127.0.0.1:4419`         | Reads the Mac and Docker, container logs, and runs the local stack and `pnpm pipeline:local`        |

The container never holds the Docker socket. It reaches the helper at `host.docker.internal:4419` with the token in `docker/release-console/env/runner-token`, which the helper writes on its first start.

### Files in `docker/release-console/env/`

The folder is ignored by git and never copied into an image.

| File           | Written by                                                           | Read by                                                      |
| -------------- | -------------------------------------------------------------------- | ------------------------------------------------------------ |
| `console.env`  | `pnpm console:env`, from Infisical, with your own login              | The console, mounted read-only at `/run/secrets/console.env` |
| `runner-token` | The Mac helper, on its first start                                   | The helper and the console (read-only mount)                 |
| `runner.pid`   | `pnpm console:up`                                                    | `pnpm console:down`                                          |
| `tunnel.env`   | `pnpm console:tunnel start` (see the console on its own server page) | Compose, as the console's Cloudflare Access settings         |
| `tunnel-token` | `pnpm console:tunnel start`                                          | The `tunnel` service, mounted read-only                      |

[Connections and keys](./connections-and-keys.md) describes the key file and where each key comes from.

## The first run

The console starts with no PIN and no projects.

1. Open `http://localhost:4400`. The lock screen asks for a 6-digit PIN.
2. Type the PIN, then type it again to confirm.
3. The console opens on **All projects**. Add the first project with **Add a project** ([Projects and repositories](./projects-and-repositories.md)).

Nothing is imported on its own. If the data folder holds a `console.json` and an `audit.jsonl`, the console imports them once on its first start and renames them `*.imported`.

## The lock screen

The console opens behind the PIN. A password can be added in Console settings; the lock screen then offers **PIN** and **Password**, opening with the one chosen there. On a device with a passkey, the passkey is offered first ([Devices, passkeys and the device check](./devices-and-passkeys.md)).

| Rule         | Detail                                                                                                                                                                                                                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The PIN      | Six digits, typed straight into six boxes. The first box takes the keyboard when the screen opens. Each digit moves to the next box, Backspace goes back, the arrow keys move between boxes, and a pasted or autofilled PIN spreads over the boxes. The sixth digit submits                                |
| A wrong PIN  | The six boxes turn red, shake once and empty. Typing starts another try at once                                                                                                                                                                                                                            |
| The password | 12 to 200 characters. Setting, changing or removing it, and choosing which one the lock screen opens with, each need the PIN                                                                                                                                                                               |
| Storage      | Both are stored as salted scrypt hashes in the console's own database, never as typed and never in the Keychain                                                                                                                                                                                            |
| Lock-out     | Five wrong tries of either lock the console for 15 minutes. The lock-out is kept in the database, so restarting the console does not lift it. A lock-out ends every session                                                                                                                                |
| Open routes  | Every API route needs a session except `GET /api/health`, the `/api/lock/*` routes, the routes a device uses before it has signed in (the passkey sign-in, joining a device, a notification's own buttons) and the app's own files. A `401` sends the app back to the lock screen, which keeps its address |

## Sessions

Unlocking returns a random session token. The app keeps it in the tab's session storage and sends it as the `x-console-session` header on every call.

- The API keeps sessions in memory only.
- A session opened with the PIN or the password ends after 15 idle minutes.
- A session opened with the device's passkey ends after 12 hours.
- Every session ends on **Lock now**, when its device is removed, on a lock-out, and when the console restarts.
- A tab sent to the lock screen keeps its address, and unlocking opens that address again.

## The check before every change

Being signed in is enough to read. Every change that reaches beyond the console asks for the PIN or the password again: starting a run, starting or stopping the stack, stopping a run, restarting a container, a deploy, a cloud change, a secret. On a device with a passkey the same dialog shows the Face ID or Touch ID tile instead of the PIN boxes. This second check is called the **device check** throughout these pages.

A wrong PIN at a change counts toward the same five tries as the lock screen.

On the console's own server, a change to servers, DNS, Cloudflare or a secret also waits 5 seconds after showing what it changes. See [Cloud changes in two steps](./console-on-its-own-server.md#cloud-changes-in-two-steps).

## A newer console in an open tab

An open tab keeps running the console it loaded until it is reloaded, so after `pnpm console:up` (or a rebuilt image on a server) a tab opened earlier still shows the old screens.

- When the API starts, it takes a fingerprint of the app it serves: 12 characters of the SHA-256 of its `index.html`, which names every built file by its content. `GET /api/health` answers the fingerprint with the time the API started. Neither is secret.
- Each tab keeps the fingerprint it loaded with. It asks again when it comes back into view, every 2 minutes while it is in view, and every 10 seconds while the console is not answering.
- When the fingerprint differs, a cyan banner under the top bar (and on the lock screen) says when the newer console started and offers **Reload**.
- The restart has ended every session, so the reloaded tab asks for the PIN or password and then opens the page it was on.
- While something typed on the page is unsent (a comment, an open form, a PIN half typed; search boxes aside), the banner turns amber and offers **Reload and lose it**.
- A tab never reloads by itself.

The development server serves no fingerprint, so `pnpm console` shows no banner; Vite reloads the page itself.

## The installed app

The console installs as an app on every platform, from the browser and never from an app store.

| Device         | How to install                                        |
| -------------- | ----------------------------------------------------- |
| iPhone or iPad | Safari › Share › Add to Home Screen › Open as Web App |
| Android        | Chrome › Install app                                  |
| Mac            | Safari › File › Add to Dock, or Chrome › Install      |
| Windows        | Edge or Chrome › Install                              |
| Linux          | Chrome › Install                                      |

The **Install once** card shows on the Home pages (All projects and a project's Overview) while the console can be installed on the device and is not installed there: always in Safari on iPhone and iPad, and in Chrome and Edge once the browser says it can install it.

- **The manifest.** `apps/release-console/public/manifest.json` names the app **Release Console** (short name **Console**), standalone, with the **RC** tile as its icon (`public/icons/`: 192 and 512 px, the iPhone and iPad square, and Android's shaped copy). `index.html` links the manifest, the theme colour, the icons, the Apple title and a see-through status bar.
- **The service worker.** `src/service-worker/sw.ts` is built to `/sw.js` in production builds only. It keeps only the app's own files, never data. Pages come from the network first, so a Cloudflare Access sign-in reaches the browser untouched, and the kept page opens only when the network fails. `/assets`, `/fonts`, `/icons` and the manifest come from the cache first. `/api` never passes through it. Each build keeps its files in a cache of its own, named after the build `GET /api/health` reports, and older caches are dropped.
- **Push.** The push handlers (`src/service-worker/push.ts`) ship in the same worker. They check every push against the push contract (`@saha-textile/release-console-contracts/push-message`, written with `zod/mini`). The worker's build reads that contract from its source, so `/sw.js` carries that one schema and the few functions it uses, about 24 KB.
- **The icon's count.** The app icon shows the same count as the Attention bell.

On a phone the console takes the installed app's layout whether or not it is installed. See [Levels, menus and screen layout](./navigation-and-screens.md).

## Reference

### Lock routes

| Method | Path                        | What it does                                              | Needs       |
| ------ | --------------------------- | --------------------------------------------------------- | ----------- |
| GET    | `/api/health`               | `{ status: 'ok', version, build, startedAt }`             | Nothing     |
| GET    | `/api/lock/status`          | Whether a PIN is set, the sign-in ways and the lock state | Nothing     |
| POST   | `/api/lock/setup`           | Sets the first PIN                                        | Nothing     |
| POST   | `/api/lock/unlock`          | Unlocks with the PIN or the password; answers a session   | Nothing     |
| POST   | `/api/lock/lock`            | Ends the session (**Lock now**)                           | The session |
| POST   | `/api/lock/pin`             | Changes the PIN                                           | The PIN     |
| POST   | `/api/lock/password`        | Sets or changes the password                              | The PIN     |
| POST   | `/api/lock/password/remove` | Removes the password                                      | The PIN     |
| POST   | `/api/lock/preferred`       | Chooses which one the lock screen opens with              | The PIN     |

`build` is `null` on the development server.

### Limits

| Limit                                    | Value      |
| ---------------------------------------- | ---------- |
| Wrong tries before a lock-out            | 5          |
| Length of a lock-out                     | 15 minutes |
| Idle time of a PIN or password session   | 15 minutes |
| Life of a passkey session                | 12 hours   |
| Life of a passkey's one-time change code | 2 minutes  |

## Related pages

- [Devices, passkeys and the device check](./devices-and-passkeys.md)
- [Connections and keys](./connections-and-keys.md)
- [This Mac and the Mac helper](./this-mac-and-the-helper.md)
- [Console API and settings](./api-and-settings.md)
