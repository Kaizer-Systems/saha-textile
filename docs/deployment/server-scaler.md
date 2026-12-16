---
title: Server Scaler
description: The on-server scaler's two halves, its health checks, its scaling decisions, the files it reads and writes, and how it is installed and tested.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-16'
source_of_truth:
    - apps/server-scaler/src/scaler.ts
    - apps/server-scaler/src/rules.ts
    - apps/server-scaler/src/checks.ts
    - apps/server-scaler/src/edge.ts
    - docker/production/bin/scaler-host.sh
    - docker/production/parts/scaler.yaml
    - docker/server-scaler/Dockerfile
    - packages/release-console-contracts/src/scaler.ts
    - apps/release-console-agent/src/scaler.ts
---

# Server scaler

Each server that runs a part in copies (shop, API, admin, worker) has its own scaler. It checks every copy every 5 seconds and takes a failing one out of the edge's traffic. Within the layout's `scaling:` block, it also changes how many copies each part runs. It works while the Release Console and the Mac are off, inside the limits a reviewed layout pull request set, and only through the server's own lock.

## Two halves

| Half                                                                    | Runs as                                                                                                                                                                                   | Does                                                                                                                   |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Decider** (`apps/server-scaler`, part `scaler`)                       | the `node` user (uid 1000) in a container: read-only file system, no capability, 64 MB, 0.25 CPU, on the private network at a fixed address (the last usable address of `PRIVATE_SUBNET`) | checks the copies, reads the edge's per-request lines, decides, and writes requests and its state                      |
| **Host helper** (`bin/scaler-host.sh`, unit `saha-textile-scaler-host`) | root, a systemd unit running the live release's own script                                                                                                                                | lists the copies from Docker for the decider, and carries each request to `receive-release.sh` under the server's lock |

The decider has no Docker socket. A socket mount gives root on the host whatever its flags say, and the decider would still need root to act inside the release folders. So every change is a request the host helper checks again and runs as a `receive-release.sh` word, the same way a deploy, a restart or the Scale workflow changes the server.

## Health checks

Every 5 seconds the decider asks each copy's ready address over the private network, with a 2-second limit:

| Part   | Address                                                                                         |
| ------ | ----------------------------------------------------------------------------------------------- |
| shop   | `:4200/health/live` (until the shop has a `/health/ready` that answers 503 only while draining) |
| API    | `:4000/health/ready`                                                                            |
| admin  | `:8080/`                                                                                        |
| worker | `:4001/health/ready`                                                                            |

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

## Files

Under `/opt/saha-textile/` on the server (shapes in `@saha-textile/release-console-contracts/scaler`):

| File                              | Written by                                            | Read by                         |
| --------------------------------- | ----------------------------------------------------- | ------------------------------- |
| `scaler/host/copies.json`         | host helper, every 5 s                                | decider                         |
| `scaler/host/layout.json`         | the deploy (the live release's `layout/scaling.json`) | decider                         |
| `scaler/requests/<id>.json`       | decider                                               | host helper (then removed)      |
| `scaler/host/results/<id>.json`   | host helper (kept an hour)                            | decider                         |
| `scaler/out/state.json`           | decider, every 5 s                                    | server agent                    |
| `scaler/out/activity-<day>.jsonl` | decider (7 days kept)                                 | people, over SSH                |
| `status/traffic.json`             | `bin/traffic.sh`                                      | decider, every list of copies   |
| `status/scale.json`               | `bin/scale.sh`                                        | decider (cool-down), the deploy |

The server agent mounts `scaler/out` read-only and adds three fields to each frame: the scaler's state in short, the upstream p95 per part, and the CPU pressure. The fields are null where no scaler runs, or where its state is older than a minute.

## Installing and running

- The image `saha-textile-server-scaler` is built with the others (`publish-images.yml`, optional like the agent's). A deploy finds it by the code's tree tag and writes `SCALER_IMAGE` into `release.env`. The part runs only where the release names it.
- Its one setting, the API's read-only operations key (`OPS_TOKEN`, for queue counts and sale events), comes in `env/scaler.env`. Without it the decider runs, reading neither.
- The host helper's unit is in `first-boot.yaml`; the deploy installs it on servers made before that.

## Tests

- `apps/server-scaler`: unit tests at 100% for the rules on a fake clock, the checks, the edge lines, the readers, the requests and the state.
- `src/host-helper.test.ts`: the host helper with a stand-in Docker and `receive-release.sh`.
- `src/stand-in.test.ts`: the decider, the host helper and the shipped `receive-release.sh`, `bin/traffic.sh` and `lib.sh` together on a stand-in server. A failing copy leaves the edge's list within three checks and comes back after two passing ones; a held copy stays out through a deploy's list; the last copy is never taken out; and a refusal under the server's lock reaches the decider.
