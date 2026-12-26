---
title: System overview
wide: true
description: High-level architecture and dependency direction.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-26'
source_of_truth:
    - AGENTS.md
    - apps/api/src/app.module.ts
    - apps/api/src/worker.ts
    - apps/api/src/infra/persistence.module.ts
    - apps/api/.env.example
    - apps/storefront/src/app/core/config/runtime-config.ts
    - docker/production/compose.yaml
---

import { ArchitectureReactor } from '@site/src/components/ArchitectureReactor';

# System overview

Saha Textile is an e-commerce platform for a Kolkata saree and textile retailer. It consists of a storefront, an admin application, an API with a background worker, and a private developer portal, all in one pnpm and Turborepo monorepo.

The platform follows a hexagonal architecture. Domain rules live in `packages/core-domain`. Infrastructure lives in adapters. Each deployable application connects ports to adapters at startup.

This section is for every developer and operator new to the project: it gives the shape of the whole system before any one part is opened.

## Pages in this section

| Page                                                                                | What it answers                                                                                     |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [Monorepo map](./monorepo-map)                                                      | Which workspace package owns which responsibility                                                   |
| [Frontend engineering system](/frontend/engineering-system)                         | Which rules the storefront and the admin share for state, contracts, layers and reusable components |
| [Frontend quality and definition of done](/frontend/quality-and-definition-of-done) | How storefront and admin changes are tested, and when one is complete                               |

## Parts and connections

```mermaid
flowchart LR
    Storefront --> API
    Admin --> API
    API --> Core[Core domain]
    Worker --> Core
    Core --> Ports
    Adapters -. implement .-> Ports
    Adapters --> Mongo[(MongoDB)]
    Adapters --> Redis[(Redis queues)]
    Adapters --> Search[(Meilisearch)]
    Adapters --> External[External services]
    API -. queues work .-> Redis
    Redis -. delivers jobs .-> Worker
```

The storefront and admin application call the API over HTTP. The API and the worker run from one image and share the same core and adapters. The API queues photo processing, PDF drawing and other background work in Redis, and the worker consumes it. External services include DigitalOcean Spaces, Cloudflare, MSG91, the payment gateways (CCAvenue and PayPal), Gmail, YouTube, ExchangeRate-API and the e-invoice and e-way bill gateways.

Each part (API, worker, storefront, admin) runs as one copy or several, on one server or more. Code never assumes it is the only copy running: timed work goes through database leases and anything shared lives in MongoDB or Redis. See [Many copies](/backend/many-copies).

The interactive diagram below shows the same architecture. Hover, tap or use the arrow keys to inspect a boundary.

<ArchitectureReactor />

## Dependency rule

Imports point inward. Core domain code does not import NestJS, Angular, MongoDB, payment SDKs, storage SDKs or other adapters. Core may reference shapes from `packages/contracts` through `import type`, which is erased at compile time. Value imports are forbidden.

## Swap test

Replacing an edge concern requires a new adapter and a dependency-injection binding. It must not require edits to core use cases or UI packages.

## Runtime configuration and secrets boundary

Configuration is injected at runtime and is not compiled into builds.

- The **API and worker** read secrets from their environment.
- The **Angular applications** read a public `config.json` at startup. It holds non-secret values such as API and site URLs, locales and public client IDs.
- The **developer portal** has its own logins, on a server and on a Mac alike. `pnpm portal:logins` makes them; a PIN is kept only as a one-way hash, in the portal program's own database and in Infisical (`PORTAL_LOGINS`).

## Where to go next

- [Backend platform atlas](/backend/overview): the API and the worker, layer by layer.
- [Storefront orientation](/storefront/overview) and [Admin orientation](/admin/overview): the two Angular applications.
- [Many copies of the API](/backend/many-copies): the helpers that keep every part right with any number of copies.
- [Deployment overview](/deployment/overview): how the parts are packaged and hosted.
- [Engineering standards](/governance/engineering-standards): the rules of the codebase and the guards that enforce them.
