# Layouts: which server runs which parts

A layout file says, for one environment, which server runs which parts of the stack (Servers Anywhere brief, part
A). Every arrangement runs from the same code: everything on one server, one server per part, or any grouping in
between. Which one runs is a choice made in this folder, through a pull request, so every move is reviewed,
recorded and can be rolled back.

```yaml
# docker/production/layouts/production.yaml
version: 1
environment: production
servers:
    web-1: { region: blr1, size: s-2vcpu-4gb, parts: [shop, admin] }
    app-1: { region: blr1, size: s-2vcpu-4gb, parts: [api, worker] }
    db-1: { region: blr1, size: s-4vcpu-8gb, parts: [mongo, redis, search], volume: 100 }
copies: # the same two-copy rule as today
    api: 2
    shop: 2
accepted: [] # warnings accepted in writing
```

- **Without a file** an environment runs as it always has: every part on its one server,
  `saha-textile-<environment>`. That server's compose file is today's `docker/production/compose.yaml`, word for word
  (a test proves it).
- **Names only.** The repository is public, so addresses, host keys, private IPs and deploy keys live in Infisical
  under `/servers/<name>` (`SSH_HOST`, `SSH_KNOWN_HOSTS`, `PRIVATE_IP`, `DEPLOY_SSH_KEY`, and the agent's
  `AGENT_KEY`). The environment's internal certificate authority lives in `/internal-tls` (`CA_CERT`, `CA_KEY`).
- **Parts:** `shop`, `admin`, `api`, `worker`, `mongo`, `redis`, `search`, `portal`, `console`. Every server that
  serves a public host (shop, admin or API) gets an edge by itself; every server of a layout with more than one server
  gets a link (below). `copies` sets how many copies of each part run (below). `volume` is the size in GB of the
  server's attached DigitalOcean volume; data parts on it keep their data there.
- The tools environment (`tools.yaml`) holds only the portal and the console.
- `examples/` holds the brief's three scenarios, today's arrangement written out, and a tools server. Nothing reads
  them but the tests.

## Copies

Every part has a copies setting (droplet brief R2-C), at today's count unless the file writes another. Changing a
number is a change to this file, checked by the plan before it runs.

| Part                | Today        | Counts allowed | Notes                                                                                                           |
| ------------------- | ------------ | -------------- | --------------------------------------------------------------------------------------------------------------- |
| `shop`              | 2            | 1 to 4         |                                                                                                                 |
| `api`               | 2            | 1 to 4         |                                                                                                                 |
| `admin`             | 1            | 1 to 4         |                                                                                                                 |
| `worker`            | 1            | 1 to 4         | Its CPUs (half the server's beside the shop or the API, all of them on its own server) are shared by its copies |
| `mongo`             | 1            | 1, 3 or 5      | Members each on a server of their own                                                                           |
| `redis`             | 1            | 1 to 4         | The main copy and up to three standbys, on other servers, with three Sentinels on three servers                 |
| `search`            | 1            | 1 to 3         | Each copy on a server of its own                                                                                |
| `portal`, `console` | 1            | 1              | Tools; the console keeps its own database                                                                       |
| edge                | 1 per server | -              | Every server that serves a public host runs one; leave it out of `copies`                                       |

A second Redis on the same server as the first adds nothing, and a layout places a part on one server today
(`part-twice`), so for Redis only 1 is taken until servers share parts. MongoDB's copies are the members of one
database, and search's copies are whole copies of the index: list `mongo` or `search` on as many servers as its copies
say (below). The compose file gets each
count as its service's `scale`; a running server keeps the count it runs until the next deploy.

## A part on several servers

The shop, the admin, the API and the worker may each be listed on several servers (round 3, R3-E d), each server
running the part's `copies`. Then:

- Each server's edge sends visitors to its own copies first and lists the other servers' copies as `backup`
  (`<service>-backup.conf`, from `EDGE_BACKUPS` in the server's release), reached through its link by the part's
  internal name, so a server whose own copies are all down still serves every page.
- A server that runs none of the part reaches every server that does through one listener of its link with several
  addresses: a server that does not answer is skipped for 10 seconds and the connection tries the next.
- The other servers reach a server's copies through the same list of copies as its edge (the link reads
  `link/upstreams/<service>.conf`, which `bin/lib.sh` writes beside the edge's), so a copy taken out of traffic, or
  stopping within its grace, gets no new connection from them either.
- The release steps run once, from the first server in the file that runs the API.
- Data parts stay on one server each (`part-twice`), except the database's members and the search copies (below).

## Redis standbys and Sentinels

With `copies.redis: 2` to `4` (owner pick R3-D a) the main Redis and each standby run on a server of their own that
lists `redis`, each on its own port, 6379 plus its place among them. The layout needs at least three servers: the plan
places three Sentinels on three servers, the servers that run Redis first, then the other data servers, then the rest,
each on port 26379 plus its place. When two Sentinels agree the main has been down for 5 seconds, they promote a
standby within 30 seconds, and the apps follow it.

- **The apps** get `REDIS_SENTINELS` (every Sentinel's name and port), `REDIS_MASTER_NAME` (`saha-textile`) and the
  Sentinels' password `REDIS_SENTINEL_PASSWORD` (Infisical `/api`), instead of one `REDIS_HOST`. With one Redis nothing
  changes.
- **Names, not addresses.** Every copy and every Sentinel answers to its server's own name
  (`<server>.redis.<environment>.internal`, `<server>.sentinel.<environment>.internal`) through the link, which carries
  it over TLS: the Sentinels announce names (`resolve-hostnames`, `announce-hostnames`), and a standby follows the
  main's name. Their ports are open only to the layout's servers that use them (Cloud Firewall by droplet tag).
- **Starting.** The data wave starts each server's Redis first; a standby copies the main before that server's Sentinel
  starts. A Sentinel writes its settings once, at its first start, and keeps what it learns (the current main) across
  restarts. A deploy restarts no running data service, and the waves go one server at a time under the change lock.
- **Secrets.** The Sentinel's password comes from `/api REDIS_SENTINEL_PASSWORD` into `secrets/redis-sentinel-password` on
  the Sentinels' servers; a layout with standbys and no such password is refused. Changing the Redis password also
  changes the standbys' `masterauth`, and once the release is live each Sentinel signs in to every copy with the new one.
  The Sentinel password changes with a restart of each Sentinel in its server's data wave: a Sentinel takes its passwords
  from the server's files at every start. Every ten minutes a Sentinel that holds a copy for down signs in again
  (`bin/reboot-check.sh`). Change the two passwords in two deploys: with three copies of Redis and the third one leading,
  one deploy for both can make the Sentinels move the main while the passwords change.
- **After a failure** the promoted standby stays the main; nothing moves it back, and deploys go on as before.
- **Memory.** A standby is counted like the main; a Sentinel 16 MB.
- **Backups.** The nightly Redis backup reads the main only: a server whose Redis is a standby saves no Redis.
- Several Redis copies never move with the move action: add a standby on the new server, then remove the old one.

## Search copies

With `copies.search: 2` (or 3) a search copy runs on each of the servers that list `search`, each on its own port,
7700 plus its place among them, as the database's members do. The API and the worker get every copy in
`MEILISEARCH_HOSTS`, their own server's first, then the layout's order (`MEILISEARCH_HOST` stays as it was). The API's
search key has a fixed id on one server as on several: each search server makes it from that id, and the API servers
get the value the id and the master key give, so every copy accepts it and the API servers never see the master key.
The plan check `search-copies` stops a layout whose search servers and `copies.search` differ. Several copies never
move with the move action: add a copy on the new server, then remove the old one.

## The database's members

With `copies.mongo: 3` (or 5) the database runs one member on each of three (or five) servers that list `mongo`, and a
member that stops is replaced as the primary by an election in about 10 to 12 seconds. A server marked
`neverLeads: true` runs a member that votes but never becomes the primary (priority 0), for a small third server; at
least two members must be able to lead.

```yaml
servers:
    db-1: { region: blr1, size: s-4vcpu-8gb, parts: [mongo, redis, search, api], volume: 100 }
    db-2: { region: blr1, size: s-4vcpu-8gb, parts: [mongo, worker, shop, admin], volume: 100 }
    db-3: { region: blr1, size: s-1vcpu-2gb, parts: [mongo], volume: 100, neverLeads: true }
copies:
    mongo: 3
```

- **Ports.** Each member listens on 27017 plus its place among the servers that list `mongo`, in the file's order:
  27017, 27018, 27019. That way a server that reaches several members through its link listens for each on its own
  port. Keep today's members in their order: add new members at the end, and remove them only from the end. The plan
  check `mongo-ports` refuses a change that would move a kept member to another port; a member's server can be rebuilt
  under its own name to replace it.
- **Names.** Each member is `<server>.mongo.<environment>.internal:<port>`. The API and the worker get all of them in
  `MONGODB_HOSTS` and find the primary themselves.
- **Adding and removing.** The deploy's data wave runs on each member's server in the file's order. The first member
  starts the set when no member holds one; each other member is added by the primary in its own server's wave and
  waits until it has copied the data (at most an hour; `JOIN_SECONDS`). Members the file no longer lists are removed one
  at a time by the last member's wave, after every new member was added; a primary that must stop leading steps down
  first. At least one of today's members must stay (`mongo-members`), so the new members copy its data. A database of
  several members never moves with the move action: add a member on the new server, then remove the old one.
- **The keyfile.** A new keyfile reaches every member in two rolling restarts, MongoDB's own procedure: in the data
  wave each member's server keeps both keys, and the last member's wave restarts the members one at a time, the
  secondaries first, then the primary after it steps down; at the live step each server keeps the new key alone and the
  last member's live step restarts them once more. The members are restarted from a one-off container of the
  database's image, and each comes back by itself (`restart: unless-stopped`). The work is `docker/production/bin/mongo-members.js`,
  run by mongosh from `bin/lib.sh` (`ensure_database`, `roll_database`).

```yaml
copies:
    api: 2
    shop: 3
    worker: 1
```

## Memory

Each server's containers get memory ceilings fitted to its size (`scripts/deploy/layout/memory.mjs`): the system keeps
a share (256 MB on 2 and 4 GB, 448 MB on 8 GB), the fixed parts take theirs (admin 64 MB a copy, edge 128 MB, link
64 MB, the scaler 96 MB wherever it runs, a Redis Sentinel 16 MB, portal and console with their tunnels), MongoDB, Redis
and search take their figure for the size (or share all that is left on a server of their own), the scaler's 96 MB coming out of search's figure beside the apps (out of the apps' share where no search runs), out of the first data part's on a server of data parts only, never out of the system's share, and the API, worker and shop share the rest in proportion to their figure times
their copies, each copy between its figure and twice it. The ceilings on a server never add up to more than its memory.

| Size  | MongoDB (cache)  | Redis  | Search | API    | Worker | Shop (heap)     | Room for, whole stack                       |
| ----- | ---------------- | ------ | ------ | ------ | ------ | --------------- | ------------------------------------------- |
| 1 GB  | 384 MB (0.25 GB) | 128 MB | 192 MB | 512 MB | 1 GB   | 256 MB          | none; two shop or one API with nothing else |
| 2 GB  | 640 MB (0.25 GB) | 160 MB | 256 MB | 512 MB | 1 GB   | 320 MB          | none; three shop and one API, or one worker |
| 4 GB  | 1 GB (0.5 GB)    | 192 MB | 320 MB | 512 MB | 1 GB   | 384 MB          | one of each; two of each need 8 GB          |
| 8 GB  | 2.25 GB (1.5 GB) | 256 MB | 512 MB | 512 MB | 1 GB   | 640 MB (384 MB) | 3 shop, 3 API, 1 worker                     |
| 16 GB | 5.5 GB (3.5 GB)  | 512 MB | 1 GB   | 768 MB | 1.5 GB | 896 MB          | 4 shop, 4 API, 1 worker                     |

An API copy never gets less than 512 MB and a worker never less than 1 GB. Both were measured on 30 and 31 Dec 2026. A gift card
design saved while an Excel file of 20,000 rows was written ended an API of 384 MB; at 512 MB, 108 MB stayed free. In a worker
of less than 1 GB the largest photos and the longest papers don't fit. Don't lower either without measuring the same again.

A default holds what fits. Without a layout file, production (8 GB) runs two shop and two API copies, and staging and development
(4 GB) one of each. The size is chosen when the server is bought. To run two of each on staging, buy 8 GB and give it a layout
file, `staging.yaml`, with this server (its warnings are accepted as in `examples/one-server.yaml`); the counts are two each then:

```yaml
servers:
    saha-textile-staging: { region: blr1, size: s-4vcpu-8gb, parts: [mongo, redis, search, api, worker, shop, admin] }
```

The figures are per copy before the rest is shared. With the scaler beside the apps, search's figure is 96 MB less, so MongoDB keeps its load-tested figure and cache and no app copy changes: on production's 8 GB server search 416 MB (indexing 208 MB), on 4 GB 224 MB. A part the scaler changes by itself (`scaling`, below, mode `on`)
is counted at its maximum, so the server keeps room for what the scaler may start: production today, the shop and the
API on 8 GB at up to 3 copies each, gives each API copy 512 MB, each shop copy 640 MB (heap 384 MB) and the worker
1 GB, with room for one more shop copy and one more API copy beside the two of each that run. MongoDB's cache is two thirds of its ceiling in quarter-GB steps,
Redis's own limit three quarters, Meilisearch's indexing memory half, the shop's heap (`--max-old-space-size`) three
fifths (about 230 MB of a shop copy lives outside the main heap: its CSS worker, code and buffers, so a full heap
ends with Node's own logged error instead of a silent kill by the container's limit). Never give the shop a `cpus:`
limit without a second look: under a CPU quota its CSS worker's low priority stops protecting page times. The deploy writes the values into each server's `release.env` (`MONGO_MEMORY`, `MONGO_CACHE_GB`,
`REDIS_MEMORY`, `REDIS_MAXMEMORY`, `SEARCH_MEMORY`, `SEARCH_INDEXING_BYTES`, `API_MEMORY`, `WORKER_MEMORY`,
`WORKER_CPUS`, `SHOP_MEMORY`, `SHOP_HEAP_MB`); the part files read them, with production's figures as the default.

**A count that does not fit is refused** when the file is read. The plan says which parts need how much against what the server
has, what the server does have room for, and which size holds what is asked for: "On 4 GB there is room for one shop, one API and
one worker; what is asked for needs a server of 8 GB." A scaling maximum the server has no room for is refused in the same words,
and the Release Console shows them where it shows the plan. The size is the layout's: after a resize, write the new size in the file so the memory is fitted again. The
deploy holds the machine to it: each server's `release.env` carries the size its memory was fitted to (`SERVER_SIZE`,
`SERVER_MEMORY_MB`), and a deploy stops, before it pulls or starts anything, on a machine with less memory than nine
tenths of that (`check_server_size` in `bin/lib.sh`), naming the resize and the layout change that would let it go on. A change of copies changes only the API's,
worker's and shop's ceilings, which are swapped anyway; a change of the server's size changes the database's too, which
restarts MongoDB once, on the next deploy. The live release's layout is read as it ran, so a later change to the table
never makes it unreadable: a rollback, a restart, a scaling step and a change of keys work also with counts that would be refused
today.

## Scaling

The `scaling:` block says, for each part that runs in copies (`shop`, `api`, `admin`, `worker`), whether the server's
scaler changes its copies by itself (`on`), only writes what it would do (`watch`), or leaves it alone (`off`),
between which counts, and on which lines (`scripts/deploy/layout/scaling.mjs`). Every figure is data: the block's
defaults, or what the file writes over them, key by key.

| Setting    | Default                                                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modes      | production: shop and API `on`, 2 to 3 (owner, SC6: "turn it on since day 1"); staging and development: `watch`; the admin and the worker `off`                                            |
| `min`      | the layout's own count; never below it                                                                                                                                                    |
| `max`      | the environment's (3 for the shop and the API), never above the part's counts or the server's room                                                                                        |
| shop lines | up when p95 is over 1,000 ms for 2 min, or server errors pass 1 % for 1 min; down when p95 is under 400 ms and the server's CPU under 35 % for 15 min                                     |
| api lines  | up when p95 is over 700 ms or its copies use over 85 % of a core for 2 min; down when p95 is under 250 ms and its copies under 30 % of a core for 15 min                                  |
| `guards`   | no scale up over 85 % server CPU or 40 % CPU pressure; a new copy needs 1 idle core and its ceiling plus 300 MB free; no scale down while over 100 jobs wait; an alert over 500 for 5 min |
| `timing`   | 5 min after a scale up, 15 min after a scale down, before the next change                                                                                                                 |
| `quiet`    | 01:30 to 06:30 Asia/Kolkata: back to the minimum, up only past p95 2,000 ms                                                                                                               |
| `noChange` | 02:00 to 03:30 (the backup, the Insights night run, the search check)                                                                                                                     |
| `sale`     | the shop's minimum is 3 from 30 min before a sale event starts                                                                                                                            |
| `alerts`   | a warning when a part sits at its maximum for 10 min with p95 over its line                                                                                                               |
| `every`    | 30 s between two decisions                                                                                                                                                                |

```yaml
scaling:
    parts:
        shop: { mode: on, min: 2, max: 3, up: { p95Ms: 900 } }
        api: { mode: watch }
    guards: { spareMb: 400 }
    quiet: { from: '01:00', until: '06:00', zone: Asia/Kolkata }
```

A refused setting names itself (`scaling.parts.shop.min (1) is below the layout's own count`). The deploy writes each
server's part of the block beside its release: `layout/scaling.json` for the scaler, and `layout/scaling.env` (the
room a new copy needs and each scaled service's own count) for `bin/scale.sh` and the deploy's swap. A change of
copies by hand or by the scaler is recorded on the server (`status/scale.json`); the next deploy keeps that count,
never fewer than the layout's own.

## The plan

`node scripts/deploy/plan-layout.mjs plan <environment>` checks the file and prints the plan: where each part runs,
the deploy order, what changes since the last release, and the guideline checks. The pull request's check, the
deploy and the Release Console's Layout screen run the same code.

| Check                  | Result | Why                                                                             |
| ---------------------- | ------ | ------------------------------------------------------------------------------- |
| `part-twice`           | Stops  | Redis runs on one server; app and web parts may run on several                  |
| `part-missing`         | Stops  | The shop needs every one of its parts                                           |
| `server-folder`        | Stops  | No `/servers/<name>` folder in Infisical                                        |
| `server-address`       | Stops  | No `PRIVATE_IP`: the other servers cannot reach it                              |
| `server-unreachable`   | Stops  | The deploy cannot reach the server                                              |
| `data-move`            | Stops  | A data part runs elsewhere than the layout says: move it first (below)          |
| `move-disk`            | Stops  | The new server has less than 1.5 × the data's size free                         |
| `volume-change`        | Stops  | A server running a data part would gain or lose its volume                      |
| `mongo-members`        | Stops  | Members on as many servers as `copies.mongo`, two able to lead, one kept        |
| `mongo-ports`          | Stops  | A kept member would move to another port (its place in the order)               |
| `search-copies`        | Stops  | Search on as many servers as `copies.search`                                    |
| `redis-copies`         | Stops  | Redis on as many servers as `copies.redis`, and three servers for its Sentinels |
| `acceptance-ended`     | Stops  | An accepted warning no longer applies: remove it                                |
| `api-db-same-region`   | Warns  | Every request pays the round trip between regions                               |
| `shop-api-same-region` | Warns  | Server-side rendering waits for the API on every page                           |
| `console-with-shop`    | Warns  | The console beside production's shop parts                                      |
| `server-memory`        | Warns  | Smaller than its parts' memory at last week's peak                              |
| `copies-one`           | Warns  | One copy of the API or the shop                                                 |
| `data-volume`          | Warns  | A data part on a server with no attached volume                                 |

A warning stops the deploy until it is changed or accepted. To accept one, add the lines the plan prints under
`accepted:`, with your name and your reason; the warning's exact words are part of it, so a different warning needs
its own acceptance. Today's arrangement (no file) predates the guidelines: its warnings are shown and never stop it.

## How the parts find each other

Every part has one name, wherever it runs: `mongo.<environment>.internal`, `redis.…`, `search.…`, and so on. With
more than one server the API's settings use those names (`MONGODB_HOST`, `REDIS_HOST`, `MEILISEARCH_HOST`; a value
set by hand in Infisical stays, and the plan says so), the data containers answer to them, and each server's link
(Nginx, `docker/production/parts/link.yaml`) answers for the parts that run elsewhere and carries the connection
over TLS, both ends showing a certificate of the environment's own authority (issued for 90 days on every release by
`scripts/deploy/internal-tls.sh`). Other servers reach a server's parts on its private address only, and its
DigitalOcean Cloud Firewall (`plan-layout.mjs firewall`) lets in only the servers that need them. The API's search key
is worked out from its fixed id and the master key, so the API's servers never receive the master key. Every server of
a shop environment also reaches the API through its link, for the environment's change lock that each change on it
takes first (`docs/deployment/deploy-and-recovery.md`, "One change at a time across the environment").

## Deploying, rolling back, moving data

- **Deploy:** one approval, one job (`.github/workflows/deploy.yml`, `scripts/deploy/deploy-layout.sh`). Each server
  gets only its own parts' secrets, then the waves run: data, release steps, apps (the API's and worker's servers
  first), edges, live. A failure puts back every server that changed, in reverse order. `plan_only` prints the plan.
- **A public part that moves** starts on its new server, and its old server forwards it for one release while
  Cloudflare's DNS record is pointed at the new one. A server that leaves the layout stops its parts.
- **Rollback** takes every server that runs the newest release back to its previous one, so the layout goes back
  with the code.
- **Moving the database, Redis or search** is never a side effect of a deploy: it is the Deploy workflow's `move`
  action (`scripts/deploy/move-part.sh`), with its own approval, before the deploy of the layout that moves it. Check,
  back up, copy while the shop runs, verify, switch, watch 30 minutes (a failure puts it back), keep the old copy
  stopped for 7 days (`undo-move`, then `remove-old-copy`).
