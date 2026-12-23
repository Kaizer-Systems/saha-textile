---
title: Operations overview
description: Available operational tools, background jobs and the runbooks that cover them.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-23'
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

| Area                | Tool                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local MongoDB       | `pnpm mongo:up`, `mongo:status`, `mongo:down`, `mongo:wipe`. See [local development](../getting-started/local-development#local-mongodb-docker-replica-set)                                                                                                                                                                                                                                                     |
| Local stack         | `pnpm stack:up`, `stack:status`, `stack:logs`, `stack:down`. See [Deployment overview](/deployment/overview)                                                                                                                                                                                                                                                                                                    |
| Health              | `/health/live` and `/health/ready`                                                                                                                                                                                                                                                                                                                                                                              |
| First administrator | `pnpm --filter @saha-textile/api bootstrap:first-admin -- --email <address>`                                                                                                                                                                                                                                                                                                                                    |
| Release steps       | `pnpm local:refresh` runs every release step in one pass, from system roles and database indexes to the search index; deploys run the same steps. See [Release steps](/deployment/release-steps)                                                                                                                                                                                                                |
| System roles        | `pnpm --filter @saha-textile/adapters-db-mongo seed:system-roles`. Run this after adding a permission, or run `pnpm local:refresh`                                                                                                                                                                                                                                                                              |
| Database indexes    | `pnpm mongo:reconcile-indexes`                                                                                                                                                                                                                                                                                                                                                                                  |
| Secrets             | `pnpm secrets:status`, `secrets:pull`, `secrets:release`, `secrets:rotate`, `secrets:generate`. See [Local development](/getting-started/local-development#api-environment-file)                                                                                                                                                                                                                                |
| Servers and deploys | The Release Console and the `deploy.yml` workflow. See [Release Console](/tooling/release-console) and [Deploy and recovery](/deployment/deploy-and-recovery)                                                                                                                                                                                                                                                   |
| Server counts       | `GET /ops/jobs`, `/ops/messages`, `/ops/sale-events`, `/ops/timed-jobs` and `/ops/switches`: read-only counts and statuses, off unless `OPS_TOKEN` is set, at most 60 requests a minute per address, counted across every API copy. The same address and key carry the locks, watcher reports and shared certificate that the servers use (`/ops/locks`, `/ops/watch`, `/ops/certificates`, `/ops/jobs-paused`) |
| Search index        | `pnpm --filter @saha-textile/api search:rebuild` rebuilds this version's index. Safe to repeat. Product changes reach search on their own through the change queue; see [Search index](../backend/search-index.md)                                                                                                                                                                                              |

## Background jobs

The worker runs from the API image with `node dist/worker.js` (`pnpm --filter @saha-textile/api worker:dev` locally), and uses the BullMQ queue `saha-textile-media` on Redis. Concurrency comes from `MEDIA_WORKER_CONCURRENCY`, default 2.

| Job                    | Schedule (IST)   | Effect                                                                                                            |
| ---------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| `process`              | On upload        | Decodes an original and renders every size                                                                        |
| `reprocess`            | On demand        | Regenerates sizes from the retained original                                                                      |
| `delete-objects`       | On demand        | Deletes storage objects and purges their CDN URLs                                                                 |
| `purge`                | On demand        | Purges CDN URLs                                                                                                   |
| `word-spots`           | On demand        | Measures where words can sit on a page-builder picture                                                            |
| `page-warm`            | On demand        | Asks the shop for a page in each shop language after a page switch                                                |
| `replace`              | On demand        | Remakes every size from a photo's replacement file and puts them in place together                                |
| `cut`                  | On demand        | Cuts a swatch square from a photo's original and renders its sizes                                                |
| `zip`                  | On demand        | Writes a folder download's `.zip` into Spaces, file by file                                                       |
| `drop-cut`             | On demand        | Deletes a replaced swatch cut and its files once nothing uses it                                                  |
| `search-outbox`        | Every 30 seconds | Sends product changes that search refused at save time                                                            |
| `insights-refresh`     | Every 2 minutes  | Brings Business Insights up to date for changed orders                                                            |
| `page-go-live-waiting` | Every minute     | Takes live a page whose pictures were waiting to finish                                                           |
| `reprocess-stale`      | Every 15 minutes | Queues assets whose size role changed, in batches of 50                                                           |
| `stock-alerts`         | Every 15 minutes | Sends **Notify me** messages for variants that can be bought; skipped while back-in-stock emails are switched off |
| `fx-fetch-due`         | Every 15 minutes | Fetches exchange rates when the day's fetch time has passed                                                       |
| `zip-sweep`            | Every hour       | Removes `.zip` downloads 24 hours after they are ready                                                            |
| `youtube-refresh`      | Daily, 00:00     | Refreshes the cached channel feed                                                                                 |
| `search-check`         | Daily, 03:00     | Compares products with the search index and queues what differs                                                   |
| `gc`                   | Daily, 03:30     | Soft-deletes orphaned media, and removes files after 30 days                                                      |
| `insights-nightly`     | Daily, 02:30     | Recomputes recent orders for Business Insights                                                                    |
| `trash-purge`          | Daily, 03:45     | Deletes Media page Trash items 30 days old                                                                        |
| `upload-sweep`         | Daily, 03:50     | Removes uploads that never finished, after a day                                                                  |
| `cut-sweep`            | Daily, 03:52     | Deletes swatch cuts that nothing uses and that are over a day old                                                 |
| `kept-files-sweep`     | Daily, 03:55     | Deletes files kept for 7 days after a **Replace**, once due                                                       |
| `spaces-check`         | Daily, 04:15     | Checks the media bucket after the clean-ups                                                                       |
| `page-builder-nightly` | Daily, 04:30     | Checks live and scheduled layouts again, then trims History                                                       |
| `weekly-insight`       | Mondays, 04:00   | Writes badges and bought-together relations from paid orders                                                      |
| `product-videos-check` | Mondays, 04:30   | Finds product videos made private or deleted on YouTube                                                           |

Business documents are rendered on a second queue, `saha-textile-documents`, by one Chromium browser that opens on the first document and closes after a minute without work. It renders two documents at a time and does not retry a failed document.

The worker runs as any number of copies. Each scheduled run takes its own lease in MongoDB first, so two copies never run the same job at the same time, and the Release Console's **Run › Data › Schedules** shows which copy ran each one. One copy runs a safety net every 5 minutes: it registers the schedules again and queues again any work whose job Redis lost, from the records in MongoDB. See [Many copies of the API](../backend/many-copies.md).

The worker answers `/health/ready` on port 4001 of its own container, never published. A deploy starts the new worker, waits until it takes jobs, then stops the old one. On a stop the worker takes no new job and gives the running ones 75 seconds to finish; a job still running then goes back to the queue for another copy.

Failed jobs retry five times with exponential backoff, starting at 10 seconds. Completed jobs are kept for a day and failed jobs for a week. A repeated `process` or `reprocess` request for the same asset collapses into one job while the first is still waiting or running. A `reprocess` request for an asset whose earlier reprocess has finished or failed clears that record and runs again, so Reprocess in the media library works every time.

`gc` runs as a dry run until `MEDIA_GC_LIVE` is true. Each run writes an audit record.

## Configuration

Secrets reach only the containers that need them, and Angular applications receive a public `config.json`. See [Deployment overview](/deployment/overview#runtime-configuration-and-secrets-model).

## Runbooks

| Procedure                      | Where                                                              |
| ------------------------------ | ------------------------------------------------------------------ |
| Deployment and rollback        | [Deploy and recovery](/deployment/deploy-and-recovery)             |
| Backup and restore             | [Backups and restore](/operations/backups-and-restore)             |
| Settings, secrets and rotation | [Secrets and configuration](/operations/secrets-and-configuration) |
| Every setting by name          | [Environment variables](/operations/environment-variables)         |
| Every command by task          | [Commands](/reference/commands)                                    |
| Hosting and access             | [Hosting topology](/deployment/production-topology)                |
| Reading a server and its logs  | [Release Console](/tooling/release-console)                        |
| Symptoms and fixes             | [Troubleshooting overview](/troubleshooting/overview)              |

Monitoring uses DigitalOcean's metrics agent with emailed alert policies, one DigitalOcean Uptime check on the storefront, and the Release Console's server screens. On a server the Release Console has linked, every deploy also starts the console's server agent, which sends that server's and its containers' figures to the console; a problem with the agent is a warning in the deploy log and never stops the deploy.

## Limitations

- Logs go to Docker's `local` driver on the servers, about 100 MB per container, rotated.
- A written incident-response runbook and written third-party service checks do not exist.

## Where to go next

- [Deployment overview](/deployment/overview): how the platform is packaged, released and hosted.
- [Maintenance overview](/maintenance/overview): the routine work on dependencies, schemas, permissions and translations.
- [Release Console](/tooling/release-console): the dashboard for releases, servers and alerts.
- [Troubleshooting overview](/troubleshooting/overview): symptoms and fixes.
- [Reference overview](/reference/overview): commands, scripts, workflows and settings by name.
