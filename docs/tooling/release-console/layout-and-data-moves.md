---
title: Layout and data moves
description: Run › Layout in the Release Console; which server runs which parts, the guideline checks, accepted warnings, saving a layout, moving the database, Redis or search to another server, the 30-minute watch after a move, and the notice the shop admin shows while jobs are paused.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
search_keywords: release console layout servers plan firewall guideline checks accepted warning save layout plan only move a part mongo redis search move watch put back undo move remove old copy background jobs paused layout check
source_of_truth:
    - apps/release-console/src/app/screens/layout-screen.ts
    - apps/release-console/src/app/screens/layout-dialogs.ts
    - apps/release-console/src/app/screens/layout-model.ts
    - apps/release-console-api/src/layouts
    - apps/release-console-api/src/shop-ops/jobs-paused.ts
    - apps/api/src/ops/jobs-paused.controller.ts
    - packages/release-console-contracts/src/layout.ts
    - packages/release-console-contracts/src/layout-screen.ts
    - packages/release-console-contracts/src/layout-watch.ts
    - scripts/release-console/layout-screen.mjs
    - scripts/deploy/layout
    - scripts/deploy/move-part.sh
    - scripts/deploy/layout-check.mjs
    - docker/production/layouts/README.md
    - .github/workflows/deploy.yml
---

# Layout and data moves

A **layout** says which server runs which parts of one environment. **Run › Layout** shows it, checks a changed layout against the guidelines, saves it as a pull request, and moves the database, Redis or search from one server to another. The layout file's own format is described in `docker/production/layouts/README.md` and in [Compose and Kubernetes](../../deployment/compose-and-kubernetes.md#layouts-one-server-or-several).

## Where a layout comes from

The screen reads `docker/production/layouts/<environment>.yaml` on the environment's branch. Without a file, every part runs on one server: two copies each of the shop and the API where its memory holds them (production on 8 GB), one of each on 4 GB (staging).

The console plans a layout with the deploy's own code (`scripts/deploy/layout/`, loaded in the API's process from `CONSOLE_LAYOUT_CODE`, which the console's image carries). The screen, the pull request's **Layouts** check and the deploy therefore use the same words, on the Mac and on the console's own server alike. Rebuild the console's image after a change to those files.

Names go to git; addresses stay in Infisical. The line under the title names the layout file and the day it was saved or, while a part moves, what moves ("mongo moves to db-1 in this release").

## The tabs

| Tab          | Shows                                                                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Servers**  | A card per server: region, memory, volume, private address (from DigitalOcean, shown only in the console) and CPU, RAM and data sizes from its agent |
| **Plan**     | What this release changes, the guideline checks and the links between servers                                                                        |
| **Firewall** | Each server's Cloud Firewall                                                                                                                         |

## Guideline checks

A layout whose copies don't fit in a server's memory is refused before any check. The plan then says what that server has room for and which size holds what is asked for ("On 4 GB there is room for one shop, one API and one worker; what is asked for needs a server of 8 GB"). A scaling maximum is counted as if it ran.

The plan runs every check. A **stop** refuses the layout. A **warning** lets it through only when it is accepted in writing.

| Check                  | Level   | Found when                                                                                                                                                            |
| ---------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `part-twice`           | Stop    | A part that runs once is placed on several servers                                                                                                                    |
| `part-missing`         | Stop    | A part is not placed on any server                                                                                                                                    |
| `server-folder`        | Stop    | A server has no `/servers/<name>` folder in Infisical                                                                                                                 |
| `server-address`       | Stop    | A server has no `PRIVATE_IP` in its folder                                                                                                                            |
| `server-unreachable`   | Stop    | A server cannot be reached                                                                                                                                            |
| `data-move`            | Stop    | A data part runs on one server and the layout puts it on another: it is moved first, with the Deploy workflow's `move`                                                |
| `move-disk`            | Stop    | The target server has less free disk than 1.5 × the part's data                                                                                                       |
| `volume-change`        | Stop    | A server would gain or lose its volume while it keeps a data part                                                                                                     |
| `mongo-members`        | Stop    | The servers that run mongo and `copies.mongo` differ; `neverLeads` is set where it cannot hold; fewer than two members can lead; or none of the running members stays |
| `mongo-ports`          | Stop    | A kept database member would move to another port                                                                                                                     |
| `search-copies`        | Stop    | The servers that run search and `copies.search` differ                                                                                                                |
| `redis-copies`         | Stop    | The servers that run Redis and `copies.redis` differ, or Redis standbys are asked for on fewer than three servers                                                     |
| `acceptance-ended`     | Stop    | The file accepts a warning the plan does not find any more: the acceptance is removed from the file                                                                   |
| `api-db-same-region`   | Warning | An app part and a data part it uses would be in different regions                                                                                                     |
| `shop-api-same-region` | Warning | The shop and the API would be in different regions                                                                                                                    |
| `console-with-shop`    | Warning | In production, the console runs on a server beside the shop's parts                                                                                                   |
| `server-memory`        | Warning | A server's parts used more memory at peak last week than the server has                                                                                               |
| `copies-one`           | Warning | One copy of the API or the shop instead of two                                                                                                                        |
| `data-volume`          | Warning | A data part would sit on a server with no attached volume                                                                                                             |

### Accepted warnings

A warning is accepted with a reason, a tick and the device check. The file records it by its check and its exact words, with today in India as its date, also in the lines the plan offers to paste.

- Each server a warning was accepted for carries an amber chip on its card and the line "Accepted in writing on" the day, what the layout leaves as it is, the reason, and how it ends ("It ends on its own once a volume is attached.").
- A warning counts only while the plan of the branch's layout still finds it. The chip goes once the layout meets the guideline, and a warning that comes back must be accepted again.
- Fleet and the Live map show the same warnings ([Fleet](./fleet.md#accepted-warnings)).
- On Mondays from 09:00 the accepted warnings still open are pushed once.

## Change a layout

1. On **Servers**, drag an app part's chip onto another server. On a phone, tap it and choose **Move to…**.
2. Read **Plan**. A drop that would stop the plan is refused with the check's own words.
3. Accept each warning in writing.
4. Press **Save layout** and pass the device check.

Rules for dragging:

- The shop, admin, API and worker may run on several servers, each with its own copies. A chip leaves only the server it was picked up from; one more server for a part is no move.
- Every server keeps everything else it says: its volume, `neverLeads`.
- The database, Redis and search move only with **Move a part…**.

### What Save layout does

**Save layout** needs a plan that does not stop, with every warning accepted. It:

1. writes back every part's `copies:` and the file's `scaling:` block as it read them;
2. saves each added server's names in Infisical `/servers/<name>`;
3. opens the layout's pull request;
4. adds the Cloud Firewall allowances the layout needs, at once.

It never deploys and never closes anything. Its audit line records every accepted warning: the check, its words, who, when and why.

Once that layout's deploy has finished on every server, the console sets each layout firewall to exactly the layout's rules and points any moved public name at its server, editing the record in place so the name always has one. It then pushes the result once: the old allowances removed (info), or the change that failed (warning).

This last part is written down before the pull request opens, so a console that stops in between still does it. It is dropped when GitHub refuses the pull request. A newer save of the same environment's layout takes the place of an older one still waiting, once GitHub has the new pull request. A layout not deployed within 30 days is let go, and the allowances Save added stay.

**Plan only** runs the Deploy workflow's plan and stops. Its button is off while the plan is being asked for.

### A server the layout adds

A server the layout names without a droplet is created from **Create this server** ([Servers](./servers.md#one-of-a-layouts-servers)). Its keys (`SSH_HOST`, `SSH_KNOWN_HOSTS`, `DEPLOY_SSH_KEY`, `PRIVATE_IP`) go to Infisical `/servers/<name>`.

### On the console's own server

- Moving parts between servers that already exist saves from there with the device check. Save layout is a cloud change: its dialog lists the parts that move, each droplet's tag and each firewall's added allowances, and waits 5 seconds ([Cloud changes in two steps](./console-on-its-own-server.md#cloud-changes-in-two-steps)).
- An added server's SSH keys are made only on the Mac.
- Without `CONSOLE_INFISICAL_WRITES=servers`, its four names in Infisical are saved on the Mac too, and the screen marks such servers **On the Mac only** before anything is pressed.

## Moving a data part

The database, Redis and search move with **Move a part…**, which starts the Deploy workflow's `move` action at once or at Redis's quietest hour of the past week, named in India's time.

- One move runs at a time, whatever its part. A Redis move waiting for its quiet hour does not start while another runs.
- One Redis move waits per environment. Asking for the same one again changes nothing; another hour or server takes its place. At its hour it is started once, even when the console restarts around that time. A console that is off for more than an hour past it records the move as missed.
- **Move a part…** greys a server that already runs the part on another version ("runs X, this branch Y").

### The steps

The workflow runs one step per stage of `scripts/deploy/move-part.sh --step`, so GitHub lists them live and the move card follows them stage by stage, with the shop's state from the agents.

| Step                | What it does                                                                                                                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Move · Check**    | Both servers answer, the target has room for 1.5 × the data, and both run the same version                                                                                                                                                                               |
| **Move · Back up**  | The old server's nightly backup, run at once                                                                                                                                                                                                                             |
| **Move · Copy**     | MongoDB: a second member on the target server copies everything live. Redis: the target follows the old one. Search: nothing to copy; the index is built from the database after the switch                                                                              |
| **Move · Verify**   | MongoDB: the same documents and indexes on both. Redis: the target has caught up with the old one. Search: the target passes its own health check within `MOVE_READY_SECONDS` (600 by default)                                                                           |
| **Move · Switch**   | The part's name points at the target server and the apps reconnect. For Redis, jobs and writes pause, the target takes over once both servers show the same last write, their keys are compared, and jobs resume. A server that does not answer never counts as agreeing |
| **Move · Watch**    | 30 minutes ([The 30-minute watch](#the-30-minute-watch))                                                                                                                                                                                                                 |
| **Move · Keep**     | The old copy is stopped and kept, with its data, for 7 days                                                                                                                                                                                                              |
| **Move · Put back** | Runs only after a failed step or a cancel                                                                                                                                                                                                                                |

The stages share the run's work folder: the check records the two servers in `move.state`, and each stage records how far the move has come.

### What the shop does meanwhile

The card's line under the move gives the shop's and checkout's state from the agents, then what the part does meanwhile:

| Part     | During the move                                                    |
| -------- | ------------------------------------------------------------------ |
| Database | Keeps running, with a few seconds at the hand-over                 |
| Redis    | Runs background jobs until the switch; about a minute without them |
| Search   | Reads "degraded" until the rebuilt index is ready                  |

### Stopping, undoing and putting back

| Button                    | When                                 | What it does                                                                                      |
| ------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| **Stop and put back**     | Until the switch begins              | Cancels the run. The run's Put back step removes the target's copy                                |
| **Undo move**             | From the switch on, during the watch | Cancels the run. Its Put back step puts the part back on the old server                           |
| **Undo move · PIN**       | Once the old copy is kept            | Starts the Deploy workflow's `undo-move`, which starts the kept old copy and points the name back |
| **Remove old copy · PIN** | From day 7                           | Starts `remove-old-copy`                                                                          |

How **Put back** works:

- Before the switch it removes the target's copy, and the old copy goes on serving. A stage that fails before the switch removes what it started.
- From the switch on, it first checks that the old server has taken the part over and that the part's name points there (the MongoDB primary, the Redis master, or search answering). Only then does it stop the target's copy. Otherwise that copy keeps running and the step fails, saying why and what to check over SSH.
- A put back that was stopped resumes where it left off, so a Redis copy that has taken over is never made to follow again. One that never took over is not followed: the old server is still the master and holds every write.
- A copy that is not kept is stopped without the 7-day "kept" marker, and Keep clears an old marker on the target server, so **Undo move** can never start a copy from a stale one.
- Once a move's Keep step has begun, nothing puts it back. If Keep is cut short, the Put back step finishes Keep instead, or names what is left to do over SSH. **Undo move** then starts the kept old copy.

### The 30-minute watch

Once the switch has finished, the console sets four lines each minute, since the switch against the hour before it. The hour before ends where the switch began, so a search rebuild is not part of it.

| Line                           | Source                                                                                                                                                  | Floor | Judged from                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | -------------------------------------- |
| **Errors (5xx)**               | The edges' server-error share from the agents' figures. It counts from 30 seconds after the watch began, so the switch's own link restarts are left out | 1%    | 200 requests since the switch          |
| **Slow queries (over 100 ms)** | MongoDB's own log as the data servers' agents count it, every server's readings added up per 30 seconds                                                 | 10    | —                                      |
| **Job failures**               | The shop's queues: the console reads the shop API's `/ops/jobs` every minute and keeps the readings 3 hours                                             | 5%    | 20 finished jobs in the counted queues |
| **Jobs waiting**               | The same reads                                                                                                                                          | 100   | Minute 5 after a Redis switch          |

Each line is the same, higher or worse. **Worse** is at least twice the hour before and over its floor.

- A line with no figure on either side shows "—" and has no verdict.
- Below its minimum a line shows its figures with "too few to judge" and can never put a move back.
- Job failures count only the queues that keep their finished jobs long enough for the minute's readings (media keeps a day's, up to 2,000). A queue that drops them sooner (documents, a minute), whose completed count fell, or that is full, is left out, and the row's hover names what is counted. Worse is called there only when the counts prove it, else "higher". With no queue left, the line shows "—" and is never worse.

**A line found worse puts the move back on its own.** The console cancels the run, its Put back step puts the part back on the old server, the audit records it, and every device is pushed "Staging · move put back" (critical; "put back failed" when it cannot).

The watch never stops a run in its last minute: a line found worse as the move is kept pushes "move kept, watch found it worse", so **Undo move** can be used.

Every move run that has not completed is watched on its own. The watch keeps its readings and each move's latest verdict in the console's database, so a restart forgets neither.

## Background jobs paused

While a Redis move holds the worker's queues (its switch, and Redis going back), the shop admin shows a banner.

1. The console puts up a notice on the environment's operations address: `PUT /ops/jobs-paused` with whole seconds from 10 to 3600, using the same `CONSOLE_OPS_TOKEN_*` key as Job queues and Messages.
2. Each notice lasts 2 minutes. The console puts it up again every minute until the jobs are running again. A notice the shop refused is tried again.
3. It takes the notice down when the queues resume (`DELETE /ops/jobs-paused`).

Every admin page then opens with the admin's own warning alert, "Background jobs paused for about a minute. The server that runs them is being moved. …", in English or বাংলা, until the notice is taken down or its until time passes, whichever comes first. A lost clear therefore never leaves the banner up for more than 2 minutes.

| Where        | Detail                                                                                                                                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The shop API | Keeps the notice in MongoDB (the `ops.jobsPaused` site setting, so every API container answers alike) and in its memory, read again at most every 5 seconds. Never in Redis, which is what moves                     |
| The admin    | Asks `GET /admin/jobs-paused` every 20 seconds, and every 10 while the jobs are paused. A tab in the background asks when it returns                                                                                 |
| The console  | `shopJobsPaused` (`apps/release-console-api/src/shop-ops/jobs-paused.ts`) answers ok, not connected (no key, no `api…` domain, this computer, or a 404: no `OPS_TOKEN` or an older API) or an error. It never throws |

## The Layouts check

The pull request's **Layouts** check plans every layout file and runs `nginx -t` on every server's link settings in the pinned image.

| Command                                                         | What it does                               |
| --------------------------------------------------------------- | ------------------------------------------ |
| `pnpm layout:plan`                                              | Prints one layout's plan                   |
| `pnpm layout:check -- plans`                                    | Plans every layout file                    |
| `pnpm layout:check -- links`                                    | Checks every server's link settings        |
| `pnpm layout:first-boot -- <environment> <server> --out <file>` | Writes one layout server's first-boot file |

## Routes

All sit under `/api/projects/:p/repos/:r/layout/:env`.

| Method | Path                   | What it does                                          |
| ------ | ---------------------- | ----------------------------------------------------- |
| GET    | (the base path)        | The layout, its plan, the moves and the move watch    |
| POST   | `/plan`                | Plans a rearranged layout without saving it           |
| POST   | `/save`                | **Save layout**, after the device check               |
| POST   | `/server/:server/keys` | Makes an added layout server's keys (on the Mac only) |
| POST   | `/plan-only`           | **Plan only**: starts the Deploy workflow's plan      |
| POST   | `/move`                | **Move a part…**, after the device check              |
| POST   | `/stop`                | **Stop and put back**, after the device check         |
| POST   | `/undo`                | **Undo move**, after the device check                 |
| POST   | `/remove-old`          | **Remove old copy**, after the device check           |

On the console's own server, Save layout, a move's start, Undo move and Remove old copy are cloud changes and wait 5 seconds. **Stop and put back** and the watch's own put back are brakes and never wait.

## Related pages

- [Load balancing and scaling](./load-balancing-and-scaling.md)
- [Servers](./servers.md)
- [Fleet](./fleet.md)
- [Compose and Kubernetes](../../deployment/compose-and-kubernetes.md)
