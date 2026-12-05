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
  gets a link (below). `copies` sets how many copies of the API and the shop run (1 to 4, 2 by default). `volume` is
  the size in GB of the server's attached DigitalOcean volume; data parts on it keep their data there.
- The tools environment (`tools.yaml`) holds only the portal and the console.
- `examples/` holds the brief's three scenarios, today's arrangement written out, and a tools server. Nothing reads
  them but the tests.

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
