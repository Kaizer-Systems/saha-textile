---
title: Monorepo Map
description: Workspace package ownership and responsibilities.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-03'
source_of_truth:
    - pnpm-workspace.yaml
    - turbo.json
    - docker/mongo/docker-compose.yml
    - docker/redis/compose.yaml
    - docker/stack/compose.yaml
    - docker/production
    - docker/infisical
    - docker/release-console
    - apps
    - packages
    - scripts
    - e2e
    - AGENTS.md
---

# Monorepo map

The repository is a pnpm and Turborepo workspace. This table lists each top-level application, package and folder.

| Path                                    | Responsibility                                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/api`                              | NestJS Fastify API and composition root                                                                                              |
| `apps/admin`                            | Angular/Analog admin panel                                                                                                           |
| `apps/storefront`                       | Angular/Analog storefront                                                                                                            |
| `apps/developer-portal`                 | Private Docusaurus developer portal                                                                                                  |
| `apps/developer-portal-storybook`       | Single Angular Storybook renderer for Storefront, Admin, and Shared component contexts                                               |
| `apps/developer-portal-typedoc`         | Narrow TypeDoc child for exported contracts and core-domain symbols                                                                  |
| `apps/developer-portal-scalar`          | Scalar child for the source-generated OpenAPI reference and Test Request                                                             |
| `apps/release-console`                  | The Release Console: an operator dashboard that runs on the operator's own computer; English only, never deployed                    |
| `apps/release-console-api`              | The Release Console's local API, bound to `127.0.0.1`; never deployed                                                                |
| `packages/contracts`                    | Zod schemas and shared API request/response shapes                                                                                   |
| `packages/core-domain`                  | Entities, value objects, use cases, and port interfaces                                                                              |
| `packages/http-transport`               | Framework-free browser CSRF, refresh coordination, request-id and safe-error policy                                                  |
| `packages/adapters-db-mongo`            | Mongo persistence adapter and seed tooling                                                                                           |
| `packages/adapters-notifications-msg91` | MSG91 `NotificationPort` adapter (email / SMS Flow / WhatsApp tools; Authkey from API env)                                           |
| `packages/adapters-auth`                | Google and Facebook token verifiers for social sign-in                                                                               |
| `packages/adapters-storage-spaces`      | DigitalOcean Spaces `StoragePort` (presigned PUT, private originals, public derivatives)                                             |
| `packages/adapters-image-sharp`         | sharp `ImageCodecPort`: decode, resize ladder, WebP/JPEG, blur fill, ThumbHash                                                       |
| `packages/adapters-queue-bullmq`        | BullMQ media queue (`MediaJobQueuePort`), document queue and queue counts on Redis, plus the worker's schedulers                     |
| `packages/adapters-cdn-cloudflare`      | Cloudflare `CdnPurgePort` (purge by URL)                                                                                             |
| `packages/adapters-youtube`             | YouTube Data API `YouTubePort` (channel uploads, video check)                                                                        |
| `packages/adapters-payments`            | CCAvenue and PayPal `PaymentGatewayPort` adapters (hosted hand-off, callback, status enquiry, refunds, Quick Invoice)                |
| `packages/adapters-fx`                  | ExchangeRate-API `FxRatePort`                                                                                                        |
| `packages/adapters-geo`                 | Countries and PIN-code data behind `GeoDataPort`                                                                                     |
| `packages/adapters-gst-edocs`           | E-invoice and e-way bill gateways: direct IRP, direct e-way bill, Masters India                                                      |
| `packages/adapters-pdf-chromium`        | Chromium `DocumentRendererPort`, used by the worker to draw PDFs                                                                     |
| `packages/adapters-archive-zip`         | `.zip` archive writer for Media page downloads                                                                                       |
| `packages/email-templates`              | Builds the transactional email layouts and templates                                                                                 |
| `packages/release-console-contracts`    | Request and response shapes shared by the Release Console app, its local API and the server agent                                    |
| `packages/adapters-mail-gmail`          | Gmail `MailboxPort` over Google's REST API (read, send, label; tokens kept by the API)                                               |
| `packages/config`                       | Shared TypeScript, lint, and style configuration                                                                                     |
| `docker/mongo`                          | Local Docker MongoDB 9.0.4 single-node replica-set (`rs0`) profile                                                                   |
| `docker/redis`                          | Local Redis for the media queue (`pnpm redis:up`)                                                                                    |
| `docker/images`, `docker/stack`         | Application images (API and worker, storefront, admin) and the local HTTPS stack behind Nginx (`pnpm stack:up`)                      |
| `docker/production`                     | Staging and production stack: Compose, Nginx, and the deploy, rollback, backup and restore scripts                                   |
| `docker/infisical`                      | The Infisical secret names and setup notes                                                                                           |
| `docker/release-console`                | Dockerfile and Compose for the Release Console                                                                                       |
| `e2e`                                   | The Playwright suite for the shop and the admin                                                                                      |
| `scripts`                               | Repository guards, portal validation, local services, the portal server, `production-proof.sh` and the back-in-a-moment page builder |
| `docs`                                  | Portal pages and the data behind interactive components                                                                              |
| `docs/engineering-live-context`         | Roadmap, decision log and architecture plans                                                                                         |

## Build targets

`pnpm build:product-apps` builds the storefront, admin application and API. Use it for product releases. The unfiltered `pnpm build` also includes the developer portal workspaces.

## Tests

Unit tests sit beside their source files. `e2e/` holds the Playwright suite. `apps/api/e2e/` holds API end-to-end scripts.

## Documentation

A change that affects users, operators or integrations includes the matching portal update in the same pull request.
