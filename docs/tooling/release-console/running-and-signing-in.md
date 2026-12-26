---
title: Run the Release Console and sign in
description: Start and stop the Release Console on the Mac, sign in with an email or login ID and a PIN, manage accounts and profiles, give a forgotten PIN again, and understand sessions, the device check, the reload banner and the installed app.
status: implemented
audience: [operator, frontend, backend]
last_verified: '2026-12-26'
search_keywords: release console start stop console:up console:down console:logs console:env email login id account profile picture photo pin password forgotten pin console:reset-pin joining code lock screen session x-console-session lock-out device check reload banner installed app pwa service worker manifest mac helper runner
source_of_truth:
    - scripts/release-console/up.mjs
    - scripts/release-console/env.mjs
    - scripts/release-console/runner.mjs
    - scripts/release-console/reset-pin.mjs
    - docker/release-console/compose.yaml
    - docker/release-console/README.md
    - apps/release-console-api/src/lock
    - apps/release-console-api/src/accounts
    - apps/release-console-api/src/health/health.controller.ts
    - apps/release-console/src/app/pages/lock-page.ts
    - apps/release-console/src/app/accounts
    - apps/release-console/src/app/shared/picture.ts
    - apps/release-console/src/app/shared/pin-boxes.ts
    - packages/release-console-contracts/src/accounts.ts
    - apps/release-console/src/app/data/session.ts
    - apps/release-console/src/app/data/version-watch.ts
    - apps/release-console/src/app/pwa
    - apps/release-console/src/service-worker
    - apps/release-console/public/manifest.json
---

# Run the Release Console and sign in

The Release Console runs as one Docker container on the operator's Mac, beside a small helper process that reads the Mac and Docker for it. This page covers starting and stopping it, signing in, the accounts and their PINs, how sessions end, and how the console behaves as an installed app. For the console on a server, see [The console on its own server](./console-on-its-own-server.md).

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

| Command                  | What it does                                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `pnpm console:up`        | Key file, Mac helper, build, start, wait until the console answers                                         |
| `pnpm console:down`      | Stops the container and the Mac helper. The database volume is kept                                        |
| `pnpm console:logs`      | Follows the container's log (the last 200 lines, then live)                                                |
| `pnpm console:env`       | Writes the key file again after a key changed in Infisical. The console reads the file whenever it changes |
| `pnpm console:reset-pin` | Makes a code to choose a new PIN, when nobody else can reset it ([A forgotten PIN](#a-forgotten-pin))      |
| `pnpm console`           | Runs the app (Vite, port 4400) and the API (port 4410) without Docker, for work on the console itself      |

Under `pnpm console` the app finds its API at its own port plus 10.

Every day and hour the console shows, counts by or asks for is India's, whatever time zone the Mac, the phone or the server is set to; its helpers are in `packages/release-console-contracts/src/india-time.ts`. What a file, a snapshot or a release folder is named keeps UTC, and so do the stored moments.

### What runs on the Mac

| Part              | Where                                                          | Notes                                                                                                                       |
| ----------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Console container | `saha-textile-release-console`, `127.0.0.1:4400`               | The app and the API in one Node process. Read-only file system, no capabilities, 1 GB memory limit                          |
| Database          | volume `saha_textile_release_console_data`, `/data/console.db` | Accounts (names, pictures, PIN and password hashes, lock state), projects, key links, the audit trail, figures, run history |
| Mac helper        | `scripts/release-console/runner.mjs`, `127.0.0.1:4419`         | Reads the Mac and Docker, container logs, and runs the local stack and `pnpm pipeline:local`                                |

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

The console starts with no account and no projects.

1. Open `http://localhost:4400`. The sign-in asks for a 6-digit PIN.
2. Type the PIN, then type it again to confirm.
3. Under **One more step: make this PIN yours**, give your name, email and login ID. This makes the first account, and it is asked once.
4. The console opens on **All projects**. Add the first project with **Add a project** ([Projects and repositories](./projects-and-repositories.md)).

A console from before accounts asks only step 3, after its old PIN, password or passkey. That PIN, its password and its devices become the first account's. Until the account has a name, its session opens nothing else.

An older version of the console cannot read accounts. Going back to one shows "choose a 6-digit console PIN", as on a new console.

Nothing is imported on its own. If the data folder holds a `console.json` and an `audit.jsonl`, the console imports them once on its first start and renames them `*.imported`.

## Signing in

Everyone signs in with an account of their own. The sign-in takes two steps in one card.

1. **The email or login ID.** Type it and press Enter. Capital letters and spaces around it do not matter. The last one used in this browser is filled in.
2. **The PIN.** The box turns into the person's round picture, with the six PIN boxes under it. **Not you?** goes back to an empty first step.

With reduced motion on, the card changes without the movement. A person with a password can choose between **PIN** and **Password**, opening with the one chosen on their Profile. On a device with a passkey, the passkey is offered first and already says whose it is ([Devices, passkeys and the device check](./devices-and-passkeys.md)).

### When the ID is asked

| The console was locked by                                                  | It opens at                                                          |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| A new browser tab, or **Lock now**                                         | The email or login ID, with the last one filled in                   |
| 15 idle minutes, a restart of the console, or anything else in mid-session | The person's picture and PIN. The tab remembers whose session it was |

### Rules

| Rule          | Detail                                                                                                                                                                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An unknown ID | "No account uses that email or login ID. Check it and try again." The box turns red, shakes once and keeps what was typed. After ten unknown IDs in a minute from one address: "Too many tries. Wait a minute."                                                                                                                                         |
| The PIN       | Six digits, typed straight into six boxes. The first box takes the keyboard when the step opens. Each digit moves to the next box, Backspace goes back, the arrow keys move between boxes, and a pasted or autofilled PIN spreads over the boxes. The sixth digit submits                                                                               |
| A wrong PIN   | The six boxes turn red, shake once and empty. Typing starts another try at once                                                                                                                                                                                                                                                                         |
| The password  | 12 to 200 characters. Setting, changing or removing it, and choosing which one the sign-in opens with, each need the PIN                                                                                                                                                                                                                                |
| Storage       | Both are stored as salted scrypt hashes in the console's own database, never as typed and never in the Keychain                                                                                                                                                                                                                                         |
| Lock-out      | Five wrong tries lock that account for 15 minutes and end its sessions. Other accounts can still sign in. The lock-out is kept in the database, so restarting the console does not lift it                                                                                                                                                              |
| Open routes   | Every API route needs a session except `GET /api/health`, the `/api/lock/*` routes, a person's photo, the page a joining code opens, the routes a device uses before it has signed in (the passkey sign-in, joining a device, a notification's own buttons) and the app's own files. A `401` sends the app back to the sign-in, which keeps its address |

"Not found" tells a visitor which IDs exist. That is acceptable only because Cloudflare Access lets nobody but your own people reach the page. Without Access in front, both steps would have to give the same general message.

## Accounts

**Console settings › Accounts** lists everyone who can sign in: their picture, login ID, email, the ways they sign in and their last sign-in. Every account has the same full rights. Each change in the console asks for the PIN of the person making it, and [Audit](./cloud-and-edge-screens.md#the-audit-trail) keeps their name.

### Add a person

1. Press **Add an account…** and give their name, email and login ID (2 to 32 letters, digits, dots, dashes or underscores).
2. Type your own PIN and press **Make the code**. The dialog shows a QR code and a short code, and follows how far the person has got.
3. The person points their camera at the QR code, or opens `/join` and types the short code.
4. They choose their own PIN, typed twice, and are signed in. The page then offers to make that device's passkey.

A code works once, for 5 minutes. **Cancel** ends it at once; **Done** closes the dialog and leaves the code to its 5 minutes. The account exists only from the moment the PIN is chosen.

### Remove a person

**Remove…** asks for your PIN. Their sessions, devices, notifications and picture end at once, and Audit keeps their name. You cannot remove your own account, so the last one always stays.

### A forgotten PIN

- **Someone else can sign in:** they press **Reset PIN…** on **Console settings › Accounts** and hand over the code it makes. The old PIN works until a new one is chosen.
- **Yours is the only account:** on the computer that runs the console, run the command below, then open the link it prints or type its code at `/join`.

```bash
pnpm console:reset-pin
```

With several accounts, add the login ID or email: `pnpm console:reset-pin asha`. The console has to be running. The command works through Docker on that computer, so it cannot be reached over the network. The console's own server has no copy of the repository: there, run `docker exec saha-textile-release-console node dist/reset-pin.js` in its terminal.

## Your Profile

**Profile** opens from your name in the top bar, from **More** on a phone, and from the command palette. It holds your picture, your name, email and login ID, your PIN and your password.

- **The default picture** is a 5 by 5 pattern with matching left and right sides, in one of five colours. The console draws it from the account's own id and asks no outside service.
- **A photo** can be a JPG, PNG or WebP of up to 10 MB. The page keeps the middle square and sends it as a 256 × 256 JPEG, which the console checks and stores in its own database. **Use the default picture** removes it.
- **Your details** are saved with your PIN. The next sign-in is filled in with the new login ID.

## Sessions

Unlocking returns a random session token. The app keeps it in the tab's session storage and sends it as the `x-console-session` header on every call.

- The API keeps sessions in memory only.
- A session opened with the PIN or the password ends after 15 idle minutes. Idle means that nobody touched the page: the app sends the seconds since the last key, press, scroll or pointer movement in the `x-console-idle` header, so an open tab that refreshes its own figures does not keep itself signed in.
- A session opened with the device's passkey ends after 12 hours.
- A session belongs to one account. It ends on **Lock now**, when its device or its account is removed and when the account is locked out. Every session ends when the console restarts.
- A tab sent to the sign-in keeps its address, and signing in opens that address again.

## The check before every change

Being signed in is enough to read. Every change that reaches beyond the console asks for your own PIN or password again: starting a run, starting or stopping the stack, stopping a run, restarting a container, a deploy, a cloud change, a secret. On a device with a passkey the same dialog shows the Face ID or Touch ID tile instead of the PIN boxes. This second check is called the **device check** throughout these pages.

A wrong PIN at a change counts toward the same five tries as the sign-in.

On the console's own server, a change to servers, DNS, Cloudflare or a secret also waits 5 seconds after showing what it changes. See [Cloud changes in two steps](./console-on-its-own-server.md#cloud-changes-in-two-steps).

## A newer console in an open tab

An open tab keeps running the console it loaded until it is reloaded, so after `pnpm console:up` (or a rebuilt image on a server) a tab opened earlier still shows the old screens.

- When the API starts, it takes a fingerprint of the app it serves: 12 characters of the SHA-256 of its `index.html`, which names every built file by its content. `GET /api/health` answers the fingerprint with the time the API started. Neither is secret.
- Each tab keeps the fingerprint it loaded with. It asks again when it comes back into view, every 2 minutes while it is in view, and every 10 seconds while the console is not answering.
- When the fingerprint differs, a cyan banner under the top bar (and on the sign-in) says when the newer console started and offers **Reload**.
- The restart has ended every session, so the reloaded tab asks for your PIN or password and then opens the page it was on.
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

### Sign-in routes

| Method | Path                        | What it does                                                                    | Needs                    |
| ------ | --------------------------- | ------------------------------------------------------------------------------- | ------------------------ |
| GET    | `/api/health`               | `{ status: 'ok', version, build, startedAt }`                                   | Nothing                  |
| GET    | `/api/lock/status`          | Whether an account exists and has a name, and whose session this is             | Nothing                  |
| POST   | `/api/lock/find`            | The person an email or login ID belongs to, their sign-in ways and their lock   | Nothing                  |
| GET    | `/api/lock/account/:id`     | The same person again, after a wrong PIN                                        | Nothing                  |
| POST   | `/api/lock/setup`           | Sets the first account's PIN; answers a session                                 | Nothing                  |
| POST   | `/api/lock/name`            | Gives the first account its name, email and login ID                            | That account's session   |
| POST   | `/api/lock/unlock`          | Signs an account in with its PIN or password; answers a session and whose it is | Nothing                  |
| POST   | `/api/lock/lock`            | Ends the session (**Lock now**)                                                 | The session              |
| POST   | `/api/lock/pin`             | Changes your PIN                                                                | The session and your PIN |
| POST   | `/api/lock/password`        | Sets or changes your password                                                   | The session and your PIN |
| POST   | `/api/lock/password/remove` | Removes your password                                                           | The session and your PIN |
| POST   | `/api/lock/preferred`       | Chooses which one your sign-in opens with                                       | The session and your PIN |

`build` is `null` on the development server.

### Account routes

| Method | Path                               | What it does                                                          | Needs                   |
| ------ | ---------------------------------- | --------------------------------------------------------------------- | ----------------------- |
| GET    | `/api/accounts`                    | Everyone who can sign in, yourself first                              | Session                 |
| POST   | `/api/accounts`                    | Makes a joining code for someone new                                  | Session and your PIN    |
| POST   | `/api/accounts/:id/reset`          | Makes a code for someone to choose a new PIN                          | Session and your PIN    |
| POST   | `/api/accounts/:id/remove`         | Removes someone else's account                                        | Session and your PIN    |
| GET    | `/api/accounts/codes/:id`          | How far a code has got: waiting, opened, joined or expired            | Session                 |
| POST   | `/api/accounts/codes/:id/end`      | Ends a code                                                           | Session                 |
| POST   | `/api/accounts/me`                 | Saves your name, email and login ID                                   | Session and your PIN    |
| POST   | `/api/accounts/me/photo`           | Saves your photo (a 256 × 256 JPEG in base64)                         | Session                 |
| POST   | `/api/accounts/me/photo/default`   | Goes back to your default picture                                     | Session                 |
| GET    | `/api/accounts/:id/photo/:version` | A person's photo, for the sign-in. Both ids in its address are random | Nothing (behind Access) |
| GET    | `/api/accounts/join/:token`        | Whose code this is                                                    | Nothing (behind Access) |
| POST   | `/api/accounts/join/:token`        | Chooses the PIN; makes or updates the account and answers a session   | Nothing (behind Access) |

### Limits

| Limit                                    | Value                |
| ---------------------------------------- | -------------------- |
| Wrong tries before an account's lock-out | 5                    |
| Length of a lock-out                     | 15 minutes           |
| Unknown IDs from one address             | 10 a minute          |
| Life of a joining or reset code          | 5 minutes, used once |
| Idle time of a PIN or password session   | 15 minutes           |
| Life of a passkey session                | 12 hours             |
| Life of a passkey's one-time change code | 2 minutes            |

## Related pages

- [Devices, passkeys and the device check](./devices-and-passkeys.md)
- [Connections and keys](./connections-and-keys.md)
- [This Mac and the Mac helper](./this-mac-and-the-helper.md)
- [Console API and settings](./api-and-settings.md)
