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

| Part                                             | Where                                                          | Notes                                                                                              |
| ------------------------------------------------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Console container `saha-textile-release-console` | `127.0.0.1:4400`                                               | App and API in one process; read-only file system, no capabilities, 1 GB memory cap (768 MB heap)  |
| Database                                         | volume `saha_textile_release_console_data`, `/data/console.db` | Projects, key links, PIN and password hashes, audit trail, stats history, run history              |
| Mac helper                                       | `127.0.0.1:4419`, `scripts/release-console/runner.mjs`         | Reads the Mac and Docker, container logs, starts the stack and `pnpm pipeline:local`; nothing else |

The container never holds the Docker socket. It reaches the Mac helper at `host.docker.internal:4419`
with the token in `env/runner-token`, which the helper writes on first start.

## Files in `env/` (git-ignored, never in an image)

| File           | Written by                                                                                              | Read by                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `console.env`  | `pnpm console:env`, from Infisical `saha-textile-dev · dev · /release-console`, with your own CLI login | The console, mounted read-only at `/run/secrets/console.env`  |
| `runner-token` | The Mac helper, on its first start                                                                      | The helper and the console (read-only mount)                  |
| `runner.pid`   | `pnpm console:up`                                                                                       | `pnpm console:down`                                           |
| `tunnel.env`   | `pnpm console:tunnel start`, from Infisical `/tools`                                                    | Compose, as the console's Access settings (no file: no check) |
| `tunnel-token` | `pnpm console:tunnel start`                                                                             | The `tunnel` service (cloudflared), mounted read-only         |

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

### Size

| Droplet    | Settings                                                   | Notes                                                                                                                                 |
| ---------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| $6 (1 GB)  | the defaults: `CONSOLE_MEMORY=512m`, `CONSOLE_HEAP_MB=384` | Enough for the screens and the agents' frames. Coverage reads up to three CI runs of about 130 MB each and can run out of memory here |
| $12 (2 GB) | `CONSOLE_MEMORY=1g`, `CONSOLE_HEAP_MB=768`                 | As on this Mac; Coverage works in full                                                                                                |

### Files in `env/` on that server (never in git)

| File           | Holds                                                                                                                                                                                                                  | Mode                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `server.env`   | `CONSOLE_ORIGIN` (the console's https address), `CONSOLE_INFISICAL_CLIENT_ID`, `CONSOLE_INFISICAL_CLIENT_SECRET`, `CONSOLE_INFISICAL_PROJECT_ID`, `CONSOLE_INFISICAL_ENV`, `CONSOLE_ACCESS_TEAM`, `CONSOLE_ACCESS_AUD` | root, `0600`. Compose reads it and hands the names to the console as settings |
| `tunnel-token` | The tunnel's token, one line                                                                                                                                                                                           | owned by `65532` (cloudflared's own user), `0400`                             |

- **Keys.** There is no `console.env` on that server. The console signs in to Infisical as its own
  machine identity (the client ID and secret above) and reads its keys from the project and environment
  that `CONSOLE_INFISICAL_PROJECT_ID` and `CONSOLE_INFISICAL_ENV` name. Give that identity read access
  to the console's keys and nothing else.
- **Layouts.** Run › Layout on the server reads which `/servers/<name>` folders exist (names only) and saves a
  layout server's `PRIVATE_IP` there, in each environment's own project (the name list's staging and production
  projects). For that, give the identity read and write on `/servers/**` in those projects, and nothing else in
  them. Without it the layout's folder checks say they did not look, and Save says the address could not be
  written. A new server's keys are made only on the Mac (Run › Layout says so on the server).
- **Access.** `CONSOLE_ACCESS_TEAM` (the Zero Trust team name) and `CONSOLE_ACCESS_AUD` (the Access
  application's audience tag) let the console check every request's Access token itself, so a request that
  did not come through Access is refused even inside the server.
- **Agents.** Each server's agent sends to the console's https address through Access, with that
  server's own service token. A deploy writes both into the agent's settings once the server has an
  `AGENT_KEY`: the address from the project's `/release-console-agent/AGENT_CONSOLE_URL`, the key and
  token from `/servers/<server>` (docker/infisical/README.md).
- **What `docker inspect` shows.** `server.env` becomes the container's environment, so anyone with root
  or Docker on that server can read the identity's secret with `docker inspect`. Keep both to the owner.
  The tunnel's token stays in its file.

### Start it

```
# once: the volume mounted at /mnt/saha_textile_release_console_data, then
install -d -o 1000 -g 1000 -m 0700 /mnt/saha_textile_release_console_data/console
install -d -m 0700 /opt/saha-textile-release-console/env
# server.compose.yaml in /opt/saha-textile-release-console, env/server.env and env/tunnel-token as above, then
CONSOLE_IMAGE=ghcr.io/<owner>/saha-textile-release-console@sha256:… \
  docker compose -f server.compose.yaml up --detach --wait
```

The console runs as `node` (uid 1000), so its data folder belongs to that user. That is the by-hand
way; the tools deploy below does all of it.

### Its server: first boot and deploy

| Piece                                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `first-boot.yaml`                    | The tools server's user data, filled by `pnpm console:first-boot -- --out <file>` (`scripts/release-console/tools-first-boot.mjs`): admin and deploy users, SSH only through that server's own tunnel (not the console's), Docker, 2 GiB swap, UFW, security patches, and the DigitalOcean volume `saha-textile-release-console-data` mounted at `/mnt/saha_textile_release_console_data` (formatted only when empty) with `console/` owned by uid 1000. Its deploy key pair is made once in `~/.release-console/servers/saha-textile-tools/`. |
| `bin/receive-console.sh`             | The deploy user's only command (forced by its SSH key). `start`: checks and installs `server.compose.yaml`, `compose.env` (the image pinned by digest, sizes), `env/server.env` (0600) and `env/tunnel-token` (0400, cloudflared's uid), pulls, starts and waits until healthy. `stop`: stops both containers; the data stays on the volume. Refuses to start when the volume is not mounted.                                                                                                                                                  |
| `.github/workflows/deploy-tools.yml` | By hand, in the `tools` GitHub environment. `start` finds this commit's console image in GHCR (or builds and pushes it), reads `/tools` from Infisical as the tools deploy identity (`scripts/release-console/tools-release.mjs`), and ships the folder over the SSH tunnel. `stop` stops the console there.                                                                                                                                                                                                                                   |
| `publish-images.yml`                 | Publishes the console image (`saha-textile-release-console`, optional, like the agent and the portal) with every staging merge.                                                                                                                                                                                                                                                                                                                                                                                                                |

Infisical, `saha-textile-local · dev · /tools` (the console's own keys stay in
`/release-console`): `CONSOLE_ORIGIN` (https), `CONSOLE_INFISICAL_CLIENT_ID`,
`CONSOLE_INFISICAL_CLIENT_SECRET`, `CONSOLE_INFISICAL_PROJECT_ID`, `CONSOLE_INFISICAL_ENV`,
`CONSOLE_ACCESS_TEAM`, `CONSOLE_ACCESS_AUD`, `CONSOLE_TUNNEL_TOKEN`; optional
`CONSOLE_ACCESS_AGENT_AUD`, `CONSOLE_ACCESS_READER_ID`, `CONSOLE_INFISICAL_SITE`,
`CONSOLE_INFISICAL_PATH`, `CONSOLE_MEMORY`, `CONSOLE_HEAP_MB`. The tunnel token is written to its own
file only, never into `server.env`.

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
  projects, settings and the activity log. Never the PIN, the password or a key value (the receiving
  console keeps its own). Each side asks its own PIN. The receiving console saves its own data to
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
