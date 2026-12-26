---
title: Fleet
description: The Fleet pages of the Release Console; Fleet Command, a server's page, a container's page, the Live map and the Server agents list; where their figures come from, how they stay live, and how a container is restarted on the Mac or on a server.
status: implemented
audience: [operator, backend, frontend]
last_verified: '2026-12-26'
search_keywords: release console fleet command honeycomb server page container live map server agents live silent reconnecting watch mode accepted warning restart container several servers stream heartbeat copies
source_of_truth:
    - apps/release-console/src/app/screens/fleet-screen.ts
    - apps/release-console/src/app/screens/fleet-home.ts
    - apps/release-console/src/app/screens/fleet-server.ts
    - apps/release-console/src/app/screens/fleet-container.ts
    - apps/release-console/src/app/screens/fleet-map.ts
    - apps/release-console/src/app/screens/fleet-source.ts
    - apps/release-console/src/app/screens/fleet-watch.ts
    - apps/release-console/src/app/screens/fleet-accepted.ts
    - apps/release-console/src/app/screens/fleet-restart.ts
    - apps/release-console/src/app/screens/server-restart.ts
    - apps/release-console/src/app/screens/agents-screen.ts
    - apps/release-console/src/app/data/agent-stream.ts
    - apps/release-console-api/src/agents
    - apps/release-console-api/src/local/local.controller.ts
    - apps/release-console-api/src/projects/server-restart.controller.ts
    - packages/release-console-contracts/src/server-restart.ts
    - .github/workflows/deploy.yml
    - docker/production/bin/restart.sh
---

# Fleet

**Fleet** is the live picture of the machines an environment runs on: this Mac, or one or more servers. It shows every container, the machine's cores, memory, disk and network, who calls whom, and the alerts raised. This page describes the Fleet pages under **Run › Servers** and how a container is restarted from them.

A server's figures come from its agent, described in [The server agent](./server-agent.md).

## The pages

| Page              | Address                                           | Shows                                                                                                |
| ----------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Fleet Command** | `fleet`                                           | The whole environment at a glance                                                                    |
| A server          | `fleet?server=<name>` (`fleet?server=mac`)        | One machine and its containers                                                                       |
| **Containers**    | `fleet?server=mac&list=containers` (a phone)      | A card per running container                                                                         |
| A container       | `fleet?server=<name>&container=<container>`       | One container                                                                                        |
| **Copies**        | `fleet?server=<name>&list=copies` (tablet, phone) | The server's copies ([Load balancing and scaling](./load-balancing-and-scaling.md#the-copies-panel)) |
| **Live map**      | `livemap`                                         | Every container and the connections between them                                                     |
| **Server agents** | `agents`                                          | Each server's agent and its key                                                                      |

`server=mac` is this Mac on this computer's environment, and the environment's only or first server on a server's environment.

The Fleet pages draw their own title row: no crumb, no page title above them, and on a phone no app bar; their own back link and large title lead.

## Where the figures come from

Fleet says it on every page.

| Environment                     | Source                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| This computer                   | The Mac helper: the Mac's figures and Docker's                                                                                                                                                                                                                                                                                                     |
| A server whose agent sends      | The agent's frames and history, under the server's own name: the machine's cores, memory, disk, network and load; every container's state, health, restarts, CPU, memory and limit; their lines over time; who calls whom; the alerts the agent's rules raised; Requests/s, p95 and Errors; the Live map's edge labels; each container's processes |
| A server before its agent sends | The server's containers (state, health, restarts, CPU and memory) through its read-only observer, and the machine's CPU, memory and disk from DigitalOcean's monitoring, under the environment's name ("Staging server"). What only the agent sends says "comes with the server agent"                                                             |

What even the agent does not read (a container's mounts, ports and settings) is left out on a server. A reading made on this Mac is never shown after switching to a server's environment.

### The title pill

| Pill                         | Meaning                                                              |
| ---------------------------- | -------------------------------------------------------------------- |
| **LIVE** (**LIVE · 2 s**)    | Figures arrive                                                       |
| **SILENT**                   | Every linked agent of the environment has stopped sending            |
| **—**                        | Nothing answers                                                      |
| **RECONNECTING · LAST SEEN** | The console itself has stopped answering                             |
| **SIGN IN AGAIN**            | On the console's own server, the Cloudflare Access sign-in has ended |

A silent agent is never called unlinked: Fleet, the phone's orb and the Live map say "silent since HH:MM" and show its last reading.

A figure nothing has read is "—", never 0: a process's first reading, a droplet without a measurement, a minute with no requests (no p95).

### When the console stops answering

Fleet and the Live map also say whether the console itself answers. While it does, a live screen asks the console every 10 seconds whether it is still there; any answer a screen gets counts.

The moment it stops answering (the agents' stream drops, its 60-second watchdog fires, or that short question gets no answer):

1. The pill reads **RECONNECTING · LAST SEEN** with the time.
2. The figures stay as they were, dimmed, held in memory and never written to the device ("figures held, not stored").
3. Every live read pauses: the agents' 2-second asks and Fleet's 5-second reads wait instead of piling up.
4. The screen asks again after 1, 2, 4 … seconds, at most every 30.
5. On the first answer the pill reads **LIVE** and every read goes again.

On the console's own server, a Cloudflare Access sign-in that has ended is not silence. The pill reads **SIGN IN AGAIN** with a **Reload to sign in again** button, since no retry can sign in by itself.

### The live stream

The agents' figures arrive on a push stream. While a Fleet page (or the link dialog) is open on a server's environment, the page holds one stream for that environment, `GET /api/agents/stream?environment=`, shared by everything on the page that needs it.

- It is read with the session header, and with how long the page has been idle, like every call: a fetch and a stream reader, because an `EventSource` cannot send the header.
- Each `agents` event goes straight where the pages read the agents.
- The stream closes while the browser tab is hidden and opens again, caught up, when it shows.
- One that ends, fails, or sends nothing for a minute (the API sends a comment every 25 seconds) opens again after 1, 2, 4 … at most 30 seconds.
- Only while it is not connected do the pages ask every 2 seconds instead.

While a stream is open the agents send every 2 seconds; otherwise every 30.

## Fleet Command

Run › Servers › **Fleet**. Its title row names the project, the environment and the machine, and picks the time range (15m, 1h, 24h, 7d) for the figures, the lines, the CPU chart and the heartbeat bars.

- **Five live figures**: requests a second, p95 response and errors from the edge's request log, containers up, and open alerts.
- **The honeycomb**: every container, coloured by CPU, memory, or Restarts (hot when Docker restarted it). A cell opens its container.
- **The server card**: the machine with its RAM ring and CPU line. The card opens the server's page. It names its trouble ("worker near limit", "api-1 unhealthy", "worker stopped").
- **CPU over the range**, with each release drawn as a violet flag. On this Mac a flag is a local pipeline that passed.
- **Events**: alerts raised and ended, Docker's events (each container's last start), and on this Mac its local runs; on a server, its releases (from the agent's release folder), its nightly backups, and the parts that are not back after a restart, until they are.
- **Heartbeat bars** light only the minutes the console was checking.

A release's time comes from its release folder's own name (`YYYYMMDD-HHMMSS`, UTC), so a reboot does not move its event or its flag.

A container stopped on purpose (exited, not killed for memory; every part runs with `restart: unless-stopped`) is not trouble. On a server it is listed "kept stopped (old copy)" for data parts and "kept stopped" otherwise.

A phone shows the health orb, the environment switch, three figures and the machine's card.

### The Servers card on a server's environment

| State        | Meaning                                                                                                                          | Offers               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| **NO AGENT** | No agent is linked on the environment's server. The card says what starts once one sends                                         | **Link its agent**   |
| **WAITING**  | A linked server that has sent nothing. The environment's next deploy starts the agent (that deploy reads its key from Infisical) | **Open Live deploy** |
| **SILENT**   | In red: a server that has sent nothing for over 2 minutes                                                                        |                      |

Once an agent sends, the card reads "its agent · every 2 s". A server with no frame has nothing to open.

### Several servers

An environment may run on several servers, each with its own agent. Fleet Command then draws:

- a card a server, by name;
- the honeycomb grouped by server;
- **CPU by server**, a line a server in its own colour, named in the heading;
- the containers figure over all of them.

The Live map draws a box a server, placed as traffic flows: front ends, then the API, then data. A server's alert opens its own server's page.

## A server's page

On this Mac (`fleet?server=mac`):

- current CPU per core over the machine's CPU line. The cores are those of the machine the containers run on: Docker's, read from `/proc/stat` inside a running container;
- memory stacked by container (the three biggest, then the rest) against Docker's memory, drawn as a red limit line;
- network in and out;
- what fills the disk: Docker's images, volumes and build cache, the rest, and what is free.

Below them, the container table grouped by part (front ends, API and worker, data, tools): its ten-minute CPU line, memory against its limit, network, restarts, 30 health checks and how long it has run. A row opens the container. **Logs for all** opens Run › Logs and traffic › Live logs.

A server's page (`fleet?server=<name>`) also shows the release it runs and how long the server has been up. Its title's tags name the server's region (from DigitalOcean's droplet list, matched by the droplet's name), its system ("Ubuntu 24.04", from its agent) and Docker's major version. Under its figures sits the **Copies** panel.

The phone shows memory, CPU and the disk, and a **Containers** card for the list. On the phone's **Containers** list, each running container is a card with its live line and memory: swipe one left (or press ← on it) for **Logs** and **Restart**, or tap it for its page.

## A container's page

- **Pills**: its state, memory, restarts and a last stop by the memory limit.
- **Charts**: memory against its limit (the red line), CPU as a share of its cores (its cap, else Docker's), network and disk writes.
- **Processes**: the five busiest inside it.
- **Life**: 60 health checks, and when it started, stopped, was killed by memory, and its alerts.
- **Facts**: image, digest, start, caps, network and published ports, mounts, and how many settings, by name only. Values never leave the Mac helper.
- **Its log's last lines.**

A container without a memory limit is measured against the whole machine ("of 15,969 MB on this Mac · no limit", its red line marked "machine"). Docker's own "limit" for such a container is the machine's memory and is not shown as a limit.

| Button        | Opens                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------- |
| **Logs**      | Run › Logs and traffic › Live logs on the container                                                |
| **Traces**    | Watch › Performance › Traces                                                                       |
| **↻ Restart** | The restart dialog, which names the device's check and the machine ("Restart worker on this Mac?") |

The phone shows memory with its limit, CPU, restarts and 30 checks.

## Live map

Run › Servers › **Live map**. Every running container sits in its group's box (front ends, API and worker, data, tools). A flowing line joins two containers for each open connection between them, read from the containers' own TCP tables at every reading, so the lines show who calls whom at that moment. The visitors' line runs into the edge.

| View        | Writes on the map                                                                          |
| ----------- | ------------------------------------------------------------------------------------------ |
| **Traffic** | The open connections and each box's CPU, or its memory when it is near its limit, in amber |
| **Latency** | The edge's p95 and, when tracing is on, the traces' time per call                          |
| **Errors**  | The edge's error share                                                                     |

A box shows its vitals at the right (image, calls in, where it calls, CPU, memory, and the edge's errors) with **Open container** and **Open traces**.

The phone draws the honeycomb with its CPU, Memory and Restarts switch and names the tapped cell's figures; its name opens the container.

## Server agents

Run › Servers › **Server agents** lists a row a server: every linked agent with its environment, its state, its last frame (time, cores, containers) and its key (when it was linked; its private half lives in Infisical).

| State          | Meaning                                                |
| -------------- | ------------------------------------------------------ |
| **LIVE · 2 S** | Frames arrive (30 S while no one watches Fleet)        |
| **WAITING**    | Linked, with no frame                                  |
| **SILENT**     | No frame for 2 minutes                                 |
| **NOT LINKED** | A server environment's own server with no agent linked |

- Each server environment with no agent linked adds its own server, `saha-textile-<environment>`, as **NOT LINKED** with **Link**.
- A linked row has **Re-key** and **Revoke**.
- **+ Link a server** links one more on the environment on screen when it runs on a server, else on the first that does.
- Below the table: how an agent reaches the console, what it reads, and what each state means.

The phone draws a card a server: swipe a linked one left (or press ← on it) for **Re-key** and **Revoke**, tap one without an agent to link it, or a linked one to open its Fleet page.

Linking, re-keying and revoking are described in [The server agent](./server-agent.md#linking-an-agent).

## Watch mode

Fleet, the Live map and Live deploy carry a **Watch mode** switch: beside the time range on a desktop; under the environment switch on a phone, with "screen stays awake".

On, it keeps the device's screen awake while that screen is open, through the browser's screen wake lock. It ends when the screen is left, when the device locks or hides the page, or when the browser refuses or has no wake lock; the switch then reads off. Nothing is stored, so each visit starts with it off.

## Accepted warnings

A guideline warning the saved layout accepts in writing ([Layout and data moves](./layout-and-data-moves.md#accepted-warnings)) stays in sight. Fleet and the Live map read the environment's saved layout every minute, the same answer Run › Layout reads.

- A server with one carries an amber **ACCEPTED WARNING** pill whose hover names each warning and the day it was accepted.
- Fleet's events list "accepted in writing: no attached volume for mongo, redis and search" on that day, with an amber dot.
- On the Live map the pill sits on the box of the parts it names. Pressing it opens a side panel with the warning, when and why it was accepted, how it ends, and **Open Layout**.

A warning counts only while the layout still breaks the guideline, so the pill goes everywhere at once when it stops applying.

## Search actions

In a repository, on every environment, typing two letters or more in search (⌘K) offers actions before the screens:

- **Restart** a container on its server (**Restart worker on app-1**, or **on this Mac**). It asks the device check.
- Its **Logs** with errors only.
- **Open** its page.

A server whose agent has gone silent shows its rows dimmed, marked "agent silent", and they run nothing.

## Restarting a container

Restart works on every environment, from four places:

- the container page's **↻ Restart** (desktop and tablet);
- the phone's swipe row on **Containers**;
- an alert's page (**↻ Restart worker · Face ID**, or **· PIN**), for this Mac's stopped container and for any alert of a server that names a container;
- search (⌘K).

Every restart is recorded in the audit.

### On this Mac

After the device check, the Mac helper restarts the container (`POST /api/local/container/restart`).

### Restart a container on a server

Restart shows only once that server's own agent has sent a reading: the server named in the address, never another server's reading and never a guessed name.

1. Press **↻ Restart**. The sheet names the container and its server ("Restart worker-1 on app-1").
2. Read what the restart costs. A data service (the database, Redis, search) says plainly that the shop pauses while it restarts, with how long its last restart took once the server's agent has measured one ("The shop pauses while mongo restarts (about 12 s)."). This Mac gives no time. Any other container says requests to it fail for a few seconds meanwhile.
3. Pass the device check. The console starts the Deploy workflow's `restart` action on the environment's own branch.
4. The sheet shows **Waiting for you · APPROVAL** with the environment, the container and its server. The PIN boxes free themselves and take the keyboard (or Face ID is asked again, its request fetched ahead) whenever "Waiting for you" appears. Pass a second device check (**Approve**).
5. The sheet closes once the container is back, or shows the server's own words when it failed.

On the console's own server, the restart's start and its **Approve** each show what they change and wait their own 5 seconds before the device check.

How it runs:

- **The inputs.** `environment`, `server`, `container` (one copy, such as `worker-1`; a whole service, `worker`, restarts copy by copy) and `request`, the console's own id for this restart, which is in the run's name. The console follows and approves only that run.
- **Its own queue.** Restarts have their own concurrency group (`restart-<environment>`), so a restart waiting for approval never holds a deploy back or cancels one.
- **Approval.** The job, `Restart on <environment>`, waits for the environment's GitHub reviewer like a deploy. The approval names the run, the server, the container and the request id, and the console API approves only `deploy.yml`'s dispatched run that carries all of them.
- **Following.** The sheet follows one read at a time and stops for good when it closes. A read that fails is tried again, waiting longer each time; after five it says so, with a link to the run.
- **Reaching the server.** The job reaches the server as a deploy does: its Access tunnel and deploy key, from `/servers/<name>`.
- **On the server.** The deploy user accepts `restart <part>` only for a service of its live release. Running copies restart and stopped ones start, each ready before the next, so the API and the shop keep serving.
- **Refusals.** The server refuses a restart while a deploy, a move or another restart is changing it, while a release is being deployed there in waves, and while a restore has not finished.

A restart's GitHub deployment record is never taken for a release. Every start and approval is in Governance › Audit as `server-restart-started`, `server-restart-approved` or `server-restart-rejected`, with the server, the container and the request id.

## Routes

| Method | Path                                                                   | What it does                                                                                                                    |
| ------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/local/mac`, `/api/local/docker`                                  | The Mac's and Docker's figures. The `docker` reading carries each container's restarts, start, health and a last stop by memory |
| GET    | `/api/local/container`                                                 | One container's facts (setting names only) and its processes                                                                    |
| GET    | `/api/local/cores`, `/api/local/disk`                                  | Each core's busy share; what Docker keeps on the disk                                                                           |
| GET    | `/api/local/links`                                                     | Who calls whom among the running containers                                                                                     |
| GET    | `/api/local/history`, `/api/local/history/containers`                  | A figure's history; every container's lines at once, thinned for drawing                                                        |
| POST   | `/api/local/container/restart`                                         | Restarts one stack container after the device check                                                                             |
| GET    | `/api/agents?environment=`                                             | The enrolled agents with their latest frames                                                                                    |
| GET    | `/api/agents/stream?environment=`                                      | The same as server-sent events                                                                                                  |
| GET    | `/api/agents/history`, `/api/agents/history/containers`                | One server's or container's lines; every container's lines at once                                                              |
| GET    | `/api/agents/requests?environment=&server=&minutes=`                   | An environment's requests from its servers' edges, up to 7 days                                                                 |
| GET    | `/api/projects/:p/repos/:r/server-restart/:env?server=&part=&request=` | Follows a restart's run by its request id: `{ run }`, once GitHub lists it                                                      |
| POST   | `/api/projects/:p/repos/:r/server-restart/:env`                        | Starts the restart after the device check: `{ pin, server, part }`; answers `{ request }`; audited                              |
| POST   | `/api/projects/:p/repos/:r/server-restart/:env/review`                 | Approves or rejects the waiting restart: `{ pin, runId, approve, server, part, request }`; audited                              |

## Related pages

- [The server agent](./server-agent.md)
- [Alerts and push notifications](./alerts-and-push.md)
- [Logs, traces and monitoring](./logs-traces-and-monitoring.md)
- [Load balancing and scaling](./load-balancing-and-scaling.md)
