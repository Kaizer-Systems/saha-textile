---
title: The server agent
description: The small read-only agent each server runs for the Release Console; what it reads and sends, how frames are signed and accepted, what it keeps while no console answers, how an agent is linked, re-keyed and revoked, its Access token, its settings and how deploys start it.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
search_keywords: release console server agent frames ed25519 websocket backlog link agent re-key revoke pin this agent's key fingerprint access service token AGENT_KEY slow queries clock scaler request figures edge log processes fleet_samples
source_of_truth:
    - apps/release-console-agent/src
    - apps/release-console-api/src/agents
    - apps/release-console/src/app/screens/agent-link.ts
    - apps/release-console/src/app/screens/agents-screen.ts
    - packages/release-console-contracts/src/agent.ts
    - packages/release-console-contracts/src/scaler.ts
    - docker/release-console-agent
    - scripts/release-console/agent-key.mjs
    - docker/production/README.md
---

# The server agent

Each server runs one small agent (`apps/release-console-agent`). It reads the machine and its containers and sends what it read to the Release Console as signed frames. Fleet, the Live map, alerts for servers, the request figures and the move watch all draw from those frames. This page is the agent's reference: what it may read, the frame, the link to the console, and how an agent is linked to a server.

## What the agent may do

The agent only reads and sends. It opens no port, takes no command, joins no stack network, and runs as `node` on a read-only file system with every capability dropped. Its image is `docker/release-console-agent/Dockerfile` and its Compose part `docker/release-console-agent/compose.yaml` (64 MB of memory, a quarter of a core).

### What it reads

| Source                                                       | What it takes                                                                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The host's `/proc`, mounted read-only                        | CPU per core, memory, network, load and uptime; each container's TCP table (`/proc/<pid>/net/tcp` and `tcp6`) for who calls whom; each container's processes |
| The host's cgroup tree, mounted read-only                    | Each container's own CPU, memory, limit and disk counters                                                                                                    |
| An empty volume of its own on Docker's data disk             | Only that disk's size and free space                                                                                                                         |
| The host's `/etc/os-release`, mounted read-only              | The system's name and version                                                                                                                                |
| The host's `/opt/saha-textile/status`, mounted read-only     | The nightly backup's last success and last failure, the parts that are not back after a restart (`last-boot-failed`), and the clock (`clock.json`)           |
| The host's `/opt/saha-textile/scaler/out`, mounted read-only | The scaler's `state.json`                                                                                                                                    |
| Docker's socket, read-only                                   | Six GET calls built into the agent and nothing else                                                                                                          |

The six Docker calls: the containers, one container's facts, one container's figures (`stats`, one shot), the volumes' sizes, Docker's version (`/version`), and one container's standard output. The last is asked only of the edge, for its request log, and of `mongo`, for MongoDB's own JSON log. Any other path is refused before it reaches the socket.

The system and Docker's version change only with an upgrade, so they are read at most every 10 minutes.

### Request figures

The agent reads the edge's (Nginx) JSON request log: the edge's standard output only, from where its last read ended, at most 20,000 lines a read. It keeps each request's service (shop, admin or API, from the host asked for), status and time, and sends request counts, p95 and the server-error share per frame, in all and per service. No address, path or visitor leaves the server.

When the edge's lines cannot be read as requests, the frame carries no figures and Fleet shows "—" with "no requests read yet", never a false zero.

### Processes

The agent lists each container's five busiest processes: its main process and its children, from the host's `/proc`. A process is matched by its start time, so a reused pid never borrows another's figures.

Command-line values after secret-looking names, passwords joined to `-p`, URL logins, secret query values, Authorization, Cookie and Bearer values, and words inside an `sh -c` script that look like any of these are hidden.

### Slow queries

From MongoDB's log the agent counts the "Slow query" lines (operations slower than MongoDB's `slowms`, 100 ms unless set otherwise), reading on from where its last read ended, only while `mongo` runs on that server. Only the count leaves the server: never the query, its collection or a value in it. The move watch reads these counts.

### The clock

From the host's `/opt/saha-textile/status/clock.json` (a timer on the server writes it every minute from chrony) the agent sends the clock's offset in milliseconds as `chronyc -c tracking` signs it (positive when slow), its stratum and leap status, and when it was read, as each frame's `clock`. When the file is not there or cannot be read, the frame carries `clockGap` instead (`missing` or `unreadable`). The tools server keeps the file in its own folder (`/opt/saha-textile-release-console/status`, `AGENT_STATUS_DIR`).

The console raises the **Server clock off** alert (rule `server-clock`) when the offset is past 500 ms either way, and when nobody can say what the clock is: a gap, no answer or no time server has to last 3 minutes, so that a restart of chrony is no alarm. Before a time server has answered, chrony gives an offset of 0, so an offset is only believed with a stratum of 1 to 15 and a leap status other than "Not synchronised".

| What the frame says                                          | The alert                                                  |
| ------------------------------------------------------------ | ---------------------------------------------------------- |
| An offset past 500 ms                                        | The clock is that much slow or fast                        |
| `clockGap`                                                   | The clock is not reported                                  |
| A `clock` with nulls                                         | chrony does not answer                                     |
| "Not synchronised", or a stratum outside 1 to 15             | The clock follows no time server                           |
| A `clock` read over 5 minutes ago                            | The clock's report has stopped                             |
| Neither `clock` nor `clockGap`: an agent too old to send one | None; the rule's line names the server as not reported yet |

### The scaler

Where the server runs the [scaler](../../deployment/server-scaler.md), the agent reads its state from `/opt/saha-textile/scaler/out/state.json` and adds three fields to each frame:

- the scaler's state in short: each part's mode, copies running and in traffic, and last decision; each copy's last health check, traffic state and share of the part's requests; the copies out of traffic and by whom; the scaler's alerts; the jobs waiting; and the servers' health watchers' views;
- the upstream p95 per part;
- the CPU pressure: the share of the last 10 seconds that tasks waited for a core, from the host's `/proc/pressure/cpu`.

The state counts only while it is at most 60 seconds old and no more than 5 seconds ahead of the agent's clock. With an older, unreadable or future-dated state the first two fields are null, as on a server without the scaler.

### Restart time

From Docker's own times in a container's facts, the agent measures how long its last restart took: from its stop (or its start, for a container made afresh) to its first passing health check after that start, or to its start when it has no health check. Docker keeps only a container's last five checks, so the agent keeps a measured time until the container starts again. The Restart dialog names it for a data service.

## The frame

One frame every 30 seconds, or every 2 seconds while someone has Fleet open. A frame carries:

- the machine, with its system and Docker's version;
- every container: name, Compose service, image, digest, the release it runs from (its Compose folder under `releases/`), state, health, restarts, start, a last stop by memory, its last restart time, CPU, memory and its limit, network and disk counters, and its five busiest processes;
- the links between containers;
- the edge's request figures;
- the scaler's three fields;
- where MongoDB runs, its slow-query count;
- the clock.

### Sending

The frame is signed with the server's own Ed25519 key and sent over one WebSocket the agent keeps open to `/api/agent/stream`, through Cloudflare Access with the agent's service token (`CF-Access-Client-Id` and `CF-Access-Client-Secret`).

| Event                                     | What happens                                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The console takes a frame                 | It answers with the frame's number and the pace: `{ "ack": n, "everyMs": 2000 \| 30000 }`                       |
| The console refuses a frame               | It answers with the reason                                                                                      |
| Someone opens Fleet                       | The console sends the faster pace at once                                                                       |
| Every 25 seconds                          | The console pings                                                                                               |
| The socket is silent for 75 seconds       | It is dropped, and the agent reconnects by itself (1 second, doubling to 60, with a random spread)              |
| 3 failed tries, or the upgrade is refused | The agent sends each frame by HTTPS `POST /api/agent/frames` instead and tries the socket again every 5 minutes |

### What the console takes

A frame signed by that server's pinned key, newer than the last frame it took from that server, and no more than 2 minutes ahead of the console's clock or 15 minutes behind it. Anything else is refused.

Everything the database keeps of a frame is saved in one step. A frame that could not be saved is not acknowledged, and is taken as new when the agent sends it again.

Saved frames (`backlog: true`, inside what is signed) are taken up to 7 days and 1 hour late. They only fill the history: no live view and no fresh alert. The rules still read them, so a restart days ago is not reported as having happened today.

### While no console answers

The agent keeps:

- every frame in memory (300 frames, 15 minutes);
- one signed frame every 30 seconds on its own volume (`saha_textile_release_console_agent_backlog`, the one place it may write), kept for 7 days in hourly files compressed once the hour ends, 256 MB at most;
- a small `taken` file that records how far a console got.

When a console answers again, the saved frames go first, oldest first, at most 32 waiting for an answer at a time, then the ones in memory. Frame numbers carry on after a restart.

A console that has handed its data over, or does not know this server, answers "not now" (503, or a socket closed with 1013) rather than refusing, so the agent keeps its frames.

## What the console does with frames

### What it keeps

| Kept             | For                 |
| ---------------- | ------------------- |
| Frames in memory | The last 10 minutes |
| 30-second points | 24 hours            |
| 5-minute points  | 30 days             |
| Hourly points    | 12 months           |

The points live in the console's database (`fleet_samples`). Byte counters are kept as rates per second. Request figures are kept the same way as per-second rates; every service gets a row in every frame, so a quiet service is averaged over all of them.

### Its rules

Watch › Problems › Alerts judges every frame ([Alerts and push notifications](./alerts-and-push.md#rules-for-servers)). An alert's subject is `<environment>/<server>` or `<environment>/<server>/<container>`.

### Live to the browser

`GET /api/agents/stream?environment=` sends the environment's agents as server-sent events: `event: agents` with the same answer as `GET /api/agents`, once on connecting and again after each frame from that environment, and a `: beat` comment every 25 seconds. Asking for the agents is what makes them send every 2 seconds.

## Linking an agent

An agent is linked from Fleet's **Link its agent**, or from **Link** and **+ Link a server** on Run › Servers › Server agents. Linking, re-keying and revoking each take the device check, on the Mac and on the console's own server alike, and each is recorded in the audit.

### Link a server

1. Open the link dialog. It shows the server's name (the environment's droplet, `saha-textile-<environment>`, which can be changed) and where its key goes.
2. Choose where the key goes (below).
3. Pass the device check.
4. Deploy the environment. The dialog says where the key went and that the environment's next deploy starts the agent, with **Open Live deploy**.
5. The dialog watches the environment's stream and turns green with the first frame's time, cores and containers, with **Open Fleet**.

A deploy brings the agent only in a release built after its key was saved, so nothing on the server can start it sooner.

| Where the key goes                     | What happens                                                                                                                                                                                                    |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Save it in Infisical** (recommended) | The Mac helper makes the key pair and saves the private half straight into the environment's Infisical project at `/servers/<server>/AGENT_KEY`. It is never shown, and the console keeps only the public half  |
| **Show it once**                       | The console makes the pair and shows the private half once in a field with **Copy**. **Done** and **Open Live deploy** wait until **I saved it in Infisical** is ticked, and closing the dialog forgets the key |

**Save it in Infisical** is dimmed, with the reason, when it cannot be done here: the console runs on its own server, where it says "On the Mac only" (unless `CONSOLE_INFISICAL_WRITES=servers`); the Mac helper is not set up or not answering; or the environment does not read its secrets from Infisical. **Show it once** is then chosen.

### Re-key and revoke

- **Re-key** opens the same dialog titled with the server's name (_New key for app-1_), the name fixed. The old key stops working at once.
- **Revoke** asks the device check. Its key stops working at once and its open alerts end. Its figures stay until they age out.

### Linking while the Mac reads Fleet from the server

When the Mac reads Fleet from the console on its server (`CONSOLE_FLEET_*`), the Mac makes the key and the server's console pins it.

1. **Link a server** on the Mac makes the Ed25519 key pair and saves its private half in Infisical `/servers/<server>/AGENT_KEY` through the Mac helper (`POST /api/agents/link-for-server`).
2. The Mac offers only the public half to the console on the server (`POST /api/agents/pin-offers`, with the Mac's Fleet service token).
3. The Mac opens that console's **Pin this agent's key** at `/p/<project>/r/<repository>/agents#pin=<offer>`. The fragment carries a one-time offer id (48 hexadecimal characters), and the page removes it from the address once read.
4. The dialog shows the key's fingerprint (OpenSSH's `SHA256:` form), the same as on the Mac, labels where the key was made and saved as "said by the Mac", and says plainly when pinning replaces a live agent's key.
5. Pass the device check to pin it. **Refuse** ends the offer.

| Rule              | Detail                                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------- |
| The fingerprint   | The Mac computes it itself and refuses an answer with another fingerprint                           |
| An offer's scope  | Bound to its project, repository and environment; refused from another repository's page; used once |
| An offer's life   | 15 minutes. At 20 waiting offers the oldest ends                                                    |
| Where offers live | In memory, so a restart forgets them and the Mac links again                                        |
| The private key   | Never leaves the Mac and Infisical                                                                  |

A Mac that reads Fleet from the console on its server is refused `POST /api/agents` and `POST /api/agents/revoke` (409): it links a server as above, and revokes in that console. The tools server (`saha-textile-tools`) is linked the same way, its key in `saha-textile-tools · prod`.

## Running the agent

### Deploys start it

Once the environment's Infisical project holds the agent's settings, every deploy carries the agent's Compose part and settings and starts or updates it after the release is live. A rollback does the same for the release it returns to.

| Infisical name                                         | Where                                     |
| ------------------------------------------------------ | ----------------------------------------- |
| `AGENT_KEY`                                            | `/servers/saha-textile-<environment>`     |
| `AGENT_ACCESS_CLIENT_ID`, `AGENT_ACCESS_CLIENT_SECRET` | Beside it: that server's own Access token |
| `AGENT_CONSOLE_URL`                                    | `/release-console-agent`                  |

A release without the key stops an agent still running. The agent never fails a deploy: a problem is a warning line that names the setting. `docker/production/README.md`, "The server agent", has the details.

### Its settings

On the server, `env/agent.env` beside the Compose part (never in git) holds the agent's settings.

| Setting                                          | Meaning                                                                       |
| ------------------------------------------------ | ----------------------------------------------------------------------------- |
| `CONSOLE_URL`                                    | The console's address: https; plain http only to the same machine, for a test |
| `AGENT_SERVER`                                   | The server's name                                                             |
| `AGENT_ENVIRONMENT`                              | The environment it reports as                                                 |
| `AGENT_KEY`                                      | The server's private key                                                      |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | The agent's Access service token                                              |

Started by hand:

```bash
DOCKER_GID=$(stat -c %g /var/run/docker.sock) docker compose -f compose.yaml up -d
```

`DOCKER_GID` lets the agent into the socket's group only.

### The agent's Access token

Create gives each server's agent its own Access service token, named for its project, environment and droplet (for example "saha-textile · staging · saha-textile-staging-db-1 agent"), so one environment's server never touches another's.

Create's **Agent access** step:

1. makes the token;
2. saves it in `/servers/<server>`;
3. adds it to the "Saha Textile Release Console agents" application (`console.sahatextile.com/api/agent`, service tokens only, hidden from the App Launcher, with the seal logo);
4. only then deletes that server's old token.

If the save fails, the fresh token is taken back and the old one keeps working. Changes to that application run one at a time and are read back. The step makes the application the first time and saves its AUD tag in `/tools` as `CONSOLE_ACCESS_AGENT_AUD`.

Destroying a server deletes its own agent token. Every token made or deleted and every change to the application is in the audit.

### The tools server's agent

The console's own server runs an agent too. It reports as the environment `tools`, which is no repository's environment ([The console on its own server](./console-on-its-own-server.md#the-tools-servers-agent)).

## Routes

| Method | Path                                                 | What it does                                                                                                                                                                                                            | Needs                                    |
| ------ | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| —      | `/api/agent/stream` (WebSocket)                      | The agent's frames                                                                                                                                                                                                      | The agent's Access token; a signed frame |
| POST   | `/api/agent/frames`                                  | One frame by HTTPS                                                                                                                                                                                                      | The same                                 |
| GET    | `/api/agents?environment=`                           | The enrolled agents with their latest frames                                                                                                                                                                            | Session, or the Mac's Fleet token        |
| GET    | `/api/agents/stream?environment=`                    | The same as server-sent events                                                                                                                                                                                          | Session                                  |
| GET    | `/api/agents/history`                                | One server's (`server`) or container's (`container:<name>`) lines                                                                                                                                                       | Session, or the Mac's Fleet token        |
| GET    | `/api/agents/history/containers`                     | Every container's lines at once, thinned for drawing                                                                                                                                                                    | Session, or the Mac's Fleet token        |
| GET    | `/api/agents/requests?environment=&server=&minutes=` | An environment's requests from its servers' edges, up to 7 days, in the shape of `GET /api/local/requests`                                                                                                              | Session, or the Mac's Fleet token        |
| POST   | `/api/agents`                                        | Links or re-keys: the environment, the server, the device check and `keyTo` (`infisical`, with the open repository's `projectId` and `repositoryId`, answers `savedIn` and no key; `show` answers the private key once) | Session and the check                    |
| POST   | `/api/agents/revoke`                                 | Revokes: the environment, the server and the device check                                                                                                                                                               | Session and the check                    |
| POST   | `/api/agents/link-for-server`                        | On the Mac that reads Fleet from the server: makes the key pair, saves its private half, offers the public half and answers the pin link with the fingerprint                                                           | Session and the check                    |
| POST   | `/api/agents/pin-offers`                             | An agent key's public half offered by the Mac; answers the offer id, the fingerprint and when it ends                                                                                                                   | Session, or the Mac's Fleet token        |
| GET    | `/api/agents/pin-offers/:id`                         | The offer as **Pin this agent's key** shows it: the fingerprint, never the key                                                                                                                                          | Session                                  |
| GET    | `/api/agents/pin-offers/:id/state`                   | Where the offer stands                                                                                                                                                                                                  | Session, or the Mac's Fleet token        |
| POST   | `/api/agents/pin-offers/:id/pin`                     | Pins the key: `{ pin, projectId, repositoryId }`, from the repository it was offered for only                                                                                                                           | Session and the check                    |
| POST   | `/api/agents/pin-offers/:id/refuse`                  | Refuses the offer                                                                                                                                                                                                       | Session                                  |

Each link, revoke, offer, pin and refusal is audited.

## Limitations

- An agent reads one server. An environment on several servers needs an agent on each.
- A container's mounts, ports and settings are not read on a server.
- Traces are read on this Mac only.

## Related pages

- [Fleet](./fleet.md)
- [Alerts and push notifications](./alerts-and-push.md)
- [Layout and data moves](./layout-and-data-moves.md)
- [Server scaler](../../deployment/server-scaler.md)
