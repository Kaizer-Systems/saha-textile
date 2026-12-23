---
title: System overview
wide: true
description: High-level architecture and dependency direction.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-23'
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
- The **local developer portal** reads one username and password from its gitignored `.env.local`. Only the portal server reads them, and child builds receive an environment without them.

## Related pages

- [Monorepo map](./monorepo-map)
- [Backend platform atlas](/backend/overview)
- [Many copies](/backend/many-copies)
- [Deployment overview](/deployment/overview)
