---
title: Server scaler
description: The on-server scaler's two halves, its health checks, its scaling decisions, the servers' health watchers and Cloudflare rotation, the files it reads and writes, and how it is installed and tested.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-31'
source_of_truth:
    - apps/server-scaler/src/scaler.ts
    - apps/server-scaler/src/rules.ts
    - apps/server-scaler/src/checks.ts
    - apps/server-scaler/src/edge.ts
    - apps/server-scaler/src/watch.ts
    - apps/server-scaler/src/rotate.ts
    - apps/server-scaler/src/own-server.ts
    - apps/api/src/ops/ops-watch.service.ts
    - docker/production/bin/scaler-host.sh
    - docker/production/parts/scaler.yaml
    - docker/server-scaler/Dockerfile
    - packages/release-console-contracts/src/scaler.ts
    - apps/release-console-agent/src/scaler.ts
---

# Server scaler

Each server that runs a part in copies (shop, API, admin, worker) has its own scaler. It checks every copy every 5 seconds and takes a failing one out of the edge's traffic. Within the layout's `scaling:` block, it also changes how many copies each part runs. It needs neither the Release Console nor an operator's computer: it works inside the limits of the layout file, which changes only through a reviewed pull request, and only through the server's own lock.

## Two halves

| Half                                                                    | Runs as                                                                                                                                                                                                    | Does                                                                                                                   |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Decider** (`apps/server-scaler`, part `scaler`)                       | the `node` user (uid 1000) in a container: read-only file system, no capability, 96 MB (its heap 32 MB), 0.25 CPU, on the private network at a fixed address (the last usable address of `PRIVATE_SUBNET`) | checks the copies, reads the edge's per-request lines, decides, and writes requests and its state                      |
| **Host helper** (`bin/scaler-host.sh`, unit `saha-textile-scaler-host`) | root, a systemd unit running the live release's own script                                                                                                                                                 | lists the copies from Docker for the decider, and carries each request to `receive-release.sh` under the server's lock |

The decider has no Docker socket. A socket mount gives root on the host whatever its flags say, and the decider would still need root to act inside the release folders. So every change is a request the host helper checks again and runs as a `receive-release.sh` word, the same way a deploy, a restart or the Scale workflow changes the server.

## Health checks

Every 5 seconds the decider asks each copy's ready address over the private network, with a 2-second limit:

| Part   | Address                                                    |
| ------ | ---------------------------------------------------------- |
| shop   | `:4200/health/ready` (503 only while starting or draining) |
| API    | `:4000/health/ready`                                       |
| admin  | `:8080/`                                                   |
| worker | `:4001/health/ready`                                       |

Readiness means "not started or draining", never "busy", so a crowd never takes copies out. After 3 failed checks in a row a copy leaves traffic (`traffic <copy> out`); after 2 passing ones it comes back (`traffic <copy> in`). The last copy of a part in traffic is never taken out. A copy a person held out (the Release Console's Take out) stays out until a person puts it back. The decider checks it and shows it, but never puts it back itself.

Taking a shop, API or admin copy out marks it `down` in the edge's list for its part (`edge/snippets/upstreams/<service>.conf`), followed by a graceful reload. A worker copy stops taking jobs and finishes the ones it has (`POST /control/hold` on its own loopback address). Who is out, by whom and why is kept in `status/traffic.json`, and every later list of copies keeps it out: a deploy's, a restart's, a scale's.

## Scaling decisions

Every `every` seconds (30 by default), each part in mode `watch` or `on` is decided from the layout's scaling block. Every line, window and guard below comes from that block (`scripts/deploy/layout/scaling.mjs`); none is in the code.

- **Nothing changes** in the no-change window (the night's backup and checks), while the server is busy (its lock held, or a release being deployed in waves), while the last request waits, or in the cool-down after a change (5 minutes after a copy is added, 15 after one is removed).
- **Below the minimum**, a copy is added. Near a sale event the shop's minimum is raised, from `sale.beforeMin` minutes before it starts until it ends.
- **In the quiet hours**, the part goes back to its minimum one copy at a time. It only gets a copy when its p95 stays over the quiet line.
- **Up one copy** when a line has held for its whole window: the shop's p95 or server errors, the API's p95 or its copies' CPU. A copy is added only below the maximum, and only while the server has room (CPU and CPU pressure under their guards; `bin/scale.sh` then checks the memory). Otherwise the warning is "server full: resize it or add a server".
- **Down one copy** when calm for the whole down window, with the jobs waiting under their hold line, never below the minimum.

In `on` mode the decider asks for the scale (`scale <part> <n>`, who `scaler`, why the line in words). In `watch` mode it only writes what it would do. In `off` mode it does nothing for that part. The p95 and error figures come from the edge's per-request lines, sent over UDP syslog to the decider (`edge/snippets/scaler-log.conf`). Micro-cache hits are left out, so the figures are upstream time. The per-copy CPU comes from each copy's cgroup counters, and the server's from `/proc`.

## Server health watchers

On a layout of several servers, each scaler also runs a watcher. Every 10 seconds it checks every server that holds a public address, itself included, at that server's edge on the private network: `http://<private address>:8091/ready/<part>` for each public part the server serves (shop, API, admin). That listener answers through the edge's own list of copies, so a server counts as well while its edge can still serve its names. The watcher waits 2 seconds for each part. A part answers sooner whatever another server does: the API gives a search copy, and the reads behind the search line, 1 second each.

The watchers share what they see through the API's operations address, with the scaler's operations key and the name of its server, under which the API [counts its calls](../backend/readiness-testing-and-observability.md#who-is-counted):

| Route                              | Use                                                                                            |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| `PUT /ops/watch/<watcher>`         | a watcher's report: its own server's addresses and public parts, and its view of every server  |
| `GET /ops/watch`                   | every server's last report from the last day, each server's rotation, and the database's clock |
| `POST /ops/watch/<server>/claim`   | one watcher claims a server's change for 2 minutes; another watcher's claim answers 409        |
| `POST /ops/watch/<server>/rotated` | the claimant records the change it made and gives the claim back                               |

The reports and rotations are in the `serverWatches` collection, and every claim and change is in the audit trail as a system action; a change of the rotation is saved in one step with its row. A watcher's view counts only while its report is under 30 seconds old on the database's clock.

A server that freezes or dies reports nothing more. Its last report stays readable for a day (`OPS_WATCH_KEPT_MS` in `packages/contracts/src/ops.ts`), because it tells the other watchers where to look: they check a silent server until it is well again or a day has passed. A server removed from the layout is therefore still checked, and listed, for a day. While the operations address does not answer (an election after the database's main copy was lost), each watcher goes on checking the servers it already knows, so its first report afterwards says since when a server has been unwell.

- **Out:** when two watchers have seen a server unwell for 30 seconds, one of them claims its change and asks its own host helper for `rotation <server> out`. One watcher alone changes nothing.
- **Back in:** when two watchers have seen a server well for a minute, it is put back with `rotation <server> in`.
- **The last address stays:** a server is kept in while any of its public parts has no other server in the rotation that is well. Its row then says `kept`, with a warning. `rotate.js` checks again against Cloudflare's own records, and changes nothing if any name would lose its last address.
- **A person's take-out stays theirs:** a server that holds none of its names was taken out by a person (the Rotation workflow). The watchers' change is refused, nothing is recorded, and they never put it back.
- **Without the operations address**, nobody votes and nothing changes. A change the host helper refused or could not make is not tried again for 5 minutes.

The host helper carries `rotation` like the other words, under the server's lock and the environment's change lock. `receive-release.sh` runs the scaler image's `node dist/rotate.js <server> out|in <address> <parts>` as a one-off container with `env/rotation.env`, which only root reads and which holds the DNS-only Cloudflare token (`CLOUDFLARE_DNS_TOKEN`), the zone and the three public names. The decider never holds that token. `rotate.js` follows the same rules as `scripts/deploy/rotate-server.mjs`, and prints names and counts only.

The watchers' matrix goes into `state.json` under `watchers`: each server's public parts, its rotation, the verdict (`well`, `unwell`, `kept` or not agreed yet), a note, and each watcher's view with whether it is fresh. A server out of the rotation whose own watcher has stopped reporting is listed too. The server agent passes the matrix on for the Release Console's Servers tab. It is null on a one-server layout and without the operations key.

## Files

Under `/opt/saha-textile/` on the server (shapes in `@saha-textile/release-console-contracts/scaler`):

| File                              | Written by                                            | Read by                         |
| --------------------------------- | ----------------------------------------------------- | ------------------------------- |
| `scaler/host/copies.json`         | host helper, every 5 s                                | decider                         |
| `scaler/host/self.json`           | host helper, every 5 s                                | decider's watcher               |
| `scaler/host/layout.json`         | the deploy (the live release's `layout/scaling.json`) | decider                         |
| `scaler/requests/<id>.json`       | decider                                               | host helper (then removed)      |
| `scaler/host/results/<id>.json`   | host helper (kept an hour)                            | decider                         |
| `scaler/out/state.json`           | decider, every 5 s                                    | server agent                    |
| `scaler/out/activity-<day>.jsonl` | decider (7 days kept)                                 | people, over SSH                |
| `status/traffic.json`             | `bin/traffic.sh`                                      | decider, every list of copies   |
| `status/scale.json`               | `bin/scale.sh`                                        | decider (cool-down), the deploy |

The server agent mounts `scaler/out` read-only and adds three fields to each frame: the scaler's state in short, the upstream p95 per part, and the CPU pressure. The fields are null where no scaler runs, or where its state is older than a minute. The state lists each copy with its last check, whether it is in traffic, and what the edge measured of it over the last 5 minutes: its share of the part's requests, its p95, its share of answers that were server errors, and its open requests (the last minute's average and the most in the 5 minutes). These figures are null for a copy without requests.

## Installing and running

- The image `saha-textile-server-scaler` is built with the others (`publish-images.yml`, optional like the agent's). A deploy finds it by the code's tree tag and writes `SCALER_IMAGE` into `release.env`. The part runs only where the release names it.
- Its one setting, the servers' operations key (`OPS_TOKEN`, for queue counts, sale events and the watchers' routes), comes in `env/scaler.env`. It asks the API at `http://api:4000` on the private network; the edge answers 404 for the watchers' routes and the sale events. Without it the decider runs without queue counts or sale events, and its watcher stays idle.
- The host helper's unit is in `first-boot.yaml`; the deploy installs it on a server that lacks it.
- While a release is being deployed in waves, or a restore has not finished, the host helper carries out no request.

## Tests

- `apps/server-scaler`: unit tests at 100% for the rules on a fake clock, the checks, the edge lines, the readers, the requests and the state.
- `src/host-helper.test.ts`: the host helper with a stand-in Docker and `receive-release.sh`.
- `src/rotate.test.ts`: `rotate.js` against a stand-in of Cloudflare's DNS records API.
- `src/watch.test.ts`: three servers' watchers on a stand-in operations address: two votes for 30 seconds take a server out through one claim, a minute well puts it back, one watcher's word changes nothing, stale reports do not vote, the last address of a name stays, a refusal is waited out, and a change made while the operations address was away is recorded later. It ends with three stand-in servers, each with its own scaler, host helper and the shipped `receive-release.sh`, whose Docker runs `rotate.ts` against a stand-in zone file.
- `src/stand-in.test.ts`: the decider, the host helper and the shipped `receive-release.sh`, `bin/traffic.sh` and `lib.sh` together on a stand-in server. A failing copy leaves the edge's list within three checks and comes back after two passing ones; a held copy stays out through a deploy's list; the last copy is never taken out; and a refusal under the server's lock reaches the decider.
