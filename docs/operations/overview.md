---
title: Operations Overview
description: Available operational tools, background jobs and the runbooks that cover them.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-07'
source_of_truth:
    - docker/mongo/docker-compose.yml
    - scripts/mongo-up.sh
    - apps/api/package.json
    - apps/api/src/release-steps.ts
    - apps/api/src/worker.ts
    - apps/api/src/worker/media-worker.ts
    - apps/api/src/ops/ops.controller.ts
    - packages/adapters-queue-bullmq/src/bullmq-media-queue.ts
    - packages/adapters-queue-bullmq/src/bullmq-document-queue.ts
    - docker/production/README.md
---

# Operations overview

This page lists the operational tools, the background jobs and where each runbook lives.

## Available operations

| Area                | Tool                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local MongoDB       | `pnpm mongo:up`, `mongo:status`, `mongo:down`, `mongo:wipe`. See [local development](../getting-started/local-development#local-mongodb-docker-replica-set)                                                        |
| Local stack         | `pnpm stack:up`, `stack:status`, `stack:logs`, `stack:down`. See [Deployment overview](/deployment/overview)                                                                                                       |
| Health              | `/health/live` and `/health/ready`                                                                                                                                                                                 |
| First administrator | `pnpm --filter @saha-textile/api bootstrap:first-admin -- --email <address>`                                                                                                                                       |
| Release steps       | `pnpm local:refresh` runs the system roles, database indexes, data migrations and search index steps in one pass; deploys run the same steps. See [Release steps](/deployment/release-steps)                       |
| System roles        | `pnpm --filter @saha-textile/adapters-db-mongo seed:system-roles`. Run this after adding a permission, or run `pnpm local:refresh`                                                                                 |
| Database indexes    | `pnpm mongo:reconcile-indexes`                                                                                                                                                                                     |
| Secrets             | `pnpm secrets:status`, `secrets:pull`, `secrets:release`, `secrets:rotate`, `secrets:generate`. See [Local development](/getting-started/local-development#api-environment-file)                                   |
| Servers and deploys | The Release Console and the `deploy.yml` workflow. See [Release Console](/tooling/release-console) and [Deploy and recovery](/deployment/deploy-and-recovery)                                                      |
| Server counts       | `GET /ops/jobs` and `GET /ops/messages`: read-only counts and statuses, off unless `OPS_TOKEN` is set, at most 60 reads a minute                                                                                   |
| Search index        | `pnpm --filter @saha-textile/api search:rebuild` rebuilds this version's index. Safe to repeat. Product changes reach search on their own through the change queue; see [Search index](../backend/search-index.md) |

## Background jobs

The worker runs from the API image with `node dist/worker.js` (`pnpm --filter @saha-textile/api worker:dev` locally), and uses the BullMQ queue `saha-textile-media` on Redis. Concurrency comes from `MEDIA_WORKER_CONCURRENCY`, default 2.

| Job                    | Schedule (IST)   | Effect                                                             |
| ---------------------- | ---------------- | ------------------------------------------------------------------ |
| `process`              | On upload        | Decodes an original and renders every size                         |
| `reprocess`            | On demand        | Regenerates sizes from the retained original                       |
| `delete-objects`       | On demand        | Deletes storage objects and purges their CDN URLs                  |
| `purge`                | On demand        | Purges CDN URLs                                                    |
| `word-spots`           | On demand        | Measures where words can sit on a page-builder picture             |
| `page-warm`            | On demand        | Asks the shop for a page in each shop language after a page switch |
| `drop-cut`             | On demand        | Deletes a replaced swatch cut and its files once nothing uses it   |
| `search-outbox`        | Every 30 seconds | Sends product changes that search refused at save time             |
| `insights-refresh`     | Every 2 minutes  | Brings Business Insights up to date for changed orders             |
| `page-go-live-waiting` | Every minute     | Takes live a page whose pictures were waiting to finish            |
| `reprocess-stale`      | Every 15 minutes | Queues assets whose size role changed, in batches of 50            |
| `stock-alerts`         | Every 15 minutes | Sends **Notify me** messages for variants that can be bought       |
| `fx-fetch-due`         | Every 15 minutes | Fetches exchange rates when the day's fetch time has passed        |
| `zip-sweep`            | Every hour       | Removes `.zip` downloads 24 hours after they are ready             |
| `youtube-refresh`      | Daily, 00:00     | Refreshes the cached channel feed                                  |
| `search-check`         | Daily, 03:00     | Compares products with the search index and queues what differs    |
| `gc`                   | Daily, 03:30     | Soft-deletes orphaned media, and removes files after 30 days       |
| `insights-nightly`     | Daily, 02:30     | Recomputes recent orders for Business Insights                     |
| `trash-purge`          | Daily, 03:45     | Deletes Media page Trash items 30 days old                         |
| `upload-sweep`         | Daily, 03:50     | Removes uploads that never finished, after a day                   |
| `cut-sweep`            | Daily, 03:52     | Deletes swatch cuts that nothing uses and that are over a day old  |
| `kept-files-sweep`     | Daily, 03:55     | Deletes files kept for 7 days after a **Replace**, once due        |
| `spaces-check`         | Daily, 04:15     | Checks the media bucket after the clean-ups                        |
| `page-builder-nightly` | Daily, 04:30     | Checks live and scheduled layouts again, then trims History        |
| `weekly-insight`       | Mondays, 04:00   | Writes badges and bought-together relations from paid orders       |
| `product-videos-check` | Mondays, 04:30   | Finds product videos made private or deleted on YouTube            |

Business documents are rendered on a second queue, `saha-textile-documents`, by one Chromium browser that opens on the first document and closes after a minute without work. It renders two documents at a time and does not retry a failed document.

Failed jobs retry five times with exponential backoff, starting at 10 seconds. Completed jobs are kept for a day and failed jobs for a week. A repeated `process` or `reprocess` request for the same asset collapses into one job while the first is still waiting or running. A `reprocess` request for an asset whose earlier reprocess has finished or failed clears that record and runs again, so Reprocess in the media library works every time.

`gc` runs as a dry run until `MEDIA_GC_LIVE` is true. Each run writes an audit record.

## Configuration

Secrets reach only the containers that need them, and Angular applications receive a public `config.json`. See [Deployment overview](/deployment/overview#runtime-configuration-and-secrets-model).

## Runbooks

| Procedure                     | Where                                                          |
| ----------------------------- | -------------------------------------------------------------- |
| Deployment and rollback       | [Deploy and recovery](/deployment/deploy-and-recovery)         |
| Backup and restore            | [Deploy and recovery](/deployment/deploy-and-recovery#backups) |
| Secret rotation               | [Deploy and recovery](/deployment/deploy-and-recovery#secrets) |
| Hosting and access            | [Hosting topology](/deployment/production-topology)            |
| Reading a server and its logs | [Release Console](/tooling/release-console)                    |
| Symptoms and fixes            | [Troubleshooting overview](/troubleshooting/overview)          |

Monitoring uses DigitalOcean's metrics agent with emailed alert policies, one DigitalOcean Uptime check on the storefront, and the Release Console's server screens. On a server the Release Console has linked, every deploy also starts the console's server agent, which sends that server's and its containers' figures to the console; a problem with the agent is a warning in the deploy log and never stops the deploy.

## Limitations

- The worker has no health endpoint of its own.
- Logs go to Docker's `local` driver on the servers, about 100 MB per container, rotated.
- A written incident-response runbook and written third-party service checks do not exist.
