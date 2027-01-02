---
title: Operations overview
description: Available operational tools, background jobs and the runbooks that cover them.
status: implemented
audience: [operator, backend]
last_verified: '2027-01-02'
source_of_truth:
    - docker/mongo/docker-compose.yml
    - scripts/mongo-up.sh
    - apps/api/package.json
    - apps/api/src/release-steps.ts
    - apps/api/src/worker.ts
    - apps/api/src/worker/media-worker.ts
    - apps/api/src/worker/worker-health.ts
    - apps/api/src/worker/timed-jobs.ts
    - apps/api/src/ops/ops-token.guard.ts
    - apps/api/src/ops/ops.controller.ts
    - packages/adapters-queue-bullmq/src/bullmq-media-queue.ts
    - packages/adapters-queue-bullmq/src/bullmq-document-queue.ts
    - docker/production/README.md
---

# Operations overview

This section is for the people who keep the platform running: it covers the settings and secrets every part reads, backups and restores, and the day-to-day tools. This page lists the operational tools and the background jobs, and says where each runbook lives.

## Pages in this section

| Page                                                               | What it answers                                                                                                      |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| [Secrets and configuration](/operations/secrets-and-configuration) | Where every setting comes from in each way the shop runs, and how a setting is checked, generated, rotated and added |
| [Environment variables](/operations/environment-variables)         | What each setting is for, who reads it, and whether a deploy may run without it                                      |
| [Backups and restore](/operations/backups-and-restore)             | What each store holds, how it is backed up, and how it is brought back                                               |

## Available operations

| Area                | Tool                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local MongoDB       | `pnpm mongo:up`, `mongo:status`, `mongo:down`, `mongo:wipe`. See [local development](../getting-started/local-development#local-mongodb-docker-replica-set)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Local stack         | `pnpm stack:up`, `stack:status`, `stack:logs`, `stack:down`. See [Deployment overview](/deployment/overview)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Health              | `/health/live` and `/health/ready`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| First administrator | `pnpm --filter @saha-textile/api bootstrap:first-admin -- --email <address>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Release steps       | `pnpm local:refresh` runs every release step in one pass, from system roles and database indexes to the search index; deploys run the same steps. See [Release steps](/deployment/release-steps)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| System roles        | `pnpm --filter @saha-textile/adapters-db-mongo seed:system-roles`. Run this after adding a permission, or run `pnpm local:refresh`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Database indexes    | `pnpm mongo:reconcile-indexes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Secrets             | `pnpm secrets:status`, `secrets:pull`, `secrets:release`, `secrets:rotate`, `secrets:generate`. See [Local development](/getting-started/local-development#api-environment-file)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Servers and deploys | The Release Console and the `deploy.yml` workflow. See [Release Console](/tooling/release-console) and [Deploy and recovery](/deployment/deploy-and-recovery)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Server counts       | `GET /ops/jobs`, `/ops/messages`, `/ops/sale-events`, `/ops/timed-jobs` and `/ops/switches`: read-only counts and statuses, at most 60 requests a minute for each server or address, counted across every API copy. The Release Console reads them, except the sale events, and sets its `/ops/jobs-paused` notice, with its own key (`OPS_CONSOLE_TOKEN`). The locks, watcher reports, shared certificate and sale events that the servers use (`/ops/locks`, `/ops/watch`, `/ops/certificates`, `/ops/sale-events`) take the servers' key (`OPS_TOKEN`) and answer on the private network only: the edge answers 404 for them. A route is off while no key that opens it is set |
| Search index        | `pnpm --filter @saha-textile/api search:rebuild` rebuilds this version's index. Safe to repeat. Product changes reach search on their own through the change queue; see [Search index](../backend/search-index.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Background jobs

The worker runs from the API image (`node dist/worker.js`; `pnpm --filter @saha-textile/api worker:dev` locally), as any number of copies. It works three queues on Redis: photo processing together with the scheduled jobs, the PDFs of business documents, and the long documents in a queue of their own. Gift cards set to go at a chosen moment wait in a fourth queue, which the API copies work. Files that are brought in need no queue: what is left of them to do stands in MongoDB. Each scheduled run takes its own lease in MongoDB first, so two copies never run the same job at the same time.

| To find                                                                              | Read                                                                                                         |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Every scheduled job of the worker, with its time and what it does                    | [Composition root and adapters](/backend/composition-and-adapters#background-worker)                         |
| The timed jobs the API copies run themselves, with their times                       | [Many copies of the API](/backend/many-copies#timed-jobs-in-the-api)                                         |
| The queues, job keys, leases, the Redis safety net, the health answers and the drain | [Queues and the worker](/backend/queues-and-worker)                                                          |
| Retries, how long finished jobs are kept, and the media clean-up jobs                | [Media pipeline](/backend/media-pipeline)                                                                    |
| Which copy ran each schedule, and the queue counts                                   | **Run › Data › Schedules** in the Release Console; see [Shop screens](/tooling/release-console/shop-screens) |
| The worker's settings, such as `MEDIA_WORKER_CONCURRENCY` and `MEDIA_GC_LIVE`        | [Environment variables](/operations/environment-variables)                                                   |

## Configuration

Secrets reach only the containers that need them, and Angular applications receive a public `config.json`. See [Deployment overview](/deployment/overview#runtime-configuration-and-secrets-model).

## Runbooks

| Procedure                      | Where                                                                        |
| ------------------------------ | ---------------------------------------------------------------------------- |
| Deployment and rollback        | [Deploy and recovery](/deployment/deploy-and-recovery)                       |
| Backup and restore             | [Backups and restore](/operations/backups-and-restore)                       |
| Settings, secrets and rotation | [Secrets and configuration](/operations/secrets-and-configuration)           |
| Every setting by name          | [Environment variables](/operations/environment-variables)                   |
| Every command by task          | [Commands](/reference/commands)                                              |
| A full disk                    | [Deploy and recovery](/deployment/deploy-and-recovery#when-the-disk-is-full) |
| Hosting and access             | [Hosting topology](/deployment/production-topology)                          |
| Reading a server and its logs  | [Release Console](/tooling/release-console)                                  |
| Symptoms and fixes             | [Troubleshooting overview](/troubleshooting/overview)                        |

Monitoring uses the Release Console's server screens, its alerts and its uptime screen. A server made with `pnpm server:create` also starts with DigitalOcean's metrics agent. No script makes an alert policy or an Uptime check at DigitalOcean: both are added by hand, on the Release Console's **DigitalOcean › Manage › Monitoring and uptime** screen or at DigitalOcean itself, which then emails the team. On a server the Release Console has linked, every deploy also starts the console's server agent, which sends that server's and its containers' figures to the console; a problem with the agent is a warning in the deploy log and never stops the deploy.

## Limitations

- Logs go to Docker's `local` driver on the servers, about 100 MB per container, rotated.
- A written incident-response runbook and written third-party service checks do not exist.

## Where to go next

- [Deployment overview](/deployment/overview): how the platform is packaged, released and hosted.
- [Maintenance overview](/maintenance/overview): the routine work on dependencies, schemas, permissions and translations.
- [Release Console](/tooling/release-console): the dashboard for releases, servers and alerts.
- [Troubleshooting overview](/troubleshooting/overview): symptoms and fixes.
- [Reference overview](/reference/overview): commands, scripts, workflows and settings by name.
