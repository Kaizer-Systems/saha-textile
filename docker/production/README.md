# Production stack

The staging and production stack. The full design is in
`docs/engineering-live-context/production-deployment-plan.mdx`.

Prove it on this machine with throwaway secrets, without any cloud account:

```bash
pnpm production:proof
pnpm production:proof clean
```

## One release folder

Each deploy unpacks into `/opt/saha-textile/releases/<id>/`:

| Path                   | From                                                        |
| ---------------------- | ----------------------------------------------------------- |
| `compose.yaml`         | This folder                                                 |
| `nginx/`               | This folder                                                 |
| `bin/`                 | This folder                                                 |
| `required-secrets.txt` | This folder                                                 |
| `release.env`          | The deploy job: image digests, hostnames, public client IDs |
| `secrets/`             | The deploy job, from the GitHub Environment                 |
| `agent/`               | Only with a server agent key: see "The server agent" below  |

A release keeps its own secrets and public config, so a rollback returns to the settings it ran
with. The newest three releases and their images stay on disk.

`certs/` sits beside the releases, in `/opt/saha-textile/certs/`: `origin.pem`, `origin.key`,
`origin-ca.pem` (Cloudflare's Origin CA root) and `cloudflare-client-ca.pem` (the certificate
behind Authenticated Origin Pulls).

A release may carry any of these four from Infisical's `/infrastructure`. `deploy.sh` checks them
before anything starts: each certificate parses and has not expired, and `origin.pem` belongs to
the key it will be used with, whether that key comes from the release or is already on the server.
It installs them only right before the switch, keeps the copies it changed, and puts those back if
the new release does not come up healthy; once the release is live the kept copies are deleted.
Each file is rewritten in place, never replaced, because the edge mounts each one as a single file
and would not see a new one.

## An environment not behind Cloudflare

`EDGE_TLS=public` in `/deployment` (release.env) is for a domain whose DNS lives at DigitalOcean
(Release Path brief M10). The edge then asks for no Cloudflare client certificate, takes the visitor's
address from the connection, and serves a Let's Encrypt certificate that `bin/renew-certs.sh` gets by
DNS-01 at DigitalOcean (`/infrastructure/do-dns-token`, `/deployment/ACME_EMAIL`): when a deploy finds
it missing or within 30 days of its end, and daily from the server's timer. The trade-off: no
Cloudflare firewall, attack protection or cache in front. The Cloud Firewall then opens 443 to everyone.

## Data-service secrets

`data-secrets/` also sits beside the releases. It holds the six files the database, Redis and search
containers read: `mongo-keyfile`, `mongo-root-username`, `mongo-root-password`, `mongo-app-password`,
`redis-password` and `meilisearch.toml`. Those containers keep running from one release to the next,
and Compose never re-reads a running container's mounts. A release folder would not do: a later
cleanup deletes it, and the containers could not start again after a reboot.

The first deploy copies the six files from its release. A later release that carries different ones
is refused before anything changes, naming the files, unless it was started with rotation: the apps
would otherwise get a password the database, Redis or search never saw.

### Rotation

`pnpm secrets:release … --rotate [--restart-database]` (the deploy workflow's `rotate` and
`restart_database` inputs) writes `rotation.txt` into the release. The deploy then changes each
running service before the switch, while the old release keeps serving, keeping the server's old
copies in `<release>/data-secrets-before/` until the release is live:

| File                  | How it changes                                                                    |
| --------------------- | --------------------------------------------------------------------------------- |
| `mongo-root-password` | `changeUserPassword`, logged in with the old one; first, since later steps use it |
| `mongo-app-password`  | the database step's `updateUser`                                                  |
| `redis-password`      | `CONFIG SET requirepass`; clients already signed in stay signed in                |
| `meilisearch.toml`    | search restarts (a few seconds); the API's search key is read again               |
| `mongo-keyfile`       | used from MongoDB's next start, or a restart now with `restart-database`          |
| `mongo-root-username` | refused: the name cannot change on a running database                             |

Any failure afterwards, up to the health check, puts every old copy and value back before the
previous release is restored. `bin/rollback.sh` brings the previous release's values back too, so a
rollback past a rotation reaches its data; after a leak, deploy a fix instead.

## Files in `secrets/`

| File                  | Holds                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.env`             | API and worker settings. `required-secrets.txt` lists every name a deploy insists on                                                                                                                                |
| `backup.env`          | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_DEFAULT_REGION`, `BACKUP_BUCKET`, `BACKUP_ENDPOINT`, `BACKUP_AGE_RECIPIENT`                                                                                      |
| `mongo-keyfile`       | Replica set key, base64                                                                                                                                                                                             |
| `mongo-root-username` | Administrator name                                                                                                                                                                                                  |
| `mongo-root-password` | Administrator password                                                                                                                                                                                              |
| `mongo-app-password`  | The API's database password, the same as `MONGODB_PASSWORD`                                                                                                                                                         |
| `redis-password`      | The same as `REDIS_PASSWORD`                                                                                                                                                                                        |
| `meilisearch.toml`    | `master_key`, `env = "production"`, `no_analytics = true`                                                                                                                                                           |
| `storefront.env`      | Written by the deploy from `api.env` for a server that runs the shop: `SHOP_SERVER_TOKEN` only, the shop server's key for the API's `/internal/` routes, read as a server-only env file (never the public settings) |

`api.env` must be readable by uid 1000, the user inside the API image.

## Commands

```bash
sudo -n bin/receive-release.sh            # the deploy user's only command: a release, or `rollback`
bin/restart.sh <service>[-<n>] <live-release-folder>   # one part of the live release, each copy in turn
bin/deploy.sh /opt/saha-textile/releases/<id>
bin/deploy.sh --check-only <release-folder>
bin/rollback.sh
bin/backup.sh
CONFIRM_REPLACE_DATA=yes bin/restore.sh <backup-stamp> <age-identity-file>
bin/restore.sh pause                      # on the other servers of a layout, before a restore; `resume` after it
bin/restore.sh search                     # the search index only
```

Each deploy also brings `/opt/saha-textile/bin/receive-release.sh` and `observe.sh` up to date from
its release, so a server made earlier learns new requests.

Before anything is pulled or started, a deploy checks the server's clock (`check_clock` in `bin/lib.sh`): it installs or
starts chrony and its minute's report (`status/clock.json`) where they are missing, never restarts a chrony that runs,
warns past 500 ms, and stops past 5 seconds. A new server waits for its first answer from a time server.

**Restarting a container from the Release Console** (owner, 7 Dec 2026). The console's Restart on a server starts the
Deploy workflow's `restart` action (`environment`, `server`, `container`, and `request`, the console's own id for it,
in the run's name) on the environment's own branch, after the device check. Restarts have their own concurrency group,
so one waiting for approval never holds a deploy back. Its job `Restart on <environment>` waits for the environment's
reviewer like a deploy (production for the owner), then reaches the server as a deploy does and sends
`restart <part>` (`scripts/deploy/restart-part.sh`). `receive-release.sh` takes only a part name, and `bin/restart.sh`
restarts only a service of the live release's compose file on that server: `worker` restarts (or, when stopped,
starts) each copy in turn, the next once the last is ready, so a part with two copies keeps serving; `api-2` does
that one copy. The server refuses a restart while another change holds it (its lock, `change.flock`: a release received or
deployed, a wave, an undo, a retire, a move step, a rollback, another restart) and while a release received for a
layout is still being deployed in waves (`deploying`, removed when it goes live or is undone, ignored after 6 hours).
A server whose live release predates `bin/restart.sh` says so until its next deploy.

**Scaling a part without a deploy** (droplet brief SC4, SC5). The Scale workflow (`.github/workflows/scale.yml`:
`environment`, `part` shop or api, `copies` 1 to 4, `reason`, and `request`, the console's own id) has its own
concurrency group per environment and waits for the environment's reviewer. Its job `Scale on <environment>` finds the
server the layout puts the part on and sends `scale <part> <copies>` with three lines (who, why, the request)
(`scripts/deploy/scale-part.sh`). `bin/scale.sh` refuses while the server is busy (the same `change.flock` and
`deploying` as a restart, and it never waits). Up checks the room first (about `idleCores` idle cores and the copy's
memory ceiling plus `spareMb` free per added copy, from the layout's `scaling.guards`, in the release's
`layout/scaling.env`) and refuses with the figures; each new copy must be ready within 3 minutes or every new one is
removed. Down takes the highest-numbered copies out of the edge's traffic, then stops them within their grace. Each
change is recorded in `/opt/saha-textile/status/scale.json` (count, from, the layout's count, who, why, when, request,
and the last 200 changes). A deploy keeps the recorded count, never fewer than the layout's own.

**Taking one copy out of traffic** (scaler design §3; droplet brief Part 6, dialog 1). `receive-release.sh` takes
`traffic <copy> out|in` with two lines (who, why), under the same lock and refusals as a scale, and runs
`bin/traffic.sh`. The copy is a container's name (`saha-textile-api-2`). The shop, the API and the admin leave the
edge's list (`down`, a graceful reload); the worker stops taking jobs on its own `POST 127.0.0.1:4001/control/hold`
and takes them again on `/control/resume`. The last copy of a part taking traffic or jobs is never taken out. Who is
out is kept in `/opt/saha-textile/status/traffic.json` (service, by, `failing` from the scaler or `held` by a person,
reason, since), and every list of copies `bin/lib.sh` writes honours it, a deploy's, a restart's and a scale's, so a
copy a person holds out stays out until a person puts it back; an entry whose container is gone is dropped. A
person's `in` checks the copy's ready address twice, 5 seconds apart; a copy that fails stays out, held now by the
scaler, which puts it back once it is healthy.

**The server's scaler, deploy side** (scaler design §1, §2). Each server that runs a part that scales gets
`env/scaler.env` in its release (the API's `OPS_TOKEN` only, for the read-only `/ops`), given to the scaler's user
(uid 1000, `0400`) with the release's secret files before any container starts (`own_secrets`, in `deploy.sh` and the
stage wave). Once a release is live (a deploy, a wave's `live`, a rollback), `bin/lib.sh`'s `sync_scaler` makes
`/opt/saha-textile/scaler/` (`host/`, root's; `requests/` and `out/`, the scaler's user's), copies the release's
`layout/scaling.json` to `host/layout.json`, and installs or restarts
`saha-textile-scaler-host.service`, the host helper whose script is the live release's own `bin/scaler-host.sh`
(`first-boot.yaml` installs the same unit on a new server). None of it ever fails a deploy: a problem is one WARNING
line. The scaler's image (`SCALER_IMAGE`) is kept with the others when old releases are pruned.
The decider itself is `parts/scaler.yaml`, added to a server that runs a part that scales once its release names
`SCALER_IMAGE` by digest: no Docker socket, no capability, a read-only file system, `/proc` and the cgroup tree read
only, the scaler folder and `env/scaler.env` mounted, at a fixed address, the last of `PRIVATE_SUBNET`
(`PRIVATE_SCALER_ADDRESS` in the server's `release.env`; a release whose `PRIVATE_GATEWAY` is that address is refused).
The edge sends it one short line per request that reached a copy (part, copy, time, status), over UDP syslog to that
address on port 5514 (`edge/snippets/scaler-log.conf`, empty on a server without a scaler); a micro-cache hit sends
none. The deploy replaces the scaler, never runs two.

**The nightly backup** (plan §11). Besides the backup before every production deploy, the first boot's timer
`saha-textile-backup.timer` runs `/opt/saha-textile/bin/nightly-backup.sh` at 02:30 IST (21:00 UTC, up to 10 minutes
later at random), before the 04:00 IST reboot check; a night the server was off runs after it boots. It runs the live
release's own `bin/backup.sh` on that release, as `deploy.sh` does, and only in production; before the first deploy it
does nothing. `backup.sh` writes `/opt/saha-textile/status/last-backup` (the backup's time). A failure writes
`status/last-backup-failed`: the time, then one line of why (backup.sh's `FAILED:` line, or the step it stopped in);
the next backup that works removes it. The output goes to the journal (`journalctl -u saha-textile-backup`), step names
only. With a layout, the timer is on every server that runs MongoDB or Redis, and each backs up what it runs. A copy's
folder in the bucket gets the mark `whole` last, after every step ended well; the restore, the check on the backup's age
and the next nightly run count marked copies only. The month's first whole nightly copy is kept for a year too, in
`monthly/`, on whatever day it is made.

**A restore** (`bin/restore.sh`). The copy, from `daily/` or else `monthly/`, is downloaded, decrypted and read to its end
first; until that has worked nothing is touched and the shop keeps serving. Then the restore takes the environment's lock
and the server's, stops the apps (visitors see the back-in-a-moment page), shuts the shop's login out of the database, and
saves the database as it stands (the safety copy). It empties the database, restores the copy, runs the live release's
steps on it, starts and checks every part, and rebuilds the search index. Stopped while it replaces the data, it prints
the command that puts the safety copy back. Until a restore has finished, the file `restoring` keeps the apps stopped
through any restart of the server, and refuses deploys, restarts, scaling, the nightly reboot and backups there. A copy
with no mark is restored with a warning when it is older than the first marked one; a later one is a backup that failed,
and needs `CONFIRM_COPY_NOT_WHOLE=yes`. `CONFIRM_NO_SAFETY_COPY=yes` goes on when no safety copy can be made.

The `observer` user is the Release Console's read-only way in (Release Path brief Q8). Its key, made
on the console's machine, is forced to `sudo -n /opt/saha-textile/bin/observe.sh`, which answers
only `containers`, `logs <service> [--since <1-60>] [--errors]`, `releases` and `disk`, each as one
JSON document, and refuses anything else. The deploy workflow's `action: rollback` sends the one line
`rollback`, and the live release's `bin/rollback.sh` puts the previous release back from images on
disk.

`--check-only` runs only the checks on the release folder itself and starts nothing: images pinned by
digest, every `release.env` setting, every secret file, every name in `required-secrets.txt`, the
payment host, and the addresses kept both as a URL and as a host (`SITE_URL` and `STOREFRONT_HOST`,
`ADMIN_URL` and `ADMIN_HOST`, `API_URL` and `API_HOST`, `SPACES_CDN_URL` and `CDN_HOST`,
`SPACES_ENDPOINT` and `SPACES_HOST`, `ADMIN_APP_URL` and `ADMIN_URL`), which must agree. A real
deploy runs the same checks first, plus the droplet's certificates.

A required name may be blank on a server only when the release says so: `allowed-blank.txt` in the
release folder (written by `pnpm secrets:release … --allow-blank NAME`) lists it, the name carries the
`may-deploy-blank` tag in `required-secrets.txt`, and `secrets/api.env` names the same list in
`RELEASE_ALLOWED_BLANK`. The check prints those names and refuses any record that breaks one of the
three. Today only `MSG91_AUTH_KEY` and the three media keys carry the tag.

The first administrator is the one step that stays manual, because it prints a credential. Run it
over SSH, never from a workflow:

```bash
docker exec -it "$(docker compose --project-name saha-textile ps --quiet api | head -n 1)" \
	node dist/create-first-admin.js --email <address>
```

## The server agent

The Release Console's server agent (Servers Anywhere brief D1, owner decision E2 A) rides along with a
deploy once the console has linked the server: the environment's Infisical project then holds
`/servers/saha-textile-<environment>/AGENT_KEY`. The release step (`scripts/secrets/agent.mjs`) adds:

| Path                  | Holds                                                                                                                                                                                                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent/compose.yaml`  | The agent's Compose part, `docker/release-console-agent/compose.yaml`, copied as it is                                                                                                                                                                                                                     |
| `agent/env/agent.env` | `CONSOLE_URL`, `AGENT_SERVER`, `AGENT_ENVIRONMENT`, `AGENT_KEY`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`: the key and that server's own Access service token from `/servers/<server>`, the console's address from `/release-console-agent`. Written `0600`, where the Compose part mounts it from |
| `AGENT_IMAGE`         | In `release.env`: the agent's image from GHCR, pinned by digest (`publish-images.yml` builds it with the others)                                                                                                                                                                                           |

- **After the release is live**, `deploy.sh` starts or updates the agent from `agent/` as the Compose
  project `saha-textile-release-console-agent`: the image from disk when it is there, else pulled by
  digest; `DOCKER_GID` read from `/var/run/docker.sock`; `agent.env` handed to that group (`0640`), the
  only group the agent's `node` user joins. `rollback.sh` does the same for the release it returns to.
- **A release without `agent/`** (no key, or the key was revoked) stops and removes an agent still
  running. A rollback to a release older than a new key brings back that release's agent with its old
  key: the console refuses its frames until the next deploy.
- **It never fails a deploy or a rollback.** Anything wrong with the agent is one `WARNING:` line that
  names settings only, and the release stays live. `--check-only` checks `agent/` the same way: one
  `WARNING:` line, never a refusal. A key whose image or console address is missing leaves `agent/` out
  of the release, with a `WARNING:` line in the deploy job.
- Never on this computer: a release with `DEPLOY_ENV=local` leaves the agent alone.

## Layouts: parts on several servers

Which server runs which parts is a layout file per environment (`layouts/README.md`): everything on one server (no
file, today), one server per part, or any grouping. Each server's compose file is put together from `parts/`
(`parts/README.md`); with one server it is `compose.yaml`, word for word. A layout with several servers deploys in
waves (`bin/deploy-wave.sh`, through `bin/receive-release.sh`'s `wave`, `undo`, `retire`, `status` and `layout`
requests), and moves a data part with `bin/move-step.sh` (`move` requests), both driven from the deploy runner by
`scripts/deploy/deploy-layout.sh` and `scripts/deploy/move-part.sh`.

- **The plan:** `pnpm layout:plan -- <environment>` prints what the deploy would do with that environment's layout
  (the same code as the deploy; `--layout <file>` plans another file, such as an example).
- **The pull request's check** (CI job **Layouts**; on a Mac, `pnpm layout:check -- plans`, then `links`): every
  `layouts/<environment>.yaml` is planned, and a file that is not valid, a stop, or a warning not accepted in the
  file fails, because the deploy would stop on it. Then, for every layout with more than one server
  (the environments' files and `layouts/examples/`), each server's link settings are written with stand-in private
  addresses and throwaway certificates from `scripts/deploy/internal-tls.sh`, and checked with `nginx -t` in the
  link's own pinned image (`parts/link.yaml`). The same check passes on the owner's Mac with Docker (7 Dec 2026, 12
  servers of the three examples), and two link containers there carried a connection across with TLS both ways and
  refused a client with no certificate or another environment's.
- **Each server's first boot:** `pnpm layout:first-boot -- <environment> <server> --out <file>` writes that server's
  user data from `first-boot.yaml` with only the parts it needs (below, "A layout's servers").
- **A data move by hand:** `pnpm layout:move -- <environment> <part> <release folder> <release id>` (or `--undo …`
  / `--remove-old`) runs `move-part.sh` by hand.
- **A move's stages:** `move-part.sh … --step <stage>` runs one stage (`check`, `backup`, `copy`, `verify`, `switch`,
  `watch`, `keep`), as `deploy.yml` runs each as its own step (**Move · Check** … **Move · Keep**); `put-back` runs
  after a failed stage or a cancel (**Move · Put back**). The stages share `WORK/move.state`: the two servers and how
  far the move has come. `MOVE_READY_SECONDS` (600) bounds how long a new search server has to pass its own health
  check (`move search ready`).
- **Putting a move back:** before the switch, put-back removes the new copy (`move <part> drop`) and the old copy goes
  on serving. From the switch on, it stops the new copy only once the old server has taken the part over
  (`move mongo primary`, `move redis master`, or search's `ready`) and the part's name points back at it; otherwise
  it leaves the new copy running and fails, saying what to check over SSH. A put back that was stopped resumes where
  it left off. Once Keep has begun, nothing is put back: put-back finishes Keep, or names what is left to do over SSH.
  A copy that is not kept stops without the 7-day marker (`drop`), and Keep clears a stale marker on the new server
  (`forget`), so `--undo` never starts a copy from it.

### A layout's servers

`first-boot.yaml` marks its parts with `# first-boot part <name>` … `# end of first-boot part <name>`. Today's one
server (`pnpm server:create`, the console's create job) keeps `mongo`, `edge` and `backup`; with a layout,
`scripts/server/layout-first-boot.mjs` keeps for each server what it runs:

| Part      | Kept on a server that…                     | What it sets up                                                                                                                                                                                       |
| --------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mongo`   | runs MongoDB                               | MongoDB's host settings (below)                                                                                                                                                                       |
| `edge`    | runs the shop, the admin or the API        | UFW's 443 and the public certificate's timer                                                                                                                                                          |
| `backup`  | runs MongoDB or Redis                      | the nightly backup's timer ("Commands" above)                                                                                                                                                         |
| `volume`  | keeps data parts on an attached volume     | formats the volume XFS when empty, mounts it at the release's `DATA_VOLUME_PATH` with `noatime`, and keeps Docker stopped while it is missing, so a data part never starts on an empty folder instead |
| `private` | holds parts other servers reach (its link) | the private firewall: those ports answer on the private address to the private network's own range only (`DOCKER-USER`, since Docker's published ports pass by UFW)                                   |

Every server keeps the rest: the admin, deploy and observer users, SSH through its own tunnel, Docker, UFW, swap,
patches and the 7-day reboot rule. Without a layout file the command gives exactly what `pnpm server:create` gives (a
test compares the two). The values come from the same terminal variables as `pnpm server:create`, one server at a
time, since each server has its own tunnel token and deploy key; `--preview` prints the file with the secret markers
left in. A server's volume is the DigitalOcean volume `saha-textile-<environment>-<server>-data`, which DigitalOcean
names in `/dev/disk/by-id/` and the release mounts at `/mnt/saha_textile_<environment>_<server>_data` (dashes become
underscores). The tools server has its own first boot (`pnpm console:first-boot`). Per-server addresses are not in
the file: the Cloud Firewall (by droplet tag, `plan-layout.mjs firewall`) narrows each port to the servers the layout
names, and the link's certificates to the environment's own servers.

### MongoDB's host settings

On every server that runs MongoDB (today's one server always), as MongoDB's 9.0 manual asks for 8.0 and later:

- **Transparent Huge Pages on**, at every boot before Docker starts: `enabled` `always`, `defrag` `defer+madvise`,
  `khugepaged/max_ptes_none` `0`, and `vm.overcommit_memory` `1`, by MongoDB's own unit
  (`saha-textile-transparent-huge-pages.service`;
  [TCMalloc performance](https://www.mongodb.com/docs/manual/administration/tcmalloc-performance/)). THP is
  system-wide; Redis turns it off for its own process (`disable-thp yes`, its default), and Meilisearch's
  documentation names no setting. The `mongo:9.0.4` image already sets `GLIBC_TUNABLES=glibc.pthread.rseq=0`, which
  the same page asks for, so TCMalloc's per-CPU caches work.
- `vm.swappiness = 1` (a server that also runs other software) and `vm.zone_reclaim_mode = 0`, and a readahead of
  32 sectors (16 KiB) on the server's disks
  ([production notes](https://www.mongodb.com/docs/manual/administration/production-notes/)). Other servers keep
  `vm.swappiness = 10`.
- Not set on the host, and why: `net.ipv4.tcp_keepalive_time` belongs to each container's own network namespace, so a
  host value never reaches MongoDB (mongod caps its own sockets at 300 s); open files (64000) are a container limit;
  `noatime` and XFS apply to a layout's data volume, not to today's system disk.
- MongoDB 9.0.0 to 9.0.3 refuse to start on Ubuntu's `7.0.0-XX-generic` kernels; 9.0.4, which we pin, is the first
  that starts there, and only on a kernel built from Linux 7.0.14 or later (production notes). Check
  `/proc/version_signature` on the first droplet before anything else.

## A new server

Every step here changes an account, so each one waits for the owner's yes at the time. Nothing in
the repository runs them by itself.

1. **Plan:** `pnpm server:plan -- staging` prints the droplet, its Cloud Firewall and what the first
   boot sets up. It touches nothing.
2. **Keys made on the Mac, values never in the repository:**
    - a deploy key pair (`ssh-keygen -t ed25519 -f deploy_key -C deploy`): the public half for the
      server, the private half for the GitHub environment's `DEPLOY_SSH_KEY` secret;
    - the admin password's hash for the Recovery Console (`openssl passwd -6`), the password itself
      in NordPass;
    - a Cloudflare tunnel for the server, and its token.
3. **Create:** in a terminal, with `SERVER_ADMIN_SSH_KEY_FILE`, `SERVER_DEPLOY_SSH_KEY_FILE`,
   `SERVER_ADMIN_PASSWORD_HASH` and `SERVER_TUNNEL_TOKEN` set, run
   `pnpm server:create -- staging --yes`. It creates the droplet with the metrics agent, the first
   boot from `first-boot.yaml` (admin and deploy users, SSH on 127.0.0.1 only, Docker from Docker's
   apt repository with local logs and live-restore, cloudflared from Cloudflare's, both sources in
   deb822 form, UFW, 4 GiB swap, security patches with the 7-day reboot rule, MongoDB's host
   settings, `/opt/saha-textile` and `bin/receive-release.sh`) and a Cloud Firewall that lets in 443
   from Cloudflare's ranges only. `pnpm server:destroy -- staging --yes` removes a staging or
   development server; production is never removed by a script.
4. **Cloudflare:** the tunnel's public hostname for SSH (`ssh://localhost:22`), a Cloudflare Access
   application on it with a Service Auth policy and a service token, the shop's DNS records, the
   Origin Certificate and Authenticated Origin Pulls (plan §9). The certificate files go to
   `/opt/saha-textile/certs/`.
5. **The GitHub environment** (`staging` or `production`), read by `.github/workflows/deploy.yml`:

    | Kind     | Name                      | Holds                                                             |
    | -------- | ------------------------- | ----------------------------------------------------------------- |
    | Variable | `INFISICAL_IDENTITY_ID`   | That environment's deploy identity (`docker/infisical/README.md`) |
    | Variable | `SERVER_SSH_HOST`         | The tunnel's SSH hostname (one server; else `/servers/<name>`)    |
    | Variable | `SERVER_SSH_KNOWN_HOSTS`  | The server's host key line, read through the tunnel once          |
    | Variable | `API_HOST`                | The API's public host, for the health check through Cloudflare    |
    | Secret   | `DEPLOY_SSH_KEY`          | The deploy key's private half                                     |
    | Secret   | `CF_ACCESS_CLIENT_ID`     | The Access service token's id                                     |
    | Secret   | `CF_ACCESS_CLIENT_SECRET` | The Access service token's secret                                 |

    With a layout of several servers, each server's SSH host, host key, private address and deploy key go in
    Infisical, `/servers/<name>` (`SSH_HOST`, `SSH_KNOWN_HOSTS`, `PRIVATE_IP`, `DEPLOY_SSH_KEY`), and the
    environment's internal authority in `/internal-tls` (`CA_CERT`, `CA_KEY`, made once with
    `scripts/deploy/internal-tls.sh ca`). The three `SERVER_*`/`DEPLOY_SSH_KEY` settings above are then not needed,
    and each server's first boot comes from `pnpm layout:first-boot` ("A layout's servers" above).

6. **Deploy:** the Release Console's Ship › Live deploy on that environment's tab (or **Run
   workflow** on GitHub). The workflow finds this commit's images in GHCR by its tree, publishes
   them first when they are missing (never for production), waits for the owner's approval, writes
   the release from Infisical, checks it, ships it through the tunnel to the deploy user, whose key
   can only run `bin/receive-release.sh`: it signs in to GHCR with the job's own token, runs
   `bin/deploy.sh` (which checks readiness on the server) and signs out. Then the workflow checks that `/health/live` answers through Cloudflare; the edge answers `/health/ready` only from inside the server.
7. **First administrator:** the one manual step, over SSH, as below.

## Back-in-a-moment pages

When no copy of an app answers, Nginx shows that app's own static page as a 503 with
`Retry-After: 15`. The pages are built into the `ops` image by
`scripts/build-fallback-pages.mjs`, and each deploy copies them to
`/opt/saha-textile/edge/fallback/`, filling in the shop name, logo and site address from
`GET /storefront/brand`.

| Host                          | Shows                                                                       |
| ----------------------------- | --------------------------------------------------------------------------- |
| Storefront                    | English or Bengali, from `/bn/` or `/en/`, otherwise the browser's language |
| Admin                         | English or Bengali, from the browser's language                             |
| API                           | `{"error":"temporarily_unavailable"}`                                       |
| API, at `PAYMENT_RETURN_PATH` | The storefront's payment page, with no refresh                              |

`PAYMENT_RETURN_PATH` defaults to `/payments/ccavenue/return`. When CCAvenue is configured, a
deploy refuses a `CCAVENUE_RETURN_URL` with a different path.
