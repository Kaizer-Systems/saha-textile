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

A second copy of MongoDB, Redis or search on the same server as the first adds nothing, and a layout places a part on
one server today (`part-twice`), so for those three only 1 is taken until servers share parts. The compose file gets
each count as its service's `scale`; a running server keeps the count it runs until the next deploy.

```yaml
copies:
    api: 2
    shop: 3
    worker: 1
```

## Memory

Each server's containers get memory ceilings fitted to its size (`scripts/deploy/layout/memory.mjs`): the system keeps
a share (256 MB on 2 and 4 GB, 448 MB on 8 GB), the fixed parts take theirs (admin 64 MB a copy, edge 128 MB, link
64 MB, portal and console with their tunnels), MongoDB, Redis and search take their figure for the size (or share all
that is left on a server of their own), and the API, worker and shop share the rest in proportion to their figure times
their copies, each copy between its figure and twice it. The ceilings on a server never add up to more than its memory.

| Size  | MongoDB (cache) | Redis  | Search | API    | Worker | Shop (heap) | Room for, whole stack |
| ----- | --------------- | ------ | ------ | ------ | ------ | ----------- | --------------------- |
| 4 GB  | 1 GB (0.5 GB)   | 192 MB | 320 MB | 384 MB | 576 MB | 384 MB      | 2 shop, 2 API         |
| 8 GB  | 2.5 GB (1.5 GB) | 256 MB | 512 MB | 640 MB | 1 GB   | 640 MB      | 3 shop, 2 API         |
| 16 GB | 5.5 GB (3.5 GB) | 512 MB | 1 GB   | 768 MB | 1.5 GB | 896 MB      | 4 shop, 4 API         |

The figures are per copy before the rest is shared (production today, 2 shop and 2 API copies on 8 GB: API and shop
736 MB each, shop heap 576 MB, worker 1,184 MB). MongoDB's cache is two thirds of its ceiling in quarter-GB steps,
Redis's own limit three quarters, Meilisearch's indexing memory half, the shop's heap (`--max-old-space-size`) four
fifths. The deploy writes the values into each server's `release.env` (`MONGO_MEMORY`, `MONGO_CACHE_GB`,
`REDIS_MEMORY`, `REDIS_MAXMEMORY`, `SEARCH_MEMORY`, `SEARCH_INDEXING_BYTES`, `API_MEMORY`, `WORKER_MEMORY`,
`WORKER_CPUS`, `SHOP_MEMORY`, `SHOP_HEAP_MB`); the part files read them, with production's figures as the default.

**A count that does not fit is refused** when the file is read: the plan says which parts need how much against what
the server has, for example the whole stack on 4 GB with 3 shop copies. A change of copies changes only the API's,
worker's and shop's ceilings, which are swapped anyway; a change of the server's size changes the database's too, which
restarts MongoDB once, on the next deploy. The live release's layout is read as it ran, so a later change to the table
never makes it unreadable.

## The plan

`node scripts/deploy/plan-layout.mjs plan <environment>` checks the file and prints the plan: where each part runs,
the deploy order, what changes since the last release, and the guideline checks. The pull request's check, the
deploy and the Release Console's Layout screen run the same code.

| Check                  | Result | Why                                                                    |
| ---------------------- | ------ | ---------------------------------------------------------------------- |
| `part-twice`           | Stops  | A part runs on one server                                              |
| `part-missing`         | Stops  | The shop needs every one of its parts                                  |
| `server-folder`        | Stops  | No `/servers/<name>` folder in Infisical                               |
| `server-address`       | Stops  | No `PRIVATE_IP`: the other servers cannot reach it                     |
| `server-unreachable`   | Stops  | The deploy cannot reach the server                                     |
| `data-move`            | Stops  | A data part runs elsewhere than the layout says: move it first (below) |
| `move-disk`            | Stops  | The new server has less than 1.5 × the data's size free                |
| `volume-change`        | Stops  | A server running a data part would gain or lose its volume             |
| `acceptance-ended`     | Stops  | An accepted warning no longer applies: remove it                       |
| `api-db-same-region`   | Warns  | Every request pays the round trip between regions                      |
| `shop-api-same-region` | Warns  | Server-side rendering waits for the API on every page                  |
| `console-with-shop`    | Warns  | The console beside production's shop parts                             |
| `server-memory`        | Warns  | Smaller than its parts' memory at last week's peak                     |
| `copies-one`           | Warns  | One copy of the API or the shop                                        |
| `data-volume`          | Warns  | A data part on a server with no attached volume                        |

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
is worked out from its fixed id and the master key, so the API's servers never receive the master key.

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
