---
title: The console on its own server
description: Running the Release Console on the tools server behind Cloudflare Access; its settings, what stays on the Mac, the two-step confirmation of cloud changes, moving the console between the server and the Mac, Deploy tools, the tools server's agent and the daily volume snapshot.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
search_keywords: release console server mode tools server cloudflare access CONSOLE_MODE on the mac only cloud change confirm token 5 seconds console:move console:tunnel deploy tools volume snapshot fleet reader service token
source_of_truth:
    - apps/release-console-api/src/server-mode
    - apps/release-console-api/src/lock/cloud-confirm.ts
    - apps/release-console-api/src/lock/cloud-routes.ts
    - apps/release-console-api/src/lock/cloud-describe.ts
    - apps/release-console-api/src/console-move
    - apps/release-console/src/app/console-move
    - apps/release-console/src/app/shared/cloud-wait.ts
    - packages/release-console-contracts/src/server-mode.ts
    - packages/release-console-contracts/src/cloud-change.ts
    - packages/release-console-contracts/src/console-move.ts
    - docker/release-console
    - scripts/release-console/console-move.mjs
    - scripts/release-console/console-tunnel.mjs
    - scripts/release-console/tools-first-boot.mjs
    - scripts/release-console/tools-release.mjs
    - .github/workflows/deploy-tools.yml
---

# The console on its own server

The image that runs on the Mac also runs on a small server of its own, the **tools server**, with `CONSOLE_MODE=server`. There it is reachable from any device, behind Cloudflare Access, and takes the agents' frames around the clock. This page describes that mode: its settings, what only the Mac can do, how a cloud change is confirmed there, and how the console moves between the server and the Mac.

## What runs on the server

`docker/release-console/server.compose.yaml` runs the same image with no published port. A Cloudflare tunnel is the only way in, and Cloudflare Access sits in front of it. People pass Access with a Cloudflare passkey (Touch ID, Face ID or a security key); no app is installed and no WARP is needed. The console's own sign-in (your login ID, then your PIN) comes after it, and your PIN or password still guards every change.

| Part                                                       | What it is                                                                                                                                                                                 |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Console container `saha-textile-release-console`           | `CONSOLE_MODE=server`, listening on the container's own addresses with no port published; read-only file system, no capabilities, no new privileges                                        |
| Tunnel container `saha-textile-release-console-tunnel`     | `cloudflared`, pinned, dialling out to Cloudflare. Its public hostname sends to `http://console:4400`. It joins only the console's network                                                 |
| Database volume `saha_textile_release_console_server_data` | Bound to `CONSOLE_DATA_PATH` (default `/mnt/saha_textile_release_console_data/console`) on a DigitalOcean volume of its own, so the droplet can be rebuilt and the console's data survives |

There is no Mac helper on a server. Each server's agent takes its place for reading machines ([The server agent](./server-agent.md)).

### Size

| Droplet    | Settings                                                   | Notes                                                                                                      |
| ---------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| $6 (1 GB)  | The defaults: `CONSOLE_MEMORY=512m`, `CONSOLE_HEAP_MB=384` | Enough for the screens and the agents' frames. Coverage reads one CI run at a time and keeps only that one |
| $12 (2 GB) | `CONSOLE_MEMORY=1g`, `CONSOLE_HEAP_MB=768`                 | As on the Mac. Coverage works in full                                                                      |

### Files in `env/` on the server

| File           | Holds                                                                                                                  | Mode                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `server.env`   | `CONSOLE_ORIGIN` (the console's https address), `CONSOLE_ACCESS_TEAM`, `CONSOLE_ACCESS_AUD`, and the optional settings | root, `0600`. Compose reads it and hands the names to the console as settings                                  |
| `console.env`  | The console's own keys, from Infisical `/release-console`: the same key file the Mac's console reads                   | Owned by uid `1000` (the image's `node` user), `0400`; mounted read-only, never in the container's environment |
| `tunnel-token` | The tunnel's token, one line                                                                                           | Owned by uid `65532` (cloudflared's own user), `0400`                                                          |

`server.env` becomes the container's environment, so anyone with root or Docker on that server can read its settings with `docker inspect`. The console's keys and the tunnel's token stay in their files.

## Settings on the server

On the Mac none of these settings is set except, when the Mac reads Fleet from the server, the `CONSOLE_FLEET_*` group. Each group is all or nothing: if only part of a group is set, the console refuses to start and names what is missing. Values are never printed.

| Setting                                                                                           | Meaning                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONSOLE_MODE`                                                                                    | `mac` (default) or `server`                                                                                                                                                                                                                                                  |
| `CONSOLE_ACCESS_TEAM`                                                                             | The Zero Trust team: the name in `<team>.cloudflareaccess.com`                                                                                                                                                                                                               |
| `CONSOLE_ACCESS_AUD`                                                                              | The AUD tag of the people's Access application, which covers the whole host                                                                                                                                                                                                  |
| `CONSOLE_ACCESS_AGENT_AUD` (optional)                                                             | The AUD tag of the agents' application, which covers `/api/agent/*` with service tokens only (one token per server)                                                                                                                                                          |
| `CONSOLE_ACCESS_READER_ID` (optional)                                                             | The Client ID of the Mac's Fleet service token                                                                                                                                                                                                                               |
| `CONSOLE_INFISICAL_CLIENT_ID`, `_CLIENT_SECRET`, `_PROJECT_ID`, `_ENV`; optional `_SITE`, `_PATH` | The console's own Infisical machine identity (Universal Auth). The whole group is optional. When set, the console reads its keys from that folder when it starts, instead of the key file (defaults: Infisical Cloud and `/release-console`). Changing a key needs a restart |
| `CONSOLE_INFISICAL_WRITES=servers` (optional)                                                     | Lets that identity also write each server's `/servers/<server>` (an agent's key, a layout server's names). Without it those writes stay on the Mac                                                                                                                           |
| `CONSOLE_FLEET_URL` (https), `CONSOLE_FLEET_ACCESS_ID`, `CONSOLE_FLEET_ACCESS_SECRET`             | All three or none, set on the Mac: lets the Mac read Fleet's agent data from the console on the server                                                                                                                                                                       |

### The Access check

With the Access group set, every request except `GET /api/health` must carry Cloudflare's signed sign-in header. The console checks each request's Access token itself, so a request that did not come through Access is refused even inside the server.

### The Mac reading Fleet from the server

`CONSOLE_FLEET_*` lets the Mac read Fleet's agent data from the console on the server, read only, through Access with the Mac's service token. That token's Client ID is the server's `CONSOLE_ACCESS_READER_ID`, and the people's application must allow it with a Service Auth policy.

The token reaches, without unlocking the console, only:

- the read routes: the agents' views, an agent key offer's state and the move state;
- the pin-offer POST (`POST /api/agents/pin-offers`).

Every other route refuses it, the unlock included, so it can never lock the operator out with wrong tries. Revoking agents then happens in the console on the server. Linking one makes and saves its key on the Mac and pins it on the server ([The server agent](./server-agent.md#linking-while-the-mac-reads-fleet-from-the-server)).

### Which parts are on

`GET /api/console/mode` (after unlocking) says where the console runs and which server-only parts are on, yes or no only: `mode`, `helper`, `infisical`, `infisicalWrites`, `access` and `fleetFromServer`. Each screen reads it to mark what is on the Mac only.

## On the Mac only

On its server the console marks, before anything is pressed, what only the Mac can do. Each shows the grey **On the Mac only** chip, a dimmed button and one line saying why and where.

| Marked                                                      | Unless                             |
| ----------------------------------------------------------- | ---------------------------------- |
| **Write a secret**, **Rotate**, Secrets' **Save**           | —                                  |
| **Create Droplet**, **Finish setup**, **Renew token**       | —                                  |
| The GitHub CLI sign-in under Project settings › Connections | —                                  |
| An added layout server's keys                               | —                                  |
| An added layout server's names in Infisical                 | `CONSOLE_INFISICAL_WRITES=servers` |
| Link an agent's **Save it in Infisical**                    | `CONSOLE_INFISICAL_WRITES=servers` |

Anything else that needs the Mac helper (Live deploy's Local tab, traces, running a test file, the sitemap check) answers "On the Mac only."

The server's API refuses the Mac helper's jobs (Create Droplet, Finish setup, Renew token, Write a secret, Rotate, Secrets' Save) up front, before any vendor write. **Renew token** never leaves a rotated token unsaved. The Mac helper's own refusal remains the last guard.

## Cloud changes in two steps

When the console runs on its server, a change to servers, DNS, Cloudflare or a secret is confirmed in two steps. On the Mac, changes confirm with the device check alone and nothing is pushed.

### What the operator sees

1. The change's dialog opens and shows what the request changes: **Now** and **After**, read with the vendor's read key; where it lands; what it means; and the device and address it was asked from.
2. The dialog fills a bar over 5 seconds and counts them down on its dimmed main button.
3. The device check follows.
4. Once it is done, the audit records it with the device that made it, and every other device with push on receives a critical "change made" notification titled with the vendor.

The notification uses generic words, or the record, the change and the device when names are shown. Only a device its passkey proved is left out; a PIN browser's claim is marked not proven in the audit.

### How it works

- **The preview.** When the dialog opens, the page sends the request it will make, without the PIN, to `POST /api/cloud-change` (`{ method, path, body }`). The API answers `rows` (Now and After), `where`, `means`, `askedFrom` and a one-time confirm `token`, with `waitMs`. A preview of the same request replaces the session's older token for it.
- **The token.** The change sends it in the `x-console-confirm` header. The API takes it from 5 seconds after it was given until 10 minutes have passed, for that session, method, path and body only (the PIN and a typed name are left out), and once.
- **Another try.** A wrong PIN, or a vendor's refusal, keeps the token for another try.

| Refusal                                      | Status |
| -------------------------------------------- | ------ |
| A missing or expired token                   | 428    |
| A token sent before its 5 seconds            | 425    |
| A token given for another session or request | 403    |
| A token already being sent                   | 409    |
| More than 20 tokens waiting in one session   | 429    |

On the Mac, `POST /api/cloud-change` answers `{ applies: false }`.

### What it covers

Every pressed cloud change:

- DigitalOcean and Cloudflare product forms;
- destroying a droplet; origin pulls; the SSH list;
- Run › Layout's **Save layout**, a data move's start, **Undo move** and **Remove old copy**;
- starting and approving a restart on a server;
- approving or rejecting a deploy (**Approve** and **Reject** each wait their own 5 seconds);
- starting a deploy (rotation and a database restart included) and rolling back, on Live deploy and the phone's Ship sheet. Live deploy's start wait opens once the PIN is typed;
- Ship › Code › Pipelines' start and re-run, for every workflow;
- GitHub variables;
- taking a copy or a server out of traffic, scaling, and their approvals.

The move watch's automatic put back and **Stop and put back** are brakes. They are left out, so they never wait.

## Deploy tools

**Deploy tools** (`.github/workflows/deploy-tools.yml`) is started by hand, or from Ship › Code › Pipelines, in the `tools` GitHub environment, whose required reviewer approves the job.

| Input    | Values              | Meaning                                                             |
| -------- | ------------------- | ------------------------------------------------------------------- |
| `action` | `start`, `stop`     | Start this commit's console or portal on the server, or stop it     |
| `part`   | `console`, `portal` | The Release Console, or the developer portal with its release check |

- **`start` with `console`** finds this commit's console image in GHCR (or builds and pushes it), reads `/tools` and `/release-console` of `saha-textile-tools` as the tools deploy identity, and ships `server.compose.yaml` and the settings over the server's own SSH tunnel. `docker/release-console/bin/receive-console.sh` is the deploy user's only command: it checks and installs the files, pulls, starts and waits until healthy. It refuses to start when the volume is not mounted.
- **`stop`** stops the console and its connector. The data stays on the volume.
- **`start` with `portal`** deploys the developer portal (`docs.sahatextile.com`) and its own program (its sign-in and the answers of the [live CA questionnaire](../live-ca-questionnaire.md)) to the tools server instead, waits up to 90 seconds for its tunnel, then runs the release check (`pnpm portal:gate`). The portal is stopped again unless the check recorded a pass, also when the run is cancelled or the ship step failed after starting it.

To change a key of the console on its server, save it in Infisical, then run Deploy tools with `start`.

### The `tools` environment

| Kind      | Names                                                                |
| --------- | -------------------------------------------------------------------- |
| Variables | `INFISICAL_IDENTITY_ID`, `SERVER_SSH_HOST`, `SERVER_SSH_KNOWN_HOSTS` |
| Secrets   | `DEPLOY_SSH_KEY`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`   |
| Rule      | A required reviewer                                                  |

Infisical `saha-textile-tools · prod · /tools` holds `CONSOLE_ORIGIN` (https), `CONSOLE_ACCESS_TEAM`, `CONSOLE_ACCESS_AUD` and `CONSOLE_TUNNEL_TOKEN`, and optionally `CONSOLE_ACCESS_AGENT_AUD`, `CONSOLE_ACCESS_READER_ID`, `CONSOLE_INFISICAL_*`, `CONSOLE_MEMORY`, `CONSOLE_HEAP_MB` and the push key pair. The tunnel token is written to its own file only, never into `server.env` or the key file.

### Making the tools server

The console makes this server and fills the `tools` environment in one Create: DigitalOcean › Droplets › Create droplet, the **tools** choice ([Servers](./servers.md#the-tools-server)). From the command line, `pnpm console:first-boot -- --out <file>` writes its user data: admin and deploy users, SSH only through the server's own tunnel, Docker, 2 GiB of swap, UFW with nothing open, a clock kept by chrony, and the DigitalOcean volume `saha-textile-release-console-data` mounted for the console's data.

First boot installs `receive-console.sh`, and a deploy never replaces it: the deploy key may run that script, not change it. When the script changes, the admin user copies it to the server and installs it once:

```bash
sudo install -m 0755 -o root -g root receive-console.sh /opt/saha-textile-release-console/bin/receive-console.sh
```

### Its clock

First boot installs chrony and a timer that writes what chrony says to `/opt/saha-textile-release-console/status/clock.json` every minute, which this server's agent sends to the console. After each `start` of the console, `receive-console.sh` puts back what is missing and says when the clock is over 500 ms off, or not known. It never stops the console for it, because the console is where the clock is seen. The rules are the shop servers' own ([The server's clock](../../deployment/production-topology.md#the-servers-clock)).

## Moving the console between the server and the Mac

One Cloudflare tunnel carries `console.sahatextile.com`, the agents' address, to wherever the console runs: the cloudflared service of `server.compose.yaml` on its server, or the `tunnel` service of `docker/release-console/compose.yaml` on the Mac. One console holds the data at a time; the other answers the agents "not now".

### From the command line

From the server to the Mac:

```bash
pnpm console:move --from https://console.sahatextile.com --to http://127.0.0.1:4400
pnpm console:tunnel start
```

Then run **Deploy tools** with `stop`.

From the Mac to the server:

```bash
pnpm console:move --from http://127.0.0.1:4400 --to https://console.sahatextile.com
```

Then run **Deploy tools** with `start`, then `pnpm console:tunnel stop`.

### From the screen

Console settings opens with **Where the console runs**: where this console runs (this Mac or its own server), since when it holds the data and where its last copy came from, its public address and which console it reaches, how many agents send here and their last frame, and what the other console last did.

1. On the console that holds the data, press **Move to its server…** (on the server, **Move to the Mac…**) and pass the PIN. It hands the data over, and the agents keep their frames. The copy is saved on the device you use (`copy-….db.gz`, read in parts of 24 MiB).
2. On the other console, press **Bring a copy in…** and choose that file. It is sent in parts; nothing changes until it is brought in.
3. Read what the console says about the copy: who made it and when, its rows, agents, alerts and activity lines, whether it is of the same version, and each agent this console holds newer figures for.
4. Pass the PIN (and tick _Replace them anyway_ when it holds newer figures). The console saves its own data first, then brings the copy in: its rows, the record of the move and the activity line in one step. When a copy cannot be brought in, nothing changes, and **Undo the last copy…** still means the copy before it.

**Undo the last copy…** puts the saved data back. A console that handed over shows an amber banner with **Take it back · PIN**, and **Save the copy again** while its copy is still there. Sending the copy straight from one console to the other is not offered.

### What moves

| Moves                                                                                                                                                    | Never moves                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| The history, alerts, the agents' public keys, projects, settings, people (name, email, login ID, picture), devices, the audit and the pushed-events list | Anyone's PIN, password or lock state, passkeys, joining codes, a key value |

A person known to both consoles, matched by id, then email, then login ID, keeps the PIN, password and passkeys they have on the console they are brought into. Everyone else arrives without a PIN: a person already there gives them a code with **Reset PIN…**, or, when nobody there can sign in, the command under [A forgotten PIN](./running-and-signing-in.md#a-forgotten-pin) makes one. A device that arrives without its passkey says so in its row and is added again. A person or device removed on the receiving console stays removed.

Each side asks for your login ID and the PIN you have there; from the screen, only the PIN. The receiving console checks the copy (size, SHA-256, whole, same version, made by Move), saves its own data first (`pnpm console:move undo` puts it back) and refuses a copy older than what it holds unless `--force`.

### No gap in the figures

The console that hands over stops taking frames first. Each agent keeps one signed frame every 30 seconds on its own volume for 7 days and sends them, oldest first, when a console answers, so the Mac may sleep for up to 7 days without losing figures. For 10 minutes after a copy is brought in, no agent is called silent while they send what they kept.

### A tunnelled Mac

`pnpm console:tunnel start` reads `CONSOLE_TUNNEL_TOKEN`, `CONSOLE_ORIGIN` and the Access settings from Infisical `saha-textile-tools · prod · /tools`, and refuses unless this Mac's console holds the data and the server's console has handed over or is not answering.

It turns the Access check on for everything that comes through the tunnel. This Mac's own browser and local agents go on as before.

### The console's public address

`pnpm console:env` writes `CONSOLE_PUBLIC_URL` (Infisical `/tools` `CONSOLE_ORIGIN`, not a secret) into the key file, and `pnpm console:tunnel start` puts it in the tunnel's settings. On its server the page address is that address. **Where the console runs** names it and says which console it reaches.

## The tools server's agent

When Infisical (`saha-textile-tools · prod`) holds `/servers/saha-textile-tools/AGENT_KEY`, **Deploy tools** with `start` ships the agent's files beside the console's and starts the agent once the console runs.

- When the key is absent, it stops any agent still running there.
- When Infisical cannot be read that time, it leaves the running agent as it is, with one warning.
- Stopping the console leaves the agent running, so the tools server's figures reach the console wherever it runs.

Its agent reports as the environment `tools`, which is no repository's environment. Once that agent is linked, Fleet and the Live map add **Tools** to the environment switch after the repository's environments. The tools server has no observer, so Tools reads only its agent.

## Volume snapshots

On its own server, the console takes a snapshot of its volume (`saha-textile-release-console-data`) once a day with the DigitalOcean change key, and keeps its newest seven.

- It counts and prunes only snapshots with its exact name format (`saha-textile-release-console-data-YYYYMMDD-HHMM`) and its `saha-textile-release-console` tag, never one made by hand.
- Each snapshot and each deletion is in the audit.
- Without a DigitalOcean change key, or when DigitalOcean refuses, it says so once a day and pushes "backup failed".

The console on the Mac has no such volume and takes none.

## Routes

| Method | Path                              | What it does                                                                       | Needs                             |
| ------ | --------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------- |
| GET    | `/api/console/mode`               | Where the console runs and which server-only parts are on                          | Session                           |
| POST   | `/api/cloud-change`               | Previews a cloud change and answers its confirm token                              | Session                           |
| GET    | `/api/console/move/state`         | Whether this console holds the data                                                | Nothing                           |
| GET    | `/api/console/move`               | The move's state as **Where the console runs** shows it                            | Session, or the Mac's Fleet token |
| GET    | `/api/console/move/address`       | The console's public address and which console it reaches                          | Session                           |
| POST   | `/api/console/move/out`           | Hands the data over and makes the copy                                             | Session and the PIN               |
| GET    | `/api/console/move/out/:id/:part` | One 24 MiB part of the copy                                                        | Session                           |
| POST   | `/api/console/move/take-back`     | Takes the data back on the console that handed over                                | Session and the PIN               |
| POST   | `/api/console/move/in`            | Starts an upload; takes the PIN only optionally, because an upload changes nothing | Session                           |
| PUT    | `/api/console/move/in/:id/:part`  | One part of the upload                                                             | Session                           |
| POST   | `/api/console/move/in/:id/check`  | Reads the uploaded copy and says what it holds                                     | Session                           |
| POST   | `/api/console/move/in/:id/finish` | Brings the copy in                                                                 | Session and the PIN               |
| POST   | `/api/console/move/undo`          | Puts the saved data back                                                           | Session and the PIN               |

## Related pages

- [Run the Release Console and sign in](./running-and-signing-in.md)
- [Servers](./servers.md)
- [The server agent](./server-agent.md)
- [Console API and settings](./api-and-settings.md)
