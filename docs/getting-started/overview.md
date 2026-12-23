---
title: Developer portal overview
description: Start here when maintaining the Saha Textile platform.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-23'
source_of_truth:
    - docs/_data/portal-manifest.json
    - scripts/serve-developer-portal-persistent.mjs
---

# Developer portal overview

The developer portal is the private engineering manual for the Saha Textile platform. It describes the business context, architecture, runtime behaviour and operating procedures that engineers need to maintain the system.

## Documentation scope

The portal contains:

- Architecture, repository layout and dependency rules.
- Business journeys for shoppers and operators.
- Guides for the storefront, admin application, API and database.
- Provider reference material for payments.
- Tooling pages for the Release Console, the generated references and the live questionnaire for the chartered accountant (CA).
- Generated references for components, TypeScript types, HTTP operations and database models.

Engineering Live Context is a separate section. It holds the project roadmap, the decision log, the progress record and the CA questionnaires, with **Questions for our CA** as their live page.

## Generated references

| Reference                                       | Content                                         | Route                  |
| ----------------------------------------------- | ----------------------------------------------- | ---------------------- |
| [Storybook](/tools/storybook)                   | Storefront, admin and shared Angular components | `/storybook/`          |
| [TypeDoc](/tools/typedoc)                       | Exported contracts and core-domain symbols      | `/typedoc/`            |
| [Scalar](/tools/scalar)                         | HTTP operations generated from OpenAPI          | `/api/reference/`      |
| [Database catalogue](/tools/database-catalogue) | Mongoose models, fields and indexes             | `/database/catalogue/` |

The command palette (⌘K) searches every page. Its index is generated from page front matter at build time.

## Access

The complete portal runs on a local server that accepts loopback connections only and requires a local username and password. See [Developer portal commands](/getting-started/local-development#developer-portal-commands). These credentials belong to the portal server and are unrelated to storefront or admin accounts. The local server passes requests under `/live/` to the answers program of the [live CA questionnaire](/tooling/live-ca-questionnaire), when that program runs on the same machine.

The portal can also run from its own image, on a server or on a developer's Mac, where it is reached only through a Cloudflare tunnel with Cloudflare Access over the whole host. See [Developer portal](/deployment/overview#developer-portal) in the deployment overview.

## Resolving conflicts

Tested code describes how the system behaves. The decision log describes intended behaviour. If the portal disagrees with either, follow [Source of truth and freshness](/governance/source-of-truth-and-freshness).
