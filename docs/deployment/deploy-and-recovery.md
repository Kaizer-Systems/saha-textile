---
title: Deploy and recovery
description: Release folders, the side-by-side deploy, rollback, first run, secrets, backups, restore and monitoring.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
source_of_truth:
    - docker/production/README.md
    - docker/production/bin/lib.sh
    - docker/images/worker-health.sh
    - docker/production/bin/scale.sh
    - docker/production/bin/traffic.sh
    - scripts/deploy/scale-part.sh
    - .github/workflows/scale.yml
    - docker/production/bin/deploy.sh
    - docker/production/bin/rollback.sh
    - docker/production/bin/backup.sh
    - docker/production/first-boot.yaml
    - docker/production/bin/restore.sh
    - docker/production/bin/boot.sh
    - docker/production/bin/receive-release.sh
    - docker/production/bin/observe.sh
    - .github/workflows/deploy.yml
    - docker/production/required-secrets.txt
    - scripts/production-proof.sh
    - scripts/build-fallback-pages.mjs
    - docker/production/nginx/edge.conf.template
    - docs/engineering-live-context/production-deployment-plan.mdx
---

# Deploy and recovery

The scripts in `docker/production/bin/` deploy, roll back, back up and restore one environment. `pnpm production:proof` runs all of them on one machine with throwaway secrets, a local registry, an S3-compatible store and a local certificate authority, and checks the result.

This page describes an environment on one server, the arrangement used when the environment has no layout file. With a layout file the same steps run on each server in waves; see [Layouts](./compose-and-kubernetes.md#layouts-one-server-or-several).

## Release folders

```text
/opt/saha-textile/
├── releases/<id>/
│   ├── compose.yaml
│   ├── nginx/
│   ├── bin/
│   ├── required-secrets.txt
│   ├── release.env        image digests, hostnames, public client IDs
│   ├── secrets/           API, database, search and backup credentials
│   ├── public/            rendered config.json files
│   └── agent/             the server agent's Compose part and settings (only with an agent key)
├── current -> releases/<id>
├── previous -> releases/<id>
├── certs/                 Origin Certificate, Origin CA root, origin pull certificate
├── data-secrets/          the six files the database, Redis and search containers read
├── edge/                  the files the running Nginx reads
└── status/              last-backup, last-backup-failed after a failed nightly backup, last-boot-failed while a part is not back after a restart, clock.json every minute
```

Each release keeps its own secrets and public config, so a rollback returns to the settings that release ran with. The newest three releases and their images stay on disk. `data-secrets/` sits beside the releases, because the database, Redis and search containers keep running from one release to the next and Compose never re-reads a running container's mounts.

Compose mounts each secret file into its container as the file itself, so the container sees the file's owner and mode on the server. The release arrives owned by root, so the deploy gives each file in the release's `secrets/` and `env/` and in `data-secrets/` to the user its container runs as, readable by that user alone (`0400`). It does this right after its checks, or in the stage wave on each server of a layout, so every file is ready before a container starts. `env/rotation.env`, the zone's DNS token for the watchers, stays root's alone:

| File                                          | Owner                       | Read by                                                                                                  |
| --------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------- |
| `api.env`                                     | 1000, the node image's user | the API and the worker                                                                                   |
| `env/scaler.env`                              | 1000, the scaler's user     | the scaler                                                                                               |
| `mongo-*`                                     | 999, MongoDB's user         | MongoDB, which reads the administrator's name and password after dropping to that user                   |
| `portal-tunnel-token`, `console-tunnel-token` | 65532, cloudflared's user   | the tunnels                                                                                              |
| every other file, `portal-service.env` too    | root                        | Redis, its Sentinels and search, which run as root; Docker itself, for the env files; the deploy scripts |

No other account can read any of them. `pnpm production:proof` runs as the developer's own user, which cannot give a file away, and Docker Desktop shows every shared file as readable. So the proof checks each secret a container mounts against the user that container runs as. `scripts/deploy/secret-owners.test.mjs` sets the owners as root on a Docker volume and reads every file as each service's user, as on a Linux server.

## Deploy

The deploy workflow ships the release folder through the Cloudflare tunnel to the `deploy` user, whose key can run only `bin/receive-release.sh`. That script signs in to GHCR with the job's own token, runs `bin/deploy.sh <release-folder>` and signs out. `deploy.sh` runs these steps, and every step is safe to repeat.

1. Check the release: images pinned by digest, every required name present, certificates in place, the CCAvenue host allowed by the storefront's CSP, and an `https://` CDN address. The same checks run alone with `bin/deploy.sh --check-only <release-folder>`, which starts nothing.
2. On the server, hold its memory to the size the layout plans it at, and check its clock: put in place what keeps it where that is missing, warn past 500 ms, and stop past 5 seconds or, on a new server, until a time server has answered ([The server's clock](./production-topology.md#the-servers-clock)). A layout's servers all do this in the first wave, before any of them starts a data service.
3. Compare the six data-service files with the server's `data-secrets/`. The first deploy copies them. A later release that carries different ones is refused before anything changes, unless it was started with rotation.
4. In production, take an encrypted backup (`bin/backup.sh <live release> now`).
5. Pull the images by digest.
6. Render the public `config.json` files. The admin's `mapsUrl` is the environment's `SPACES_CDN_URL` followed by `/maps/order-atlas`, where the order globe's map files are.
7. Start MongoDB, Redis and Meilisearch, which a deploy never restarts.
8. When the release rotates secrets, change each running service (see Rotation below).
9. Start the replica set once, and keep the API's database user in step with its password.
10. Make the API's search key on the search server when it is missing: the key with the fixed id the release names (`SEARCH_KEY_UID`), whose value the release already gave the API (it follows from the id and the master key), so it is never stored as a separate secret and every search copy accepts it.
11. Run the [release steps](./release-steps.md), `node dist/release-steps.js --postal-places`, from the new release's image while the old release keeps serving. The first failed check stops the deploy here, before the switch:
    - **System roles and permissions:** first-run setup adds the administrator role, currencies and notification templates when missing and leaves existing rows alone. Then a check confirms that the Administrator role holds every permission code.
    - **Database indexes:** compared with the models and rebuilt where they differ.
    - **Data migrations:** each listed migration runs once and is recorded in `releaseMigrations`.
    - **Postal places:** the order globe's postal places are loaded from the environment's bucket once per map version (see [Postal places](./release-steps.md#postal-places)). With no map files in the bucket, this step is skipped and the release goes ahead.
    - **Search index:** settings and search words are applied. The index is built only when the search version rises: `products_v<N>` is built beside the live one, the deploy waits on the engine's own progress, and changes saved during the build are replayed into it. If search is down and the version is unchanged, this step is skipped and the release goes ahead; product changes wait in the search change queue until search returns.
12. Install the release's certificates, when it carries any, keeping the server's own copies until the release is live.
13. Swap the apps side by side.
14. Install the back-in-a-moment pages, with the shop's name and logo.
15. Check that MongoDB and Redis are up (a part the API works without may read `degraded`: search, or PayPal after a refused sign-in), that both `config.json` files parse and name the right API, and that the admin's `config.json` names this environment's map files.
16. Bring the `deploy` and `observer` users' commands (`bin/receive-release.sh`, `bin/observe.sh`) up to date when the release changes them, then mark the release as current.
17. Start or update the Release Console's server agent from `agent/`, or stop it when the release carries none. This step never fails a deploy: a problem with the agent is one `WARNING:` line naming settings only, and the release stays live. `--check-only` checks `agent/` the same way.
18. Bring the server's scaler up to date: its scaling rules from the layout (`scaler/host/layout.json`), its settings file readable by its own user, and its host helper (`saha-textile-scaler-host.service`) started again on the release's script. This step never fails a deploy: a problem is one `WARNING:` line.
19. Bring the reboot check up to date: `/usr/local/sbin/saha-textile-reboot-check` and its 10-minute timer, which hand the decision to the live release's `bin/reboot-check.sh` (see [Hosting topology](./production-topology.md#droplet-hardening)). The same goes for `/usr/local/sbin/saha-textile-boot` and its unit, which bring the parts back after a restart ([After a server restarts](#after-a-server-restarts)). This step never fails a deploy either.

### Side-by-side swap

```mermaid
sequenceDiagram
    participant D as deploy.sh
    participant Old as Old copies
    participant New as New copies
    participant N as Nginx
    D->>New: start next to the old ones
    loop until ready or timed out
        D->>New: health check, then /health/ready (API)
    end
    alt never ready
        D->>New: remove
        Note over Old: keeps serving, deploy fails
    else ready
        D->>N: list the copies, old ones down; graceful reload
        N->>New: every new request
        N->>Old: only the requests already in flight
        D->>Old: stop within its own grace
        Note over Old: finishes what it holds, then exits
        D->>N: list back by the service's name; graceful reload
        Note over New: serves alone
    end
```

The API, storefront, admin and worker swap this way, one after another, at whatever number of copies runs: two new
API copies start beside the two old ones. A copy is ready when its health check passes; for the API that means
`/health/ready` answers inside the copy (its database is reachable and it is not stopping), not only that the process
is alive, and for the shop its own `/health/ready` (it has drawn its first page and is not stopping; a full page queue
never makes it unready). The shop finishes its pages within `NITRO_SHUTDOWN_TIMEOUT` (30 s), inside its 35 s grace. The worker's health check asks its own `/health/ready` on its container's loopback (port 4001), which answers
once it consumes its queues ([When a worker stands still](#when-a-worker-stands-still)).

Before the old copies stop, the edge stops sending them new requests: `bin/lib.sh` rewrites the part's list of copies
(`edge/snippets/upstreams/<service>.conf`) with each copy by its container's name, the old ones `down`, and reloads Nginx
gracefully, so requests in flight finish and new ones go to the new copies. The old copies then stop with `docker stop`
and no time of its own, so each gets its part's `stop_grace_period` from the compose file:

| Part        | Grace | What it does with it                                                                                          |
| ----------- | ----- | ------------------------------------------------------------------------------------------------------------- |
| API         | 35 s  | Says it is not ready, finishes its requests, gives back its leases                                            |
| Storefront  | 35 s  | Finishes the pages it is drawing                                                                              |
| Worker      | 90 s  | Takes no new job, gives the running ones 75 s, returns its leases; a job still running goes back to the queue |
| Admin       | 10 s  | Static files                                                                                                  |
| Edge        | 30 s  | Finishes the requests in flight                                                                               |
| MongoDB     | 60 s  | Writes its data out cleanly                                                                                   |
| Redis       | 30 s  | Writes its append-only file                                                                                   |
| Meilisearch | 30 s  | Finishes a write                                                                                              |

The list then goes back to the service's name, so copies that start or stop later join or leave by themselves. When
the live edge's settings do not include the lists, the swap leaves the edge alone, and the edge finds the old and the
new copies by Docker's DNS and retries a refused connection on the other. A restart of one part from the
Release Console takes each copy out of the edge's traffic the same way while it restarts, when another copy can take
its requests. Nginx reloads its config in place and restarts only when a hostname or port changes.

Every app container is replaced on every deploy, even with the same image, because Compose does not notice a changed secret file. A rotated secret must reach the running apps.

The proof sends requests continuously during a deploy, a failed deploy and a rollback, and requires zero failures. A swap costs about 260 MB extra memory for about 30 seconds.

**Compatibility rule.** For up to a minute and a half (the worker's grace), the old and new versions run together against the same database. Every change must work in that state. The same rule makes rollback safe.

### Scaling without a deploy

The Scale workflow (`.github/workflows/scale.yml`) changes how many copies of the shop, the API, the admin or the
worker run in an environment, without a deploy. Its form asks where, which part, how many copies (1 to 4), why (kept in the activity
log), and the Release Console's request id when the console started it. It has its own queue per environment, and
production waits for the environment's reviewer. The job reaches the server that runs the part as a deploy does and
sends `scale <part> <copies>` with who, why and the request (`scripts/deploy/scale-part.sh`); the server's
`bin/scale.sh` does the change under the server's lock.

| Step        | What happens                                                                                                                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Busy        | Refused at once while a release is deployed there, or a move, a restart or another scale runs                                                                                                            |
| Room        | A scale up needs about 1 idle core and the copy's memory ceiling plus 300 MB free per added copy (the layout's `scaling.guards`); a refusal gives the figures                                            |
| Up          | The new copies start beside the running ones; each must be ready within 3 minutes, or every new one is removed and the change fails. The edge's list names the service, so they take visitors once ready |
| Down        | The highest-numbered copies leave the edge's traffic first, then stop within their grace                                                                                                                 |
| Record      | `/opt/saha-textile/status/scale.json`: the count, the count before, the layout's own, who, why, when and the request, with the last 200 changes                                                          |
| Next deploy | Keeps the recorded count, never fewer than the layout's own `copies:`                                                                                                                                    |

`pnpm production:proof` scales the shop and the API up and down under load, deploys with three API copies running,
and requires zero failed requests throughout.

### Taking one copy out of traffic

One copy of the shop, the API, the admin or the worker can be taken out of traffic and put back without stopping it:
by the server's scaler after failed health checks, or by a person (the Release Console's Take out and Put back). The
request reaches the server as `traffic <copy> out|in` with who and why, under the server's lock, and
`bin/traffic.sh` does it.

| Part             | Out                                                                   | Back in                    |
| ---------------- | --------------------------------------------------------------------- | -------------------------- |
| Shop, API, admin | `down` in the edge's list, then a graceful reload                     | Back in the list, a reload |
| Worker           | `POST /control/hold` on its loopback: no new job, it finishes its own | `POST /control/resume`     |

The last copy of a part taking traffic or jobs is never taken out. `/opt/saha-textile/status/traffic.json` keeps who
is out, by whom and why; every list of copies honours it, so a copy a person holds out stays out through deploys,
restarts and scales until a person puts it back (a copy a deploy replaces is gone, and its entry with it). A person's
Put back checks the copy's ready address twice, 5 seconds apart; a copy that fails stays out and the scaler brings it
back once it is healthy.

A person's change goes through the Traffic workflow (`.github/workflows/traffic.yml`), started by hand or by the Release
Console: its form asks where, which server (as the layout names it), which copy (as Docker names it,
`saha-textile-api-2`), out or in, why, and the console's request id. It has its own queue per environment, production
waits for the environment's reviewer, and the job reaches the server as a deploy does (`scripts/deploy/traffic-copy.sh`).

### Server rotation

With several servers behind one public name, the name has an A record in Cloudflare per server, and the Rotation
workflow (`.github/workflows/rotation.yml`) takes one server's address out of every name it serves, or puts it back, so
it gets no new visitors while it is mended. Its form asks where, which server, out or in, why, and the console's
request id; production waits for the environment's reviewer.

- The server answers its own public address (`receive-release.sh address`, from its droplet's metadata); the job keeps
  it out of the log.
- The names are the public hosts of the parts the server's edge serves in the commit's layout (`STOREFRONT_HOST`,
  `ADMIN_HOST`, `API_HOST` in Infisical `/deployment`).
- Out removes the server's A record from each of them, and never the last address of a name: then it changes nothing at
  all and says which name. In adds the record back, proxied as the name's other records are.
- The token is `CLOUDFLARE_DNS_TOKEN` in Infisical `/infrastructure`, a Cloudflare API token with Zone › DNS › Edit on
  the shop's zone only; the zone is `CLOUDFLARE_ZONE_ID` in `/api` (`scripts/deploy/rotate-server.sh`,
  `rotate-server.mjs`).

The server's scaler can take another server out of the rotation by itself, when its watchers find that server's edge
failing (the watchers ask each edge's private health listener, `PRIVATE_IP:8091/ready/shop|api|admin`, which answers
through that edge's own list of copies). The request goes through the host helper to `receive-release.sh rotation
<server> out|in` with who, why, the server's public address and its public parts, under the server's lock and refused
while a release is deployed there. It runs the scaler image's `rotate.js` with `env/rotation.env` (the zone's DNS
token, the zone and the public hosts), which only root reads: the scaler's own user never sees the token. The release
carries the token as `secrets/cloudflare-dns-token`; only the servers of a several-server layout get the file. Every one of them runs the scaler, a data server too, for its watcher: it holds the API's operations key in `env/scaler.env` and reaches the API as `http://api:4000` through its link, and its 96 MB are counted in the server's memory.

### One change at a time across the environment

Every change a server receives takes the environment's change lock first, then the server's own `change.flock`: a
release or a wave of one, an undo, a retire, a rollback, a move step, a restart, a scale, a traffic change, a restore,
and the server bringing its parts back after it starts. So a
restart on one server never runs while another server is mid-deploy, and two servers never take their last API copies
out of traffic at once. The lock lives in the API's database behind its operations address
(`POST /ops/locks/environment/take|renew|release`, the API's `OPS_TOKEN` as the key, which every server of a shop
environment receives in `secrets/ops-lock.env` and every server reaches through its link, at `http://api:4000` on
the private network; from outside the edge answers 404 for these routes). Each run holds it under its
own name (`<server>:<kind>[:<who>]:<process>`) for 120 seconds, renewed every 40 seconds while it runs, and gives it
back when it ends; a run that dies lets it lapse within two minutes. The audit trail records every take and release.

- **Held elsewhere:** a restart, a scale and a traffic change are refused at once, with the holder's name, the kind of
  change and until when. A deploy step, an undo, a retire, a rollback and a move step ask again every 10 seconds for up
  to 10 minutes, then are refused the same way.
- **No lock to take:** with no key in the release, an API without the address, or an API that does not answer, the
  change goes ahead under the server's own lock, with one line that says so. A broken API never blocks the deploy or
  the restart that mends it.
- Between the waves of a layout deploy the lock is free for a moment; every server of the layout keeps its
  `deploying` mark from staging until it goes live, which refuses restarts, scales and traffic changes there meanwhile.
- **While a restore has not finished** the server's `restoring` mark refuses every change there
  ([When a restore stops](../operations/backups-and-restore.md#when-a-restore-stops)).

The calls go from the release's tools container (`bin/env-lock.sh`); the key and the lock's token pass on standard
input, never on a command line, and never reach a log.

### When a deploy fails

A new container that never becomes healthy is removed and the old one keeps serving. If a later step fails, the previous release is swapped back, with the server's own certificates and data-service files if the release replaced them. The workflow run shows the failure and prints step names only; the container logs stay on the droplet, because the repository is public and anyone signed in to GitHub can read Actions logs.

An API started with unsafe settings exits with code 1 and a list of the problems, naming variables and never values.

## After a server restarts

Docker starts its containers again after a restart of the server, but not one that was stopped by hand, and the server's own nightly reboot stops the app copies first. So after every start `saha-textile-boot.service` runs the live release's `bin/boot.sh`, which makes the server what its live release says, whatever had stopped it: a reboot, a power cut, or a deploy, a restart or a scale that was cut off.

1. It waits for Docker, then takes the same locks as every change.
2. What an unfinished deploy or rollback had replaced goes back: the server's certificates, and the data services' passwords.
3. MongoDB, Redis with its Sentinel, and search start first and are waited for. Then the apps start, each with the count its last scale recorded, never fewer than the layout's.
4. The copies are checked, the edge's lists name them again, and a copy held out of traffic stays out. Copies of a release that never went live leave.
5. The shop is checked through this server's own edge, as a deploy checks it.

What was stopped on purpose stays stopped: the kept old copy of a moved part, the workers a Redis move has paused, the apps while a restore has not finished, and every part of a server that left the layout.

A part that is not back within `BOOT_TIMEOUT` (600 seconds) is written to `status/last-boot-failed` with its time and name. The script tries again every two minutes a few times, and the ten-minute timer clears the report once every part is back. The server's agent sends the report to the Release Console, which pushes it and lists it among the server's events. On the server, `journalctl -u saha-textile-boot` shows the run, and this brings the parts back by hand:

```bash
sudo /opt/saha-textile/current/bin/boot.sh
```

## When a worker stands still

Docker's restart rule acts only when a container's program ends. A program that still runs and answers nothing is marked unhealthy and left so. That happened to the worker when a very long paper took nearly all of its memory: photos, emails and timed jobs stood still with it, for as long as it was watched. The renderer now ends such a paper before that ([Queues and the worker](../backend/queues-and-worker.md#pdfs-in-the-worker)). For any other cause the worker's own health check ends the worker (`worker-health` in the image, from `docker/images/worker-health.sh`):

1. Every 15 seconds the check asks the worker's `/health/live`, then `/health/ready`.
2. It counts the checks in a row in which `/health/live` gives no answer at all. Any answer sets the count back to 0. "Not ready" and "held" are answers, and a worker with much to do answers too. A worker that hasn't answered since its container started is still starting, and isn't counted.
3. At the eighth, about three minutes after the last answer, the worker gets the signal of an ordinary stop. If it still hears that, it finishes its running jobs within its 75 seconds.
4. Two checks later it is ended outright, and Docker's restart rule starts it again.

A job that was cut off is not lost and not done twice. The queue gives a photo's job out again under its own key, a timed job starts again once the dead run's lease is over, and a PDF fails, so the person can press again. The pull-the-plug drill shows this every night: it kills copies outright and then looks for doubles ([Any number of copies](../maintenance/any-number-of-copies.md)).

Each container judges only itself, so it is right with any number of copies, on servers with a scaler and without one. Only the worker has this check.

A person sees it in three places:

- the Release Console's alerts: "Container unhealthy" while it stands still, then "Container restarting" ([Alerts and push](../tooling/release-console/alerts-and-push.md#rules-for-servers));
- the restarts on the container's page under Fleet, or on the server `docker inspect --format '{{.RestartCount}}' <container>`;
- one line in the container's log: "No answer from the worker for 8 checks in a row: it is told to stop, and ended if it does not, so that it starts again".

## When the disk is full

The database, Redis, the search, the images of the last three releases and the containers' logs share the server's disk. MongoDB ends itself when it can't write its journal, and its start needs a little room as well, so Docker may start it again and again without success. The Release Console warns at 85 % and again at 95 %: act at the first warning.

1. See what takes the room: `df -h /` and `docker system df`.
2. Make room with what can be made again, in this order: `journalctl --vacuum-size=200M` (the system's logs), `docker image prune` (images without a name), then the images of the oldest release that `docker image ls` shows. A rollback to that release is not possible afterwards.
3. Look whether a large file is being brought in, and give it up when the room is needed for something else. The import waits by itself before the disk gets short, and giving up takes away what it wrote ([Files of any size](../backend/file-imports.md#the-disk)).
4. When that isn't enough, make the disk larger in DigitalOcean. A disk can't be made smaller again.

Never delete, move or shorten a file in the database's volume by hand, the journal least of all: it holds what was confirmed last. Once there is room, MongoDB starts by itself and goes on from its journal, as after a power cut. That was not tried on a full disk, neither by us nor in MongoDB's own tests, so compare the last orders and entries with the payments and papers of that time. Where something is missing, [restore](#restore) the last backup.

## Back-in-a-moment pages

A reboot or a crash can stop an app for a moment. Nginx then answers with that app's own page as a 503 with `Retry-After: 15`, in English or Bengali, and the page refreshes itself every 15 seconds.

| Host                          | Shows                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------- |
| Storefront                    | The coming-soon box with the logo; language from `/bn/` or `/en/`, else the browser's |
| Admin                         | The admin error section; language from the browser                                    |
| API                           | `{"error":"temporarily_unavailable"}`                                                 |
| API, at `PAYMENT_RETURN_PATH` | "We're confirming your payment", a link to the order list, and no refresh             |

`scripts/build-fallback-pages.mjs` builds the pages during the image build from each app's own stylesheet and translations. The deploy copies them to `edge/fallback/` and fills in the shop's name, logo and site address from `GET /storefront/brand`. The payment page never refreshes, so a browser never posts a payment return twice.

## First administrator

Creating the first administrator is the only manual step. It prints a credential, so it runs over SSH and never in a workflow:

```bash
docker exec -it "$(docker compose --project-name saha-textile ps --quiet api | head -n 1)" \
	node dist/create-first-admin.js --email <address>
```

## Rollback

`bin/rollback.sh` swaps the previous release back in, with the same side-by-side method. It restores code and settings, not data. Its images are on disk, so it needs no registry login. A rotation made since then is undone with it, so the previous apps can reach their data. The server agent follows the release it returns to: that release's agent, or none. The server's scaler and the reboot check follow it too. After a leak, deploy a fix instead, because a rollback brings back the values rotated since.

From GitHub or the Release Console, run the deploy workflow with `action: rollback`: it sends the server the single line `rollback`, and the live release's `bin/rollback.sh` does the swap. Every live release is also tagged `<environment>-<release id>`, so an older version can be deployed again.

## Secrets

| File in `secrets/`    | Holds                                                        |
| --------------------- | ------------------------------------------------------------ |
| `api.env`             | API and worker settings, loaded through `DOTENV_CONFIG_PATH` |
| `backup.env`          | Backup bucket, endpoint, key pair and the `age` public key   |
| `mongo-keyfile`       | Replica set key                                              |
| `mongo-root-username` | Database administrator name                                  |
| `mongo-root-password` | Database administrator password                              |
| `mongo-app-password`  | The API's database password                                  |
| `redis-password`      | Redis password                                               |
| `meilisearch.toml`    | Master key and production mode                               |

Files mount read-only into the containers that need them, so values never appear in `docker inspect`. The storefront and admin receive no secrets.

The values come from the environment's Infisical project (`/api`, `/backup`, `/infrastructure` and `/deployment` folders). The deploy job writes them into the release folder, so a release carries its own copy.

**Rotation:** put the new value in Infisical, deploy, check, revoke the old value. For the six data-service files (the database's app and administrator passwords, its keyfile, the Redis password and the search master key), start the deploy with `rotate` (and `restart_database` to use a new keyfile at once). The deploy changes each running service before the switch, keeps the old copies in `<release>/data-secrets-before/` until the release is live, and puts everything back on a failure. Without `rotate`, a release whose values differ is refused. The database administrator's name cannot change on a running database. A database of several members changes its keyfile in two rolling restarts with no downtime, whatever `restart_database` says (`docker/production/layouts/README.md`, "The database's members"). After a planned change of a sign-in, CSRF or mailbox key, the previous value stays set as `<NAME>_PREVIOUS` for 30 days (`pnpm secrets:rotate`), so nobody is signed out. `CSRF_SECRET` also protects refresh tokens, guest carts and one-time codes, so rotating it after a leak signs everyone out.

**Master copy:** Infisical is the source, and a copy of each environment's secrets lives in the operator's password manager. The backup private key also has a second copy, because backups are unreadable without it.

## Backups

[Backups and restore](../operations/backups-and-restore.md) is the operator's runbook: what each store holds, the procedures and the restore drill.

```mermaid
flowchart LR
    M[("MongoDB:<br/>shop database")] -->|mongodump| E["age<br/>public key"]
    R[("Redis file")] --> E
    E --> S[("Spaces backup bucket<br/>daily/ and monthly/")]
    S -.->|"restore: private key<br/>brought by the operator"| X["mongorestore"]
```

- **Nightly**, plus before every production deploy and just before a restore replaces the data. The server's own timer (`saha-textile-backup.timer`, set up by the first boot) starts at 02:30 IST, up to 10 minutes later at random, before the first reboot slot at 04:00 IST; a night the server was off runs after it boots. It runs the live release's `bin/backup.sh` on that release, as the deploy does: in production only, and not before the first deploy.
- **Where the result is written:** `/opt/saha-textile/status/last-backup` holds the time of the last backup. A failed nightly backup writes `status/last-backup-failed`, with its time and one line of why (the script's `FAILED:` line, or the step it stopped in); the next backup that works removes it. The run's own lines go to the server's journal (`journalctl -u saha-textile-backup`), step names only.
- **Encrypted with `age` using a public key.** The server can write backups and never read one back.
- **A `whole` mark last.** A copy is whole once every step that made it ended well and its mark is written. A copy without the mark is not counted as a backup.
- **Each server backs up what it runs**: Redis where Redis runs, and the database once per database, however many of its members run. With a layout, the nightly timer is on every server that runs MongoDB or Redis.
    - **Nightly:** the database is saved under the environment's `backup` lock (`POST /ops/locks/backup/take`, the same address as the change lock), so of the members' servers whose timers start at the same hour one saves it and the others print who does. In a database of several members, a server that finds tonight's whole copy in the bucket (a `database-nightly` mark in a `daily/` folder of the last 20 hours) does not save it again. With one member, or no lock to take, the server saves the database every night.
    - **Before a production deploy or a move:** the safety copy of the database is taken by the layout's first member's server only (by the one member's, with one), in the data wave, before the release steps change anything; Redis is saved where it runs.
    - **A database of several members is read from a secondary** when there is one (`--readPreference=secondaryPreferred` on the set's members), so the primary keeps serving; the dump of one member reads it on its own port.
    - **Redis from its main only:** with standbys, a server whose Redis is a standby saves no Redis (`INFO replication`).
    - A server that saved nothing this time (another server saved the database, and it runs no Redis) prints so and leaves `status/last-backup` as it was.
- **The shop database only**, not the database users, so a restore on another server keeps that server's passwords. A point-in-time dump is possible only for the whole server, so a write landing during the few seconds of the dump may be caught half-way; the next backup is whole again.
- **Retention:** the bucket's lifecycle rules expire `daily/` after 30 days and `monthly/` after a year; the scripts never delete a backup. `monthly/` gets the month's first whole nightly copy, on whatever day it is made ([The monthly copy](../operations/backups-and-restore.md#the-monthly-copy)). A Spaces key is either read-only or read, write and delete, so the server's key could delete backups, and versioning on the bucket is what undoes an accidental delete. Lifecycle rules and versioning are settings of the bucket itself: nothing in the repository sets or checks them.
- **Search** is not backed up, because it rebuilds from MongoDB. **Media** lives in Spaces.
- A total disk loss can lose up to a day of orders.

## Redis Sentinels and their passwords

With Redis standbys (`docker/production/layouts/README.md`, "Redis standbys and Sentinels") a deploy started with `rotate` changes both passwords everywhere:

- **The Redis password.** Each server's data wave changes its own Redis and the password its standby follows the main with. Once the release is live on every server, each Sentinel signs in to every copy with the new one.
- **The Sentinels' own password** (`REDIS_SENTINEL_PASSWORD`). Each Sentinel starts again in its server's data wave: it takes its passwords from the server's files at every start.

Every ten minutes a Sentinel that holds a copy for down signs in again. Change the two passwords in two deploys: with three copies of Redis and the third one leading, one deploy for both can make the Sentinels move the main meanwhile.

To see that the three Sentinels agree, on any of their servers:

```bash
cd /opt/saha-textile/current
sudo docker compose --project-name saha-textile --env-file release.env -f compose.yaml exec -T redis-sentinel sh -c \
	'REDISCLI_AUTH="$(cat /run/secrets/redis-sentinel-password)" \
	redis-cli -p "$SENTINEL_PORT" --no-auth-warning SENTINEL ckquorum saha-textile'
```

It answers `OK 3 usable Sentinels`. A standby that took over stays the main: nothing moves it back, and deploys go on as before.

## Restore

```bash
sudo CONFIRM_REPLACE_DATA=yes /opt/saha-textile/current/bin/restore.sh <backup-stamp> <age-identity-file>
```

It refuses without the confirmation. It reads the whole copy before it touches anything, stops the apps, saves the database as it stands, replaces the data, runs the release steps and starts the shop again. The procedure, and what to do when it stops, are in [Backups and restore](../operations/backups-and-restore.md#restore-the-shop-database). The private key belongs in the password manager: bring it for the restore and delete it afterwards. Run a restore drill on a throwaway droplet before a production environment first takes orders, and every quarter after that.

## Monitoring

| What                    | How                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CPU, memory, disk, load | DigitalOcean metrics agent and alert policies, emailed. No script makes them: they are set by hand in the account before launch                                                                                                                                                                                                                                                                                                          |
| The shop from outside   | One DigitalOcean Uptime check on the storefront, set by hand as well                                                                                                                                                                                                                                                                                                                                                                     |
| Backups                 | The two status files of the nightly backup, sent by the server agent to the Release Console, which raises a "backup failed" alert for a failure under a day old ([Knowing a backup worked](../operations/backups-and-restore.md#knowing-a-backup-worked)). A backup that is too old, or was never made, is a failure too: the server's ten-minute timer writes it to the same file (`bin/backup-check.sh`, limit `BACKUP_MAX_AGE_HOURS`) |
| Logs                    | Docker's own logs on the droplet, read over SSH; `bin/observe.sh` masks each line it gives out                                                                                                                                                                                                                                                                                                                                           |

The Release Console shows the servers (**Run › Servers**) and the logs and database figures. On a server it has linked, each deploy runs the console's server agent, which sends the server's and its containers' figures to the console, signed, and opens no port (see [Release Console](/tooling/release-console)). The console also reads each server through the read-only `observer` login, whose key can run only `bin/observe.sh` (`containers`, `logs`, `releases`, `disk`), and through the API's read-only `/ops` address. The admin application has no server screens.

## Copying data between environments

- `pnpm db:copy -- --from <local|stack|development|staging> --to <stack|development|staging|production>` reports each side's collections and documents. `--apply --confirm <destination database>` copies the shop database. Production is never a source and the local database is never a destination. Users are not copied, so the destination keeps its own logins.
- `pnpm spaces:copy -- --from <bucket> --to <bucket>` reports what a copy would do; `--apply` does it, and a production bucket also needs `--confirm <its name>`. Nothing in the destination is deleted.

## Related pages

- [Release pipeline](/deployment/release-pipeline)
- [Hosting topology](/deployment/production-topology)
