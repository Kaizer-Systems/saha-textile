---
title: Load Balancing and Scaling
description: Run › Load balancing, Edge › Cloudflare › Server rotation, the Copies panel and Run › Servers › Scaling in the Release Console; how visitors are spread over servers and copies, taking a server or a copy out of traffic, scaling a part, and the scaling settings and activity.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-23'
search_keywords: release console load balancing server rotation cloudflare nginx copies take out put back traffic watchers scale copies scaling settings activity watch only scale.yml traffic.yml rotation.yml
source_of_truth:
    - apps/release-console/src/app/screens/balancing-screen.ts
    - apps/release-console/src/app/screens/lb-overview.ts
    - apps/release-console/src/app/screens/lb-rotation.ts
    - apps/release-console/src/app/screens/lb-copies.ts
    - apps/release-console/src/app/screens/cf-rotation-screen.ts
    - apps/release-console/src/app/screens/fleet-copies.ts
    - apps/release-console/src/app/screens/scaling-screen.ts
    - apps/release-console-api/src/balancing
    - apps/release-console-api/src/scaling
    - packages/release-console-contracts/src/balancing.ts
    - packages/release-console-contracts/src/rotation.ts
    - packages/release-console-contracts/src/scaling.ts
    - packages/release-console-contracts/src/scaler.ts
    - .github/workflows/traffic.yml
    - .github/workflows/rotation.yml
    - .github/workflows/scale.yml
---

# Load balancing and scaling

An environment on servers spreads its visitors in two steps. Cloudflare picks a server: one address per server for each name, taking turns. That server's Nginx then picks the least busy copy of the part. This page describes the screens that show both steps and change them: taking a server out of Cloudflare's rotation, taking one copy out of traffic, and running more or fewer copies of a part.

The mechanisms on the servers are described in [Server scaler](../../deployment/server-scaler.md) and [Deploy and recovery](../../deployment/deploy-and-recovery.md#scaling-without-a-deploy).

## The Load balancing screen

The screen reads the environment's layout file (or its one server), Cloudflare's records for the shop, API and admin hosts, and the server agents' frames, whose scaler sends each copy's state: in or out of traffic, its last health check and its share of the part's requests over 5 minutes.

### Overview

**Overview** draws both steps on one map, with the requests per second, p95 and errors, and a plain description of the placement ("one server, several copies", "parts split across servers").

"Cloudflare retries" shows "—": Cloudflare tries a server's other address by itself on 521, 522, 523, 525 and 526, and its documentation lists no count of those tries.

### Servers

**Servers** is Cloudflare's part: each server's address for each name, whether it is in the rotation, out by hand or out by itself, and the changes from the audit trail.

| Piece                      | Shows                                                                                                                                                                                                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Watchers say**           | (The phone's **watchers** line.) The servers' health watchers' matrix each scaler sends: a tick for each fresh watcher view that agrees, then healthy, unwell, kept in (a name's last address) or "not agreed yet". "—" on one server, without the operations key, and on this Mac |
| **Watchers**               | A grid of each watcher's fresh view of each server (✓ or ✗ with its words) and when it was last heard ("silent 40 s" in amber for one gone quiet)                                                                                                                                  |
| **Watchers heard**         | A figure that counts the watchers heard                                                                                                                                                                                                                                            |
| **Take out**, **Put back** | Run the Rotation workflow for one server. A name's last address is never removed                                                                                                                                                                                                   |

When the watchers take a server out of Cloudflare, or must keep an unwell one in, the console raises **Server out of rotation** or **Unwell server kept in**, amber alerts pushed as warnings. The server coming back ends the alert.

**Edge › Cloudflare › Server rotation** is the same component as the Servers tab, for the production environment (else the first environment on a server), with **Open in Run › Load balancing ›** on a desktop.

### Copies

**Copies** lists every copy on every server with its share and state, and its own figures over 5 minutes from the edge's request lines:

- open requests (the last minute's average) and the most it reached;
- p95;
- the share answered 5xx.

A copy with no request in that time, and a server whose scaler is older, shows "—".

**Take out** and **Put back** run the Traffic workflow for one copy. The last copy of a part cannot be taken out. The parts behind Nginx (MongoDB, Redis, Meilisearch, the worker) are listed with their roles; their **Take out** stays dimmed with the reason.

### On this Mac

Copies reads this Mac's containers, Overview shows one "this Mac" box with no Cloudflare step, and Servers says "This Mac isn't behind Cloudflare".

### Take a server or a copy out of traffic

1. Open **Run › Load balancing** on the environment.
2. On **Servers** (a server) or **Copies** (one copy), press **Take out**.
3. Pass the device check. The console starts the workflow with a 12-character request id.
4. For production, approve the run with a second device check.

**Put back** follows the same steps.

Both changes run through GitHub (`rotation.yml` for a server, `traffic.yml` for a copy). On the console's own server each start and each approval first shows what changes and waits 5 seconds ([Cloud changes in two steps](./console-on-its-own-server.md#cloud-changes-in-two-steps)).

## The Copies panel

Fleet › a server shows a **Copies** panel under its figures: every long-running part on that server (shop, API, admin, worker, MongoDB, Redis, Meilisearch, the edge) with:

- how many copies run;
- the standing count from the layout file's `copies:`;
- what one copy takes;
- a copies picker;
- the room check against the server's idle cores and free memory.

A number the server has no room for, or that the part's own rule refuses, is dimmed with its reason:

| Part        | Refused                                 |
| ----------- | --------------------------------------- |
| MongoDB     | An even number of members               |
| Redis       | A standby on the same server            |
| Meilisearch | A second search copy on the same server |
| The edge    | A second edge                           |

### Scale a part

1. Open the server's page in Fleet and find the **Copies** panel.
2. Pick the number of copies for the shop, API, admin or worker.
3. Press the scale button (for example **Scale shop to 3 · PIN**) and pass the device check. The console runs GitHub's Scale workflow (`scale.yml`).
4. For production, approve the run with a second device check.

The run is followed as a restart is ([Fleet](./fleet.md#restart-a-container-on-a-server)). The server refuses a change while a deploy, a move or a restart runs there.

**Scaling settings** and **Activity** open Run › Servers › Scaling.

On a tablet and a phone the server's page shows a **Copies** card (the shop's and the API's counts, a busy part, the auto-scaling mode) that opens the server's Copies page (`?server=…&list=copies`): the same cards one under another. Scale opens a sheet that starts when the sixth PIN digit is in.

## The Scaling screen

Scaling works on an environment on a server. On this Mac the screen says so.

### Settings

**Settings** is the layout file's `scaling:` block as a form:

- the mode: **Off**, **Watch only** or **On**;
- each part's minimum, maximum and the lines that scale it up and down;
- the signals the server's scaler reads, with the agent's live figures beside them;
- the timing between changes;
- quiet hours;
- raising the shop's minimum before a sale event;
- the alerts.

**Save · opens a pull request · PIN** writes only what differs from the defaults and opens a pull request on the layout file, as Save layout does. The file's servers (their `neverLeads` included), copies and accepted warnings are kept as they are. A number the layout file does not take is refused before saving.

Nothing changes on the servers until that release is deployed.

### Activity

**Activity** shows:

- the last 7 days' changes, the decisions **Watch only** would have made, and the refusals;
- a chart of the shop's p95 and copies over the last 5 hours, with a flag for each change and decision;
- every change and decision, newest first, kept 90 days.

Its rows come from the scaler's decisions and alerts in the agents' frames, and from the Scale workflow's runs. The servers' health watchers' changes show as "server out of rotation", "server back in rotation" and "server kept in rotation", one row per server.

On a tablet and a phone, Settings are panels with the same boxes, and Activity shows the week, a smaller chart with its legend and the rows.

## Routes

| Method    | Path                                                       | What it does                                                                    |
| --------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| GET       | `/api/projects/:p/repos/:r/balancing/:env`                 | The servers, their addresses in Cloudflare, the copies and the changes          |
| GET, POST | `/api/projects/:p/repos/:r/balancing/:env/traffic`         | Follows, or starts after the device check, a copy out of traffic or back        |
| POST      | `/api/projects/:p/repos/:r/balancing/:env/traffic/review`  | Approves or rejects the Traffic run                                             |
| GET, POST | `/api/projects/:p/repos/:r/balancing/:env/rotation`        | Follows, or starts after the device check, a server out of the rotation or back |
| POST      | `/api/projects/:p/repos/:r/balancing/:env/rotation/review` | Approves or rejects the Rotation run                                            |
| GET       | `/api/projects/:p/repos/:r/scaling/:env`                   | The layout file and its scaling settings                                        |
| GET       | `/api/projects/:p/repos/:r/scaling/:env/activity`          | Every change and decision of the last 90 days                                   |
| GET, POST | `/api/projects/:p/repos/:r/scaling/:env/scale`             | Follows, or starts after the device check, a scale through GitHub               |
| POST      | `/api/projects/:p/repos/:r/scaling/:env/scale/review`      | Approves or rejects the Scale run                                               |

## Related pages

- [Layout and data moves](./layout-and-data-moves.md)
- [Fleet](./fleet.md)
- [The server agent](./server-agent.md)
- [Server scaler](../../deployment/server-scaler.md)
