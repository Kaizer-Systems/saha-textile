---
title: Hosting topology
description: The droplet, its services, the traffic path through Cloudflare and Nginx, and the security controls at each layer.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-31'
source_of_truth:
    - docker/production/compose.yaml
    - scripts/deploy/layout/scaling.mjs
    - docker/production/nginx/edge.conf.template
    - docker/production/nginx/proxy.conf
    - docker/production/bin/lib.sh
    - scripts/deploy/layout/memory.mjs
    - docker/production/nginx/tls-cloudflare.conf
    - docker/production/nginx/tls-public.conf
    - docker/production/nginx/edge-cloudflare.conf
    - docker/production/nginx/edge-public.conf
    - docker/production/bin/renew-certs.sh
    - docker/production/first-boot.yaml
    - docs/engineering-live-context/production-deployment-plan.mdx
---

# Hosting topology

Each hosted environment is one DigitalOcean droplet running Docker Compose, behind Cloudflare, unless its layout file places its parts on several servers (see [Layouts](./compose-and-kubernetes.md#layouts-one-server-or-several)). This page describes the one-server arrangement. Media and backups live in DigitalOcean Spaces. Staging, production and a development server all use the same stack; the Release Console creates the droplet, its firewall, its tunnel and its DNS records (see [Release Console](/tooling/release-console)).

## Traffic path

```mermaid
flowchart TB
    V["Visitor"] -->|HTTPS| CF["Cloudflare<br/>edge certificate, WAF,<br/>rate limit, redirects"]
    O["Operator or<br/>deploy job"] -->|SSH| ACC["Cloudflare Access"]
    CF -->|"443 only, Cloudflare ranges,<br/>origin pull certificate"| FW{{"DigitalOcean<br/>Cloud Firewall"}}
    subgraph Droplet["Droplet"]
        FW --> NG["Nginx edge<br/>Origin Certificate"]
        T["cloudflared<br/>dials out only"]
        subgraph Net["Private Docker network"]
            SF["Storefront SSR"]
            AD["Admin static"]
            API["API"]
            WK["Worker"]
            DB[("MongoDB")]
            RD[("Redis")]
            MS[("Meilisearch")]
        end
        NG --> SF
        NG --> AD
        NG --> API
        SF -->|"internal listener"| NG
        API --> DB
        API --> RD
        API --> MS
        WK --> DB
        WK --> RD
    end
    ACC -.->|"through the tunnel"| T
    API --> SP[("Spaces media,<br/>served through cdn.")]
    WK --> SP
    Droplet -->|"nightly, encrypted"| BK[("Spaces backup bucket")]
```

The diagram shows the default mode, `EDGE_TLS=cloudflare`. Only Nginx publishes a port. SSH has no open port: `cloudflared` dials out to Cloudflare, and people and deploy jobs come in through that connection after Cloudflare Access has checked them.

## Hostnames

| Environment | Storefront                | Admin                           | API                           | Media                         |
| ----------- | ------------------------- | ------------------------------- | ----------------------------- | ----------------------------- |
| Staging     | `staging.sahatextile.com` | `admin-staging.sahatextile.com` | `api-staging.sahatextile.com` | `cdn-staging.sahatextile.com` |
| Production  | `sahatextile.com`         | `admin.sahatextile.com`         | `api.sahatextile.com`         | `cdn.sahatextile.com`         |

Every name is one level below the domain, because Cloudflare's free edge certificate covers `*.sahatextile.com` and not deeper names. `www` redirects to the bare domain. Cookies are host-only on the API host.

## Services

| Service     | Image                          | Memory cap (production) | Measured at rest | Notes                                                             |
| ----------- | ------------------------------ | ----------------------- | ---------------- | ----------------------------------------------------------------- |
| MongoDB     | `mongo:9.0.4`                  | 2.25 GiB, cache 1.5 GiB | about 325 MB     | Single-node replica set, password login and keyfile               |
| Redis       | `redis:8.8.4-alpine`           | 256 MiB                 | about 15 MB      | Password from a file, saved every second, never evicts            |
| Meilisearch | `getmeili/meilisearch:v1.16.0` | 416 MiB                 | about 95 MB      | Production mode; the API uses the admin key, never the master key |
| API         | `api`                          | 512 MiB                 | about 130 MB     | Two copies, three at most. Refuses to start on unsafe settings    |
| Worker      | `api`                          | 1 GiB                   | about 115 MB     | Half the server's CPUs, shared by its copies                      |
| Storefront  | `storefront`                   | 640 MiB, heap 384 MiB   | about 120 MB     | Two copies, three at most. Calls the API through the edge         |
| Admin       | `admin`                        | 64 MiB                  | about 13 MB      | Static files and a mounted `config.json`                          |
| Nginx edge  | `nginx:1.30.7-alpine`          | 128 MiB                 | about 20 MB      | Reloads its config in place                                       |
| Scaler      | `server-scaler`                | 96 MiB, 0.25 CPU        | 43 to 45 MB      | Runs where a part scales, when the release names its image        |

Caps and measurements are per copy. The caps are fitted to the server's size by the layout code
(`scripts/deploy/layout/memory.mjs`): on each server they add up to its memory less what the system keeps, MongoDB's
cache is two thirds of its cap, Redis's own limit three quarters, Meilisearch's indexing memory half, and the shop's
heap (`--max-old-space-size`) three fifths, so a shop copy that fills its heap ends with Node's own logged
out-of-memory error and restarts, instead of being killed silently by the container's limit (about 230 MB of a copy
lives outside the main heap: its CSS worker, code and buffers). The shop has no CPU limit on purpose: under a CPU
quota its CSS worker's low priority would stop protecting page times.
The figures above are production's (8 GiB). There the [server scaler](./server-scaler.md) runs beside the apps, and its
96 MiB come out of Meilisearch's figure (416 MiB, indexing memory 208 MiB), so MongoDB keeps its cap and cache and no
app copy changes. The scaler peaks near 75 MB as it starts with its watchers and `/ops`; its heap stops at 32 MiB. The shop and the API scale by themselves from 2 to 3 copies (the
layout's `scaling:` block), and their caps are worked out for 3 copies each, so the server keeps room for the third
copy of each. Staging's 4 GiB server has room for one copy of each: MongoDB has 1 GiB with a 0.5 GiB cache, the API 544 MiB, the shop 416 MiB and
the worker 1.09 GiB. Two of each need 8 GiB, so staging's size is chosen when the server is bought. A change of copies changes only the API's, worker's and shop's caps, so it never restarts
the database; a change of the server's size does, once, on the next deploy. `docker/production/layouts/README.md`
holds the table and the rule that refuses copies that do not fit.

Nginx sends each request to the least busy copy and skips a failing one (see Nginx edge below), so one copy crashing
or hanging stops nothing. The measurements come from `pnpm production:proof` with an empty catalogue. MongoDB and
Meilisearch grow with the catalogue: 1,000 products with 1,918 variants take about 13 MB in MongoDB and 38 MB in
Meilisearch. Product photos live in Spaces, not on the droplet.

| Droplet    | Size                             | Price                                          |
| ---------- | -------------------------------- | ---------------------------------------------- |
| Production | Basic, 4 vCPU, 8 GiB, 80 GiB SSD | $48 a month                                    |
| Staging    | Basic, 2 vCPU, 4 GiB, 80 GiB SSD | Billed only while it exists, up to $24 a month |

Production is created at the 2 vCPU, 4 GiB size and then resized, CPU and RAM only, to 4 vCPU and 8 GiB. DigitalOcean can undo a resize that leaves the disk alone, but a disk never shrinks, so the 80 GiB disk keeps both plans open. A server that a layout file runs at that size starts the same way: Create droplet offers the smaller plan and says it is resized before the deploy.

A deploy holds the machine to the size its layout plans it at. The layout fits every part's memory to the size it names for the server and writes that size into the server's `release.env` (`SERVER_SIZE`, `SERVER_MEMORY_MB`). On the server, before anything is pulled or started, the deploy reads the machine's own memory and stops when it is less than nine tenths of the plan (a machine reports a little less than its plan's name). The message names both ways out: resize the server to the planned size, or give the environment a layout that names the server's real size. So a production server still at its smaller created size is refused until it is resized.

The Release Console's create screen reads the sizes and prices live from DigitalOcean.

## Cloudflare

| Control                          | Setting                                                                                                                    |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Encryption mode                  | Full (strict): Cloudflare checks the Origin Certificate on Nginx                                                           |
| Origin Certificate               | One per environment, 15 years. Cloudflare sends no expiry warning                                                          |
| Authenticated Origin Pulls       | The zone's own certificate. Nginx refuses any connection without it, so another Cloudflare account cannot reach the origin |
| Minimum TLS                      | 1.2, with Always Use HTTPS                                                                                                 |
| WAF                              | Free Managed Ruleset and up to 5 custom rules                                                                              |
| Rate limiting                    | One rule, 10-second window, counted per IP, on sign-in and one-time-code paths                                             |
| Bot Fight Mode                   | Off. No rule can skip it, and it can challenge API and webhook traffic                                                     |
| Rocket Loader, email obfuscation | Off. Both rewrite HTML and can break server-rendered pages                                                                 |
| Staging                          | Cloudflare Access login on `staging.` and `admin-staging.`; `api-staging.` stays reachable                                 |
| Search engines                   | Only the production shop is indexable; staging and development answer `Disallow: /` and `X-Robots-Tag: noindex, nofollow`  |

## Nginx edge

The edge has two modes, chosen by `EDGE_TLS` in the release's `release.env`. `nginx/edge.conf.template` includes the matching snippets, `edge-<mode>.conf` and `tls-<mode>.conf`.

| Mode         | Use                                                          | Certificate and visitor address                                                                                                                                                                                                                                                                        |
| ------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cloudflare` | The default: the domain is proxied by Cloudflare             | Cloudflare Origin Certificate (`tls-cloudflare.conf`), client certificate check for Authenticated Origin Pulls, visitor address from `CF-Connecting-IP`                                                                                                                                                |
| `public`     | A domain whose DNS is at DigitalOcean, not behind Cloudflare | A Let's Encrypt certificate that `bin/renew-certs.sh` gets by DNS-01 (when a deploy finds it missing or within 30 days of its end, and daily from the server's timer); visitor address from the connection; no Cloudflare firewall, protection or cache. The Cloud Firewall then opens 443 to everyone |

With several servers each edge also answers its parts' readiness on the server's private address, port 8091
(`/ready/shop`, `/ready/api`, `/ready/admin` through its own list of copies, its own first and the others' as backup;
404 for anything else), for the other servers' watchers; the Cloud Firewall lets in only the layout's other servers.

In `public` mode with several edges, the certificate is renewed once per environment. The API keeps
the environment's current certificate (`GET` and `PUT /ops/certificates/public`, behind the servers' operations key, on the private network only), and each
edge takes that copy while it has more than 30 days left. When it has not, one edge renews it under the environment's
`certificate` lock (the same `/ops/locks` route as the change lock) and hands the new one to the API; an edge that
finds the lock held leaves it to that one and takes the copy at its next daily check. With no such address in the API,
or no lock to take, each edge renews its own.

The list below describes the `cloudflare` mode.

- **Origin lock.** A connection from outside the Docker network must present the Authenticated Origin Pulls certificate. Without one it gets 403, and a wrong certificate fails with 400.
- **Real client address.** Taken from `CF-Connecting-IP` only on connections that passed the origin lock, and passed to the API for rate limits and audit.
- **Internal listener.** The storefront's server reaches the API through the edge from inside the Docker network, without the client certificate, and trusts Cloudflare's Origin CA root.
- **Security headers.** HSTS, `nosniff`, `Referrer-Policy`, `Permissions-Policy` and a Content Security Policy per site. The shop's policy lets in YouTube's player script and its `youtube-nocookie` frame, which load only when a shopper presses play on a video. The admin's policy lets it fetch from the API, the bucket (browser uploads) and the environment's CDN (the Insights order globe's map files). Headers are set at server level, because an `add_header` inside a location would cancel the inherited ones.
- **Readiness stays private.** `/health/ready` answers only inside the Docker network; outside it is 404.
- **Internal routes stay internal.** `/internal/` answers 404 on every public host, from inside the network too: the shop's server reaches the API's `/internal/` routes at `http://api:4000` on the private network, with its own key (`SHOP_SERVER_TOKEN`, a server-only env file the deploy writes from `api.env`).
- **The servers' operations routes stay on the private network.** On the API's host the edge lets in only what the Release Console asks for under `/ops` (`/ops/jobs`, `/ops/messages`, `/ops/switches`, `/ops/timed-jobs`, `/ops/timed-jobs/<job>` and `/ops/jobs-paused`), and answers 404 for every other address under `/ops`, however it is spelt: the locks, the watchers' reports, the shared certificate and the scaler's sale events. The server scripts and the scaler reach those at `http://api:4000` with the servers' key (`OPS_TOKEN`) and the name of their server, under which the API [counts their calls](../backend/readiness-testing-and-observability.md#who-is-counted); the console's key (`OPS_CONSOLE_TOKEN`) does not open them. A route added under `/ops` is closed at the edge until `$ops_closed` in `edge.conf.template` names it, and `scripts/deploy/edge-config.test.mjs` fails while the edge's list and the API's marks (`@OpsCaller`) differ.
- **Unknown hostnames** get 421.
- **Storefront `config.json`** is served by Nginx, because the storefront's server sends public files at their build-time size.

### Copies, retries and the page cache

The edge is the load balancer for the copies on its server. It is configuration only, in the same Nginx.

| Item                | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Copies by name      | One `upstream` per part (`storefront`, `api`, `admin`). Its servers come from `snippets/upstreams/<service>.conf`, which names the Compose service with the `resolve` parameter: Docker's DNS is asked again every two seconds (`valid=1s`), so a copy that starts or stops joins or leaves without a reload. While a part has no copy at all, Docker's DNS passes the question on to the server's own resolver: "no such name" empties the part's list, and after any other answer (a failure, a refusal, none within a second) the edge keeps the list it had and asks again a second later (`resolver_timeout 1s`; Nginx's own 30 seconds would hide every copy that came or went for that long). `resolve` is in free Nginx since 1.27.3 |
| Least busy          | `least_conn`: each request goes to the copy with the fewest open requests, so a copy drawing a slow page gets fewer new ones                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Kept connections    | `keepalive` per upstream, and no `Connection` header on plain requests. Each upstream lets go of an idle connection before the app would close it (shop 4 s, API and admin 30 s)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Skip a failing copy | `max_fails=3 fail_timeout=10s`: three failures in 10 seconds take a copy out for the next 10                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Retries             | Only when a copy refused the connection, did not answer it, or failed before its answer began, at most 3 tries within 10 seconds. A try that breaks on a kept connection is one Nginx does not count. Nginx never sends a POST or PATCH again once it reached a copy; the API's PUT and DELETE go to one copy only (`@api_once`, `@auth_once`); each of these reaches one copy, once, on a kept connection or a new one. An answer the app gave, such as its own 502 or 503, is never retried, except a shop page read's 503 from a full page queue, which goes on to the next copy (GET and HEAD only)                                                                                                                                      |
| Read limits         | Shop pages and the admin 30 s, sign-in 30 s, the rest of the API 60 s                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Which copy answered | The request log's `upstream` (the copy's private address, one per try), `upstream_status` and `upstream_connect_seconds`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Nginx's own errors  | Of a request's errors the edge and the admin's Nginx write the critical ones only, because such a line holds the whole address and the page it came from, one-time links with them. What happened to each request is in the request log, masked; Nginx's messages about itself stay                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Status page         | `stub_status` at `http://<edge>:8090/edge-status`, on the private network and inside the container only; the port is never published                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Taking a copy out   | A deploy or a restart rewrites the part's file with one line per copy, the leaving ones `down`, and reloads Nginx gracefully; afterwards the file goes back to the service name. `snippets/upstreams/<service>-backup.conf` lists the other servers' copies of the part as `backup`, used only when none of this server's own copies can answer; it is empty for a part that only this server runs                                                                                                                                                                                                                                                                                                                                           |

**A read asked again.** Nginx drops a request's remaining tries when the part's list of copies changes while one of
them waits, and the list changes exactly when a copy dies: its address leaves the list within two seconds. So a GET or
HEAD whose last try never connected is asked once more, from the list as it is then (`$read_never_connected`,
`@storefront_again`, `@api_again`, `@auth_again`). A read whose tries broke on kept connections is asked again the
same way: a try that breaks on a kept connection is one Nginx does not count, so when that happens on every copy the
read finds no copy left to try, and is asked once more, on new connections. That read reaches each copy twice.
Anything that saves is never asked again, and neither is a read whose last try connected.

**A read sent to a server that is lost.** A copy whose process dies closes its connections, and a read waiting on it
goes on to the next copy at once. A copy whose server is lost, or whose network link drops, closes nothing. A request
that opens a new connection to it waits the 2-second connect limit and goes on to the next copy. A read already sent
to it on a kept connection waits for its answer up to its read limit (30 seconds for a page, 60 for most of the
API), and then gets the back-in-a-moment page or the JSON 503, even when another copy is running: the 10 seconds for
another try are over by then, and the read had connected, so it is not asked again.

**Page cache.** Shop pages for visitors who are not signed in are kept for 60 seconds (404s for 10), so a crowd on
one page is drawn once a minute. The key is the address with its language path and query, the colour mode
(`st_theme`, which the page is drawn in) and the currency cookie (`selectedCurrency`; the shop keeps the currency
in the browser's storage, so every page is drawn in the default currency and this part of the key stays empty). It is
bypassed for the API's session cookies and a Page Builder preview, never used for anything but GET and HEAD, and never
keeps an answer the app marks private or no-store or sends with a cookie. One copy draws a missing page while the others
wait, and a page that has just run out is served to others while one request draws it again. It is never served while
no copy can answer: a page past its minute may hold old prices and stock, so an outage shows the back-in-a-moment page.
There is no background update either, since that would hand every visitor the old page and redraw
it out of sight, outage or not. The `X-Edge-Cache` header says `HIT`, `MISS`, `BYPASS`, `EXPIRED` or `UPDATING`, and
the log's `edge_cache` the same.

**Compression.** gzip for text, JSON, scripts, styles, SVG and fonts above 1 KB. The official image has no Brotli
module, which would need a custom Nginx build; Cloudflare gives browsers Brotli itself. The shop's pages come to the edge
uncompressed, so the cache keeps one copy; the API compresses its own answers, which pass through as they are.

## Droplet hardening

| Area             | Setting                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operating system | Ubuntu 26.04 LTS, security patches installed automatically                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Software sources | Docker and `cloudflared` from their makers' own apt repositories, each source written in deb822 form with its signing key named                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| MongoDB's host   | On every server that runs MongoDB: Transparent Huge Pages on at each boot before Docker starts, swappiness 1, zone reclaim off, readahead 16 KiB (MongoDB 8.0 and later); other servers keep swappiness 10                                                                                                                                                                                                                                                                                                                                                                                                      |
| Reboots          | Chosen by the operator, with an alert when one is pending; after 7 days the server reboots itself in its own slot: 4 am IST with one server, then 20 minutes apart in the layout's order (`REBOOT_SLOT`). A database member waits until the other members are healthy and steps down first when it is the primary; the app copies stop within their grace before the reboot (`bin/reboot-check.sh`, checked every 10 minutes). After any start the server brings every part of its live release back and checks it (`bin/boot.sh`, [After a server restarts](./deploy-and-recovery.md#after-a-server-restarts)) |
| Clock            | chrony keeps UTC, stepping a clock that starts more than a second off; every minute `status/clock.json` holds its offset in milliseconds, stratum and leap status for the Release Console's agent, which alerts past 500 ms. A deploy puts in place what a server lacks and checks the clock ([The server's clock](#the-servers-clock))                                                                                                                                                                                                                                                                         |
| Users            | Root login and password SSH off; one admin user with sudo; `deploy` and `observer` users whose keys each run only one script                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Firewall         | DigitalOcean Cloud Firewall as the gate, because Docker's published ports bypass UFW; UFW denies all incoming as a second layer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| SSH              | Through Cloudflare Tunnel; no port open to the internet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Emergency access | DigitalOcean Recovery Console, which works without a network and uses the admin user's password                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| fail2ban         | Not installed: no SSH port is open, and behind Cloudflare it would ban Cloudflare's own addresses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Files            | `/opt/saha-textile` owned by root; secrets readable only by the user inside the container that needs them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Logs             | Docker's `local` driver, about 100 MB per container, rotated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### The server's clock

A container has no clock of its own: it reads its server's. So the clock belongs to the server, and the Release Console's first-boot files and every deploy look after it. The apps lean on it for order times, sign-ins, one-time codes and expiries.

- **What keeps it.** chrony asks Ubuntu's own time servers (`1` to `4.ntp.ubuntu.com` and `ntp-bootstrap.ubuntu.com`), which sign their answers (NTS). It needs UDP 123 and TCP 4460 outwards. The Cloud Firewall and UFW let everything out, so nothing has to be opened.
- **What a deploy does.** Before anything is pulled, backed up or started, on each server of the environment (`check_clock` in `bin/lib.sh`), it installs chrony where it is missing, starts it where it stopped, and brings its settings and the minute's report up to date. A chrony that runs is never restarted. What cannot be put in place is one `WARNING:` line.
- **How a wrong clock is corrected.** On a server with nothing on it yet, chrony sets a clock that is more than a second off at once. Where something runs already, a chrony that a deploy starts only corrects it a little at a time, at most 5 seconds each minute, because a jump would put orders and expiries out of order. That lasts until the server's next start.
- **Time zone.** Servers stay on UTC. A deploy warns when one is not, and never changes it.

| What chrony says                 | A server with nothing on it yet                                  | A server that runs the shop                   |
| -------------------------------- | ---------------------------------------------------------------- | --------------------------------------------- |
| Within 500 ms                    | The deploy goes on                                               | The deploy goes on                            |
| Over 500 ms, up to 5 seconds     | A warning, and it goes on                                        | A warning, and it goes on                     |
| Over 5 seconds                   | The deploy waits up to 3 minutes, then stops                     | The deploy waits up to 30 seconds, then stops |
| No answer, or no time server yet | The deploy waits up to 3 minutes, then stops before the database | The deploy waits up to 30 seconds, then warns |

Five seconds is the most the servers allow each other (`SCALER_CLOCK_AHEAD_MS`): past it one refuses another's word. A deploy that stops says what to do. Either wait until `chronyc tracking` shows less, or, with the apps stopped, run `chronyc makestep` over SSH, and deploy again. A rollback never checks the clock, so a wrong one cannot hold it back. The console's own server is looked after the same way ([The console on its own server](../tooling/release-console/console-on-its-own-server.md#its-clock)).

## Related pages

- [Release pipeline](/deployment/release-pipeline)
- [Compose and Kubernetes](/deployment/compose-and-kubernetes)
- [Deploy and recovery](/deployment/deploy-and-recovery)
