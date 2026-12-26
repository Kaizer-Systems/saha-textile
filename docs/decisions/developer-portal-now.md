---
title: Start developer portal early
description: ADR for starting the portal before all generated artifacts exist.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-26'
source_of_truth:
    - docs/engineering-live-context/execution-roadmap.mdx
    - docs/engineering-live-context/owner-decisions-log.mdx
    - apps/developer-portal
    - apps/developer-portal/sign-in
    - apps/portal-service
---

# Start developer portal early

## Status

Accepted.

## Context

The developer portal should grow with the product. Some sections depend on implementation artifacts: OpenAPI output, Mongo schemas, Storybook builds and TypeDoc.

## Decision

Start the portal with stable structure, navigation, source-of-truth rules, architecture pages and business-flow pages. Add a generated reference only when its source exists, and label it **Scaffolded** until it meets its completion criteria.

## Consequences

- Documentation is written alongside the code.
- Each change has a known place for operator and developer documentation.
- Storybook, TypeDoc and the database catalogue are generated from source. Scalar is generated and carries the **Scaffolded** status.
- The portal builds before the full application surface is complete.
- The complete portal runs behind its own sign-in (`/__portal/login`, from `apps/developer-portal/sign-in`): a login ID or email, then a six-digit PIN. The program in `apps/portal-service` checks it and keeps the logins in its own SQLite file, separate from the API, MongoDB and customer accounts.
- Hosted access follows `DEC-PORTAL-PRIVATE-ACCESS`: a Cloudflare tunnel with Cloudflare Access over the whole host. The portal's own sign-in comes after it. The portal runs from its own image on a server or on a developer's Mac (`docker/developer-portal/README.md`).
- The portal holds one live page, the [Live CA questionnaire](/tooling/live-ca-questionnaire). The portal service that keeps its answers is separate from the portal's static files and takes the person's name from their portal login and checks the Cloudflare Access token on every request. On the Docusaurus dev server, which has no sign-in, requests from the same computer count as the developer.

## Related

- [Decision Gate Console](/decisions/gate-console)
