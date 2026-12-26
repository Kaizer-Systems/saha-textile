# Release Console in Docker

One image, one container: the console app and its API in one Node process on port 4400, with the
console's own SQLite database in a volume. On this Mac it is published on `127.0.0.1` only.

```
pnpm console:up      # key file from Infisical, Mac helper, build, start, wait until it answers
pnpm console:logs    # follow the container's log
pnpm console:down    # stop the container and the Mac helper; the database volume is kept
pnpm console:env     # write the key file again after changing keys in Infisical
```

Run these from the main folder. The Mac helper drives the stack and the local pipeline in its own
checkout, so it refuses to start from a worktree.

The image is built from the console's three packages only: `Dockerfile.dockerignore` beside the
Dockerfile sends Docker the workspace files and those packages, never the shop's `node_modules`, so a
build reads about 15 kB of context and takes well under a minute when only the console changed.

## What runs

| Part                                             | Where                                                          | Notes                                                                                                             |
| ------------------------------------------------ | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Console container `saha-textile-release-console` | `127.0.0.1:4400`                                               | App and API in one process; read-only file system, no capabilities, 1 GB memory cap (768 MB heap)                 |
| Database                                         | volume `saha_textile_release_console_data`, `/data/console.db` | Accounts (names, pictures, PIN and password hashes), projects, key links, audit trail, stats history, run history |
| Mac helper                                       | `127.0.0.1:4419`, `scripts/release-console/runner.mjs`         | Reads the Mac and Docker, container logs, starts the stack and `pnpm pipeline:local`; nothing else                |

Everyone signs in with their own email or login ID and PIN. When nobody else can reset a forgotten PIN,
`pnpm console:reset-pin` prints a code that works once, for 5 minutes. On the console's own server the same
command is `docker exec saha-textile-release-console node dist/reset-pin.js`.

The container never holds the Docker socket. It reaches the Mac helper at `host.docker.internal:4419`
with the token in `env/runner-token`, which the helper writes on first start.

## Files in `env/` (git-ignored, never in an image)

| File           | Written by                                                                                                 | Read by                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `console.env`  | `pnpm console:env`, from Infisical `saha-textile-tools · prod · /release-console`, with your own CLI login | The console, mounted read-only at `/run/secrets/console.env`  |
| `runner-token` | The Mac helper, on its first start                                                                         | The helper and the console (read-only mount)                  |
| `runner.pid`   | `pnpm console:up`                                                                                          | `pnpm console:down`                                           |
| `tunnel.env`   | `pnpm console:tunnel start`, from Infisical `/tools`                                                       | Compose, as the console's Access settings (no file: no check) |
| `tunnel-token` | `pnpm console:tunnel start`                                                                                | The `tunnel` service (cloudflared), mounted read-only         |

When Infisical cannot be read, `pnpm console:env` keeps the last `console.env` and says so. The
console reads the file again whenever it changes; no restart is needed.

## Settings

| Setting               | Default                              | Meaning                                 |
| --------------------- | ------------------------------------ | --------------------------------------- |
| `CONSOLE_PORT`        | `4400`                               | Port on `127.0.0.1`                     |
| `CONSOLE_RUNNER_PORT` | `4419`                               | Mac helper port                         |
| `CONSOLE_IMAGE`       | `saha-textile-release-console:local` | Image to run, for example a GHCR digest |

Run › Layout plans inside the API with the deploy's own layout code (`scripts/release-console/layout-screen.mjs` and
the `scripts/deploy/layout/` files it loads), so its checks read the same on the Mac and on the server. On the Mac
the API loads this checkout's copy; the image carries its own under `/app/layout-code` and names it with
`CONSOLE_LAYOUT_CODE`. Rebuild the image after a change to those files.

## On its own server

Servers Anywhere brief C1. The files are ready and nothing uses them yet: the server, its volume, the
tunnel and the Access application are made by the owner first. `server.compose.yaml` runs the same
image in server mode, with no published port. A Cloudflare tunnel is the only way in, and Cloudflare Access
sits in front of it. The console's PIN or password still guards every change. Each server's agent takes
the Mac helper's place (`docker/release-console-agent`).

| Part                                                       | What it is                                                                                                                                                                                                                                    |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Console container `saha-textile-release-console`           | `CONSOLE_MODE=server`, listening on the container's own addresses (`CONSOLE_HOST=0.0.0.0`) with no port published; read-only file system, no capabilities, no new privileges                                                                  |
| Tunnel container `saha-textile-release-console-tunnel`     | `cloudflare/cloudflared:2026.11.1` (pinned), `tunnel run --token-file`: dials out to Cloudflare; its public hostname sends to `http://console:4400`. It joins only the console's network                                                      |
| Database volume `saha_textile_release_console_server_data` | Bound to `CONSOLE_DATA_PATH` (default `/mnt/saha_textile_release_console_data/console`) on a DigitalOcean volume of its own, with a daily snapshot, so the droplet can be rebuilt and the console's database, audit trail and history survive |

**Snapshots.** On its server the console snapshots its own volume once a day with its full-access DigitalOcean key
(`CONSOLE_DO_WRITE_TOKEN`), named `saha-textile-release-console-data-<yyyymmdd-hhmm>` and tagged
`saha-textile-release-console`, and keeps the newest seven of its own, deleting older ones. Only a snapshot with both
that name format and that tag counts as its own: one made by hand (such as `…-before-move`) or named by DigitalOcean
is never counted or deleted. Each snapshot and each deletion is in the audit log. A failure, the key missing
included, is in the audit log and pushed as "backup failed", at most once a day. The Mac's console takes none.

### Size

| Droplet    | Settings                                                   | Notes                                                                                                                                               |
| ---------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| $6 (1 GB)  | the defaults: `CONSOLE_MEMORY=512m`, `CONSOLE_HEAP_MB=384` | Enough for the screens and the agents' frames. With a heap under 640 MB, Coverage reads one CI run at a time and keeps only that one (about 130 MB) |
| $12 (2 GB) | `CONSOLE_MEMORY=1g`, `CONSOLE_HEAP_MB=768`                 | As on this Mac; Coverage works in full                                                                                                              |

### Files in `env/` on that server (never in git)

| File           | Holds                                                                                                                                                                                 | Mode                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `server.env`   | `CONSOLE_ORIGIN` (the console's https address), `CONSOLE_ACCESS_TEAM`, `CONSOLE_ACCESS_AUD`, and the optional settings (the agents' and the Fleet reader's Access, the push key pair) | root, `0600`. Compose reads it and hands the names to the console as settings                                                            |
| `console.env`  | The console's own keys, from `/release-console`: its key file, the same file the Mac's console reads                                                                                  | owned by `1000` (the image's `node` user), `0400`; mounted read-only at `/run/secrets/console.env`, never in the container's environment |
| `tunnel-token` | The tunnel's token, one line                                                                                                                                                          | owned by `65532` (cloudflared's own user), `0400`                                                                                        |

- **Keys.** Infisical's Free plan allows the console no machine identity of its own (owner, 7 Dec 2026). Deploy
  tools, signed in as `github-deploy-tools`, reads `/release-console` of `saha-textile-tools` and writes
  `env/console.env` on the server, the same key file as on the Mac. **To change a console key: save it in
  Infisical, then run Deploy tools · start.** `CONSOLE_INFISICAL_CLIENT_ID`, `_CLIENT_SECRET`, `_PROJECT_ID`, `_ENV`
  (and `_SITE`, `_PATH`) stay optional: with them the console reads its keys from Infisical at start instead.
- **Layouts and agents' keys.** The console on its server only reads. A layout server's `/servers/<name>` names, a
  new server's keys and an agent's `AGENT_KEY` are saved from the console on the Mac; on the server those buttons say
  "On the Mac only" (an agent's key can still be shown once there). Should an identity of the console's own ever
  be allowed to write `/servers/**` in the server projects, `CONSOLE_INFISICAL_WRITES=servers` turns those writes on.
- **Access.** `CONSOLE_ACCESS_TEAM` (the Zero Trust team name) and `CONSOLE_ACCESS_AUD` (the Access
  application's audience tag) let the console check every request's Access token itself, so a request that
  did not come through Access is refused even inside the server.
- **Agents.** Each server's agent sends to the console's https address through Access, with that
  server's own service token. A deploy writes both into the agent's settings once the server has an
  `AGENT_KEY`: the address from the project's `/release-console-agent/AGENT_CONSOLE_URL`, the key and
  token from `/servers/<server>` (docker/infisical/README.md).
- **What `docker inspect` shows.** `server.env` becomes the container's environment, so anyone with root
  or Docker on that server can read its settings with `docker inspect`. Keep both to the owner. The console's
  keys and the tunnel's token stay in their files.

### Start it

```
# once: the volume mounted at /mnt/saha_textile_release_console_data, then
install -d -o 1000 -g 1000 -m 0700 /mnt/saha_textile_release_console_data/console
install -d -m 0700 /opt/saha-textile-release-console/env
# server.compose.yaml in /opt/saha-textile-release-console, env/server.env, env/console.env and env/tunnel-token
# as above, then
CONSOLE_IMAGE=ghcr.io/<owner>/saha-textile-release-console@sha256:… \
  docker compose -f server.compose.yaml up --detach --wait
```

The console runs as `node` (uid 1000), so its data folder belongs to that user. That is the by-hand
way; the tools deploy below does all of it.

### Its server: first boot and deploy

| Piece                                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `first-boot.yaml`                    | The tools server's user data, filled by `pnpm console:first-boot -- --out <file>` (`scripts/release-console/tools-first-boot.mjs`): admin and deploy users, SSH only through that server's own tunnel (not the console's), Docker, 2 GiB swap, UFW, security patches, chrony with its minute's report for the agent (`status/clock.json`), and the DigitalOcean volume `saha-textile-release-console-data` mounted at `/mnt/saha_textile_release_console_data` (formatted only when empty) with `console/` owned by uid 1000. Its deploy key pair is made once in `~/.release-console/servers/saha-textile-tools/`. |
| `bin/receive-console.sh`             | The deploy user's only command (forced by its SSH key). `start`: checks and installs `server.compose.yaml`, `compose.env` (the image pinned by digest, sizes), `env/server.env` (0600), `env/console.env` (0400, the console's uid) and `env/tunnel-token` (0400, cloudflared's uid), pulls, starts and waits until healthy, then puts back what is missing to keep the server's clock and says when it is off. `stop`: stops both containers; the data stays on the volume. Refuses to start when the volume is not mounted.                                                                                       |
| `.github/workflows/deploy-tools.yml` | By hand, in the `tools` GitHub environment. `start` finds this commit's console image in GHCR (or builds and pushes it), reads `/tools` and `/release-console` of `saha-textile-tools` as the tools deploy identity (`scripts/release-console/tools-release.mjs`), and ships the folder over the SSH tunnel. `stop` stops the console there.                                                                                                                                                                                                                                                                        |
| `publish-images.yml`                 | Publishes the console image (`saha-textile-release-console`, optional, like the agent and the portal) with every staging merge.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Infisical, the console's own project `saha-textile-tools · prod` (owner, 7 Dec 2026; Viewer for the
`github-deploy-tools` identity only): `/tools` holds `CONSOLE_ORIGIN` (https), `CONSOLE_ACCESS_TEAM`,
`CONSOLE_ACCESS_AUD`, `CONSOLE_TUNNEL_TOKEN`; optional `CONSOLE_ACCESS_AGENT_AUD` (the agents' Access application,
saved by Create), `CONSOLE_ACCESS_READER_ID`, `CONSOLE_INFISICAL_*`, `CONSOLE_MEMORY`, `CONSOLE_HEAP_MB` and the
push key pair `CONSOLE_PUSH_*`. `/release-console` holds the console's own keys, written into `env/console.env`. The
tunnel token is written to its own file only, never into `server.env` or the key file.

The `tools` GitHub environment: variables `INFISICAL_IDENTITY_ID` (may read that folder only),
`SERVER_SSH_HOST`, `SERVER_SSH_KNOWN_HOSTS`; secrets `DEPLOY_SSH_KEY`, `CF_ACCESS_CLIENT_ID`,
`CF_ACCESS_CLIENT_SECRET`; a required reviewer.

The console makes this server and fills that environment in one Create, after the PIN: Cloud › DigitalOcean ›
Droplets › Create droplet, the **tools** choice (tools brief, approved 7 Dec 2026). It makes the server's own
tunnel, its first-boot file (through the Mac helper's `/server/tools-first-boot`), finds the volume
`saha-textile-release-console-data` in the region or makes it (10 GB), the droplet and a Cloud Firewall letting
nothing in, and waits for the tunnel (Server ready). Then, as a staging or production create does: the SSH host
`ssh-tools.<zone>` on that tunnel, its Access application with a new deploy service token, and the `tools`
environment's `SERVER_SSH_HOST`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`, `DEPLOY_SSH_KEY` (read from this
Mac, never shown), its branch and tag rules and `SERVER_SSH_KNOWN_HOSTS` (read through the tunnel).
`INFISICAL_IDENTITY_ID` is set when `docker/infisical/variable-names.json` gives the local project a
`deployIdentityId`, and the required reviewer is yours to add; what Create cannot set stays on its ready card with
the reason. Deploy tools stays a separate step.

## Server or Mac: switching at any time

One Cloudflare tunnel carries the console's address (`console.sahatextile.com`, where the agents
send) to wherever the console runs: the `cloudflared` service of `server.compose.yaml` on its server,
or the `tunnel` service of `compose.yaml` (profile `tunnel`) on this Mac. Only one console holds the
data and takes the agents' frames at a time.

```
# Server → Mac
pnpm console:move --from https://console.sahatextile.com --to http://127.0.0.1:4400
pnpm console:tunnel start            # this Mac takes the address
# then Deploy tools, action stop      (the server's console and connector stop)

# Mac → server
pnpm console:move --from http://127.0.0.1:4400 --to https://console.sahatextile.com
# then Deploy tools, action start     (the server takes the address)
pnpm console:tunnel stop
```

- **Nothing is missing.** The console that hands over stops taking frames first and answers the
  agents "not now"; each agent keeps one frame per 30 s on its own volume for 7 days and sends them
  oldest first once a console answers. The same holds while the Mac is shut: open it within 7 days.
- **The copy** holds the console's database: history, alerts, the agents' pinned public keys,
  projects, settings, people's names, login IDs and pictures, and the activity log. Never a PIN, a password, a
  passkey or a key value (the receiving console keeps its own). Each side asks your login ID and your PIN there. The receiving console saves its own data to
  `move/before-….db` first (`pnpm console:move undo` puts it back) and refuses a copy older than what
  it holds unless `--force`.
- **`pnpm console:tunnel start`** reads `CONSOLE_TUNNEL_TOKEN` and the Access settings from
  `/tools` with your Infisical login, and starts only when this Mac's console holds
  the data and the server's does not (it asks both; with Access in the way, set `CF_ACCESS_CLIENT_ID` /
  `CF_ACCESS_CLIENT_SECRET`, or pass `--server-moved-out`). It writes `env/tunnel.env` (the Access
  settings: everything that comes through the tunnel must carry an Access sign-in, while this Mac's own
  browser and agents go on as before) and `env/tunnel-token`, both 0600 and git-ignored.
- **An https console** sits behind Access: `pnpm console:move` sends `CF_ACCESS_CLIENT_ID` /
  `CF_ACCESS_CLIENT_SECRET` when set (a service token the people's Access application lets in).
