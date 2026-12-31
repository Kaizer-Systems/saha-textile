---
title: Monorepo map
description: Workspace package ownership and responsibilities.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - pnpm-workspace.yaml
    - turbo.json
    - docker/mongo/docker-compose.yml
    - docker/redis/compose.yaml
    - docker/stack/compose.yaml
    - docker/production
    - docker/infisical
    - docker/release-console
    - docker/server-scaler
    - docker/split-server
    - docker/two-copies
    - apps
    - packages
    - scripts
    - e2e
    - AGENTS.md
---

# Monorepo map

The repository is a pnpm and Turborepo workspace. This table lists each top-level application, package and folder.

| Path                                    | Responsibility                                                                                                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`                              | NestJS Fastify API and composition root                                                                                                                                 |
| `apps/admin`                            | Angular/Analog admin panel                                                                                                                                              |
| `apps/storefront`                       | Angular/Analog storefront                                                                                                                                               |
| `apps/developer-portal`                 | Private Docusaurus developer portal                                                                                                                                     |
| `apps/developer-portal-storybook`       | Single Angular Storybook renderer for Storefront, Admin, and Shared component contexts                                                                                  |
| `apps/developer-portal-typedoc`         | Narrow TypeDoc child for exported contracts and core-domain symbols                                                                                                     |
| `apps/developer-portal-scalar`          | Scalar child for the source-generated OpenAPI reference and Test Request                                                                                                |
| `apps/release-console`                  | The Release Console: an operator dashboard in one container, on the operator's Mac or a server behind Access                                                            |
| `apps/release-console-api`              | The Release Console's API (NestJS on Fastify, its own SQLite database); serves the console app too                                                                      |
| `apps/release-console-agent`            | The server agent: sends one server's and its containers' figures to the Release Console; opens no port                                                                  |
| `apps/server-scaler`                    | The on-server scaler: checks every copy, takes a failing one out of the edge's traffic and changes a part's copies within the layout's scaling block                    |
| `apps/portal-service`                   | The developer portal's own program: its sign-in, asked about every request, and the answers of the chartered-accountant questionnaire page (`/live/`). Two SQLite files |
| `packages/contracts`                    | Zod schemas and shared API request/response shapes                                                                                                                      |
| `packages/core-domain`                  | Entities, value objects, use cases, and port interfaces                                                                                                                 |
| `packages/http-transport`               | Framework-free browser CSRF, refresh coordination, request-id and safe-error policy                                                                                     |
| `packages/adapters-db-mongo`            | Mongo persistence adapter and seed tooling                                                                                                                              |
| `packages/adapters-notifications-msg91` | MSG91 `NotificationPort` adapter (email / SMS Flow / WhatsApp tools; Authkey from API env)                                                                              |
| `packages/adapters-auth`                | Google and Facebook token verifiers for social sign-in                                                                                                                  |
| `packages/adapters-storage-spaces`      | DigitalOcean Spaces `StoragePort` (presigned PUT, private originals, public derivatives)                                                                                |
| `packages/adapters-image-sharp`         | sharp `ImageCodecPort`: decode, resize ladder, WebP/JPEG, blur fill, ThumbHash                                                                                          |
| `packages/adapters-queue-bullmq`        | BullMQ media queue (`MediaJobQueuePort`), document queue, gift card send queue and queue counts on Redis, plus the list of the worker's recurring jobs                  |
| `packages/adapters-cdn-cloudflare`      | Cloudflare `CdnPurgePort` (purge by URL)                                                                                                                                |
| `packages/adapters-youtube`             | YouTube Data API `YouTubePort` (channel uploads, video check)                                                                                                           |
| `packages/adapters-payments`            | CCAvenue and PayPal `PaymentGatewayPort` adapters (hosted hand-off, callback, status enquiry, refunds, Quick Invoice)                                                   |
| `packages/adapters-fx`                  | ExchangeRate-API `FxRatePort`                                                                                                                                           |
| `packages/adapters-geo`                 | Countries and PIN-code data behind `GeoDataPort`                                                                                                                        |
| `packages/adapters-gst-edocs`           | E-invoice and e-way bill gateways: direct IRP, direct e-way bill, Masters India                                                                                         |
| `packages/adapters-pdf-chromium`        | Chromium `DocumentRendererPort`, used by the worker to draw PDFs                                                                                                        |
| `packages/adapters-archive-zip`         | `.zip` archive writer for Media page downloads                                                                                                                          |
| `packages/email-templates`              | Builds the transactional email layouts and templates                                                                                                                    |
| `packages/release-console-contracts`    | Request and response shapes shared by the Release Console app, its local API and the server agent                                                                       |
| `packages/adapters-mail-gmail`          | Gmail `MailboxPort` over Google's REST API (read, send, label; tokens kept by the API)                                                                                  |
| `packages/gateway-simulator`            | Test-only stand-in for CCAvenue, PayPal and the Contact Us Gmail mailbox on a developer machine; no app depends on it and no image holds it                             |
| `packages/config`                       | Shared TypeScript, lint, and style configuration                                                                                                                        |
| `docker/mongo`                          | Local Docker MongoDB 9.0.4 single-node replica-set (`rs0`) profile                                                                                                      |
| `docker/redis`                          | Local Redis for the media queue (`pnpm redis:up`)                                                                                                                       |
| `docker/images`, `docker/stack`         | Application images (API and worker, storefront, admin) and the local HTTPS stack behind Nginx (`pnpm stack:up`)                                                         |
| `docker/production`                     | Staging and production stack: Compose, layouts and parts, Nginx, and deploy, rollback, backup and restore                                                               |
| `docker/infisical`                      | The Infisical secret names and setup notes                                                                                                                              |
| `docker/developer-portal`               | The developer portal's image, Compose files and Nginx, on a server or a Mac behind Cloudflare Access                                                                    |
| `docker/release-console`                | Dockerfile, Compose files and first boot for the Release Console, on a Mac or its own server                                                                            |
| `docker/release-console-agent`          | Dockerfile and Compose for the server agent                                                                                                                             |
| `docker/server-scaler`                  | Dockerfile for the on-server scaler                                                                                                                                     |
| `docker/two-copies`                     | Compose layer and race-spec list for the CI job that runs the business flows with two of every part                                                                     |
| `docker/split-server`                   | Layout and server image for the split-server run: three stand-in servers on one machine (`pnpm split-server:proof`)                                                     |
| `e2e`                                   | The Playwright suite for the shop and the admin                                                                                                                         |
| `scripts`                               | Repository guards, portal validation, build and serving, local services, deploy and layout tools, the console helper, the questionnaire builder, `production-proof.sh`  |
| `docs`                                  | Portal pages and the data behind interactive components                                                                                                                 |
| `docs/engineering-live-context`         | Roadmap, decision log and architecture plans                                                                                                                            |

## Build targets

`pnpm build:product-apps` builds the storefront, admin application and API. Use it for product releases. The unfiltered `pnpm build` also includes the developer portal workspaces.

## Tests

The Angular apps keep unit tests beside their source files (`*.spec.ts`); the API and the packages keep them in `test/`. `e2e/` holds the Playwright suite. `apps/api/e2e/` holds API end-to-end scripts.

## Documentation

A change that affects users, operators or integrations includes the matching portal update in the same pull request.
