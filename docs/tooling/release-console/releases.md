---
title: Releases, approvals and rollback
description: How Ship › Release works in the Release Console; Live deploy on this computer and on a server, deploys in waves, deploying with blank values, approving a deploy, reading a failed release, the reachable check, rolling back and the release calendar.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-26'
search_keywords: release console release freeze warning sale event live deploy deploy.yml local pipeline approve reject rollback deploy an older version release tag waves allow blank may-deploy-blank reachable origin pulls what changed release calendar approvals ship page
source_of_truth:
    - apps/release-console/src/app/screens/server-deploy-screen.ts
    - apps/release-console/src/app/screens/local-screens.ts
    - apps/release-console/src/app/screens/deploy-waves.ts
    - apps/release-console/src/app/screens/changes-screen.ts
    - apps/release-console/src/app/shell/ship-cards.ts
    - apps/release-console/src/app/shared/freeze-warning.ts
    - apps/release-console-api/src/projects/server-deploy.controller.ts
    - apps/release-console-api/src/projects/freezes.ts
    - apps/release-console-api/src/servers/servers.controller.ts
    - apps/release-console-api/src/products/ship.ts
    - packages/release-console-contracts/src/server-deploy.ts
    - .github/workflows/deploy.yml
    - docker/production/required-secrets.txt
    - docker/production/bin/receive-release.sh
    - scripts/deploy/deploy-layout.sh
---

# Releases, approvals and rollback

The **Ship › Release** screens start a release, follow it, approve it and take it back. This page describes them for an environment on this computer and for one on a server. The pipeline itself, from a merge to production, is described in [Release pipeline](../../deployment/release-pipeline.md) and [Deploy and recovery](../../deployment/deploy-and-recovery.md).

## The Release screens

| Screen               | What it does                                                                                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Approvals**        | Deploys waiting for the operator, approving with the device check, and the history. "Since the last release" compares with the environment's newest release tag |
| **Live deploy**      | Starts and follows a deploy. Its tabs are the environments                                                                                                      |
| **Release steps**    | Each step of the release, and a failed step's name and message                                                                                                  |
| **What changed**     | What a promotion would carry from one environment's branch to the next                                                                                          |
| **Release impact**   | A local release's hour before against its hour after, from this computer's request log: requests, server errors (5xx) and the slowest minute's p95              |
| **Rollback**         | The two ways back to an earlier release                                                                                                                         |
| **Release calendar** | (Ship › Plan) The month's releases and freezes by environment                                                                                                   |

Live deploy follows where an environment runs. An environment on this computer runs `pnpm pipeline:local`. An environment on a server runs GitHub's `.github/workflows/deploy.yml`.

## Live deploy on this computer

The Local tab runs `pnpm pipeline:local` from the console.

- **What runs.** A full run, a run from a stage, or one stage only, started and stopped with the device check. One run at a time.
- **The branch.** A branch picker offers the environment's branch and can take another for this run only. Every run starts with a git pull of that branch: fetch, then fast-forward only. It never merges and never switches the folder's branch. A branch other than the checked-out one is checked in a clean copy of its last commit.
- **Following it.** The lane (each stage's state and time), the ring and the Systems panel follow the run's events live. The output shows events only or every line.
- **Stack controls.** They write the stack's files, start the stack, and stop or start the stack's own services.
- **Recent runs** are listed.

The Mac helper never starts the checks stage while a `pnpm dev` server of this checkout is running, because that stage rebuilds the apps under it. Stopping the stack never stops the search server that `pnpm dev` also uses.

## Live deploy on a server

### What the workflow does

`deploy.yml` runs these stages for the environment's GitHub environment (a name with "staging" deploys to `staging`, "production" to `production`, and one that says development to `development`):

1. It finds the commit's images in GHCR by its code fingerprint.
2. When they are missing, it runs CI, the production proof and the image publishing first. It never does so for production, which runs only images staging published.
3. It waits for approval on the GitHub environment.
4. It signs in to Infisical as that environment's deploy identity, then writes and checks the release folder.
5. It opens SSH through the Cloudflare tunnel with an Access service token and hands the folder to the server's deploy user, whose key can only run `docker/production/bin/receive-release.sh`.
6. That script signs in to GHCR with the job's token, runs `bin/deploy.sh` (pull by digest, data services, release steps, switch, health) and signs out.
7. The job ends with `/health/live` through Cloudflare, since the edge does not serve `/health/ready` from outside.

### Start a deploy

1. Open **Ship › Release › Live deploy** and pick the environment with the environment switch.
2. Read the set-up banner. It lists what the GitHub environment still lacks, by name.
3. Read the blank-values banner ([Deploying with blank values](#deploying-with-blank-values)).
4. Press Start and pass the device check. Production also asks for `production` to be typed.
5. Follow the lane: checks, production proof, images in GHCR, your approval, the release folder from Infisical, sign-in to the server, pull and release steps and switch, health through Cloudflare.
6. When the job waits, approve it with the device check, or reject it.

The console reads the run's jobs and steps every 5 seconds while it runs.

### The branch

| Environment          | Branch                                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Staging, production  | The environment's own branch, shown read-only (`staging` and `main` when none is set). It changes only in the wizard or Project settings › Repositories. The API refuses another branch for them |
| A development server | Its GitHub environment allows any branch. Its Live deploy tab has the branch picker, and the picked branch is used for that one run while its saved branch stays as set                          |

A development server also needs its own Infisical deploy identity and the release step's `development` tier.

### Deploys in waves

When the environment's layout places its parts on several servers ([Layout and data moves](./layout-and-data-moves.md)), the deploy runs server by server in waves, and Live deploy shows them (✓ done, ◐ under way, ○ to come, and a meter).

- While the deploy job runs, the waves come from its steps: `deploy.yml` runs each wave as its own step (`Wave 1 · data servers` to `Wave 4 · edges`, then `Every server goes live`).
- Once the job ends, each server's start and end come from `deploy-layout.sh`'s markers in the log.
- Each re-run attempt is read on its own. Once the job has ended nothing shows as under way.
- A one-server deploy shows no waves.
- A failed wave reads "✗ 3 · apps failed", or names its server when known.

A failed, hung or cancelled wave puts back every server the release changed, in reverse order: a final `Put back the servers this release changed` step runs on failure or cancel. If a server cannot be put back, the last line names it ("… could not be put back: use SSH."), and a second put-back retries it.

Each request to a server has a time limit:

| Request                                   | Limit      |
| ----------------------------------------- | ---------- |
| A deploy's requests                       | 30 minutes |
| A data move's backup or search rebuild    | 6 hours    |
| A data move's look at the copy's progress | 5 minutes  |
| A data move's other requests              | 30 minutes |
| A restart                                 | 15 minutes |

### Deploying with blank values

Opening a server's Live deploy tab reads its Infisical place at once, names only. A banner counts the blank values a release needs (`docker/production/required-secrets.txt`) that would stop the deploy, with **Allow all** and **Check again**.

Which of them a deploy may go ahead without is a positive list: the `may-deploy-blank` tag in that file. `MSG91_AUTH_KEY` and the three Spaces keys hold it, so any other required name can never be left blank by default.

- The Mac helper marks each `/api` row as required and tagged. The screen offers only blank, tagged names, and greys every other blank required value with its reason.
- The Spaces keys go together, because the API refuses a media store with only some of them. They are offered only when all three are blank, and are picked and put back as one.
- Payment keys never stop a deploy: the API starts without them and payments answer "not configured".
- Picked names show as chips inside the search box; ✕ puts a name back.
- Under the picker, **What runs** shows `deploy.yml`'s `allow_blank` input and the release step's `--allow-blank NAME` flags, and says what stays off (sign-in codes and texts for MSG91, photo uploads for Spaces).

The names are checked at every stage. `deploy.yml` checks each name against the same tag before it signs in to Infisical. The release step checks again and writes the names it really left blank to `allowed-blank.txt` and `RELEASE_ALLOWED_BLANK`. `deploy.sh` skips exactly those, and the API skips only the MSG91 and media-storage checks for them. The audit line lists the allowed names.

### Rotation in a deploy

Database, Redis and search values changed by Run › Controls › Secrets › Rotate wait for a deploy with rotation. Live deploy lists them under **Rotate secrets in this deploy** and its button becomes **Deploy and rotate**. See [Secrets and rotation](./secrets-and-rotation.md#rotate).

## Approving a deploy

Each GitHub environment holds a required reviewer, so the deploy job waits. The console approves or rejects the waiting job with the device check, from three places:

- **Live deploy**, in the lane;
- **Ship › Release › Approvals**;
- the phone's Ship page.

On the console's own server, **Approve** and **Reject** each show what they change and wait their own 5 seconds first ([Cloud changes in two steps](./console-on-its-own-server.md#cloud-changes-in-two-steps)).

### The phone's Ship page

The phone's **Ship** tab opens one page:

- **Waiting for you**: a deploy waiting for your approval, from the live release to the run's commit, its changes and whether the layout changed, with **Approve with** your device check.
- Each deploy under way, with its waves.
- **Roll back production**: it opens a sheet that asks for the environment's own name typed (whatever it is called, such as `prod`, as the API checks for every production rollback), then the device check, then starts the rollback Live deploy's **Roll back** starts. Its progress shows on the same page.

The list of Ship screens follows.

## When a release fails

When a run fails, Live deploy and Release steps read the failed job's log: a release step's name and message, the server's refusal, or its `FAILED:` line. A server where a restore has not finished refuses a deploy and a rollback, and says so.

### The reachable check

After every finished run the console checks the environment through Cloudflare:

- `/health/live` answers;
- each host's record points at this server and is proxied;
- the Full (strict) rule is in place;
- origin pulls are on for each host;
- the firewall holds Cloudflare's ranges.

A broken check is named, with **Turn origin pulls on again** and **Roll back**, each with the device check.

## Rollback

Ship › Release › Rollback has two ways back.

| Way                         | What it does                                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Roll back**               | Starts `deploy.yml` with `action=rollback`: the server swaps the previous release back in from images on its disk, passwords included                         |
| **Deploy an older version** | Runs the deploy on one release tag (`<environment>-<yyyymmdd-hhmmss>-<sha8>`, pushed after each healthy deploy). Each GitHub environment accepts its own tags |

Rolling back production asks for the environment's own name typed, whatever it is called (`prod`, for example), as the API checks.

After a leak, deploy forward instead: a rollback past a rotation brings the old values back.

### Release tags

The console reads one environment's release tags through GitHub's matching refs (`git/matching-refs/tags/<environment>-`). However many tags the other environments have, Live deploy, Run › Layout, Approvals, Rollback and APM's flags see all of the environment's own.

A restart's GitHub deployment record is never taken for a release: the release lists (Approvals › History, Rollback, the release calendar) leave restarts out.

## What changed

**Ship › Release › What changed** compares each environment's branch with the next one's on GitHub: the commits a promotion would carry, with database migrations and secret-name changes called out. It is read on opening and every 5 minutes.

## The release calendar

**Ship › Plan › Release calendar** on a desktop shows the month as day tiles, with the current day lit. The phone keeps the list. Each freeze holds one environment or every one, and each day lists its releases by environment from GitHub's deployments. Months and days are India's: a release made at 01:30 stands on the day that has just begun.

### A release freeze

**Add a freeze** takes a start and an end, each a day and a time picked in the console's calendar, the environment it holds (or every environment) and why. The start is today or later. "24:00" is the end of that day.

While a freeze is on, a release into the place it holds says so first, until when and why, for example "Production is frozen until Mon, 28 Dec 2026, 24:00: Sale event. You can still go on." The warning holds nothing back:

- **Live deploy** shows it above everything else, for an environment on this computer and for one on a server. It appears and goes by itself while the page is open, within half a minute.
- **Rollback**, **Pipelines** › Start a run and **Approvals** show it on their forms.
- On the console's own server, the table shown before a deploy, a rollback or an approval has a line for each freeze.

A freeze is on from its first minute up to its end, by the console's own clock in India's time. It is kept in the console it was added in: the console on the Mac and the one on its server do not know each other's freezes.

## Limitations

- Release impact compares releases made on this computer only. A server environment's release is not compared.
- Jobs the console starts on this computer live in the Mac helper, so Live deploy's Local tab needs the helper and is not available on the console's own server.

## Reference

### The Deploy workflow's inputs

| Input              | Values                                                                  | Meaning                                                                                  |
| ------------------ | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `environment`      | `staging`, `production`, `development`                                  | Where to deploy                                                                          |
| `action`           | `deploy`, `rollback`, `move`, `undo-move`, `remove-old-copy`, `restart` | What the run does. `deploy` is the default                                               |
| `allow_blank`      | Comma-separated names                                                   | Required `/api` values this deploy may run without; only names tagged `may-deploy-blank` |
| `rotate`           | `true`, `false`                                                         | Change the database, Redis and search secrets on the server to Infisical's               |
| `restart_database` | `true`, `false`                                                         | With `rotate`, restart MongoDB at once for a changed keyfile (about 20 s)                |
| `plan_only`        | `true`, `false`                                                         | Print the layout's plan and stop                                                         |
| `part`             | `mongo`, `redis`, `search`                                              | For `move`, `undo-move` and `remove-old-copy`, the data part                             |
| `server`           | A server's name                                                         | For `restart`, the server as the layout names it                                         |
| `container`        | A service or one copy                                                   | For `restart`, a service of the live release (`worker`) or one copy of it (`api-2`)      |
| `request`          | 12 hexadecimal characters                                               | For `restart`, the console's own id for it, in the run's name                            |

Deploys share the concurrency group `deploy-<environment>`; restarts have their own, `restart-<environment>`.

### Routes

| Method | Path                                                                | What it does                                                                                                                                                                                         |
| ------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/projects/:p/repos/:r/server-deploy/:env`                      | A server environment's deploy: its target and branch, what its GitHub environment lacks (variables and secrets by name), the newest `deploy.yml` run with its jobs and steps, and the runs before it |
| POST   | `/api/projects/:p/repos/:r/server-deploy/:env`                      | Starts `deploy.yml` on the target's branch after the device check (a rollback with `action: rollback`); audited                                                                                      |
| POST   | `/api/projects/:p/repos/:r/server-deploy/:env/review`               | Approves or rejects the deploy job waiting on its GitHub environment: `{ pin, runId, approve }`; audited                                                                                             |
| GET    | `/api/projects/:p/repos/:r/freezes/:env`                            | The release freezes that are on for the environment now: until when and why                                                                                                                          |
| GET    | `/api/projects/:p/repos/:r/releases`                                | What changed: each environment's branch compared with the next one's                                                                                                                                 |
| GET    | `/api/projects/:p/repos/:r/cloud/:slot/droplet-jobs/reachable/:env` | The reachable check, check by check                                                                                                                                                                  |
| POST   | `…/droplet-jobs/reachable/:env/fix`                                 | **Turn origin pulls on again**, after the device check                                                                                                                                               |
| GET    | `/api/local/jobs`, `/api/local/jobs/:id?after=`                     | Jobs run by the Mac helper, and one job's events                                                                                                                                                     |
| POST   | `/api/local/run/:action`                                            | Starts a local job after the device check: `pipeline` (with `from` or `only`), or a stack action                                                                                                     |
| POST   | `/api/local/jobs/:id/stop`                                          | Stops a local job after the device check                                                                                                                                                             |

On the console's own server, the two `server-deploy` POST routes need a confirm token in the `x-console-confirm` header.

## Related pages

- [Layout and data moves](./layout-and-data-moves.md)
- [Secrets and rotation](./secrets-and-rotation.md)
- [Servers](./servers.md)
- [Deploy and recovery](../../deployment/deploy-and-recovery.md)
- [Release steps](../../deployment/release-steps.md)
