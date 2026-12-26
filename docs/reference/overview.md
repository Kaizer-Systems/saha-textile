---
title: Reference overview
description: 'The look-up pages of the portal in one place: commands, scripts, workflows, settings, routes and the generated references.'
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-26'
search_keywords: reference look up index commands scripts workflows environment variables routes openapi typedoc storybook database catalogue
source_of_truth:
    - package.json
    - scripts
    - .github/workflows
    - docker/infisical/variable-names.json
    - scripts/portal/route-inventory.mjs
---

# Reference overview

Reference pages answer a question of the form "what is the name of…" or "what does this one do". They are for anyone who already knows the subject and needs one fact: a developer, an operator, or a person using the admin who meets an unfamiliar word. They are tables to look things up in, not pages to read from top to bottom. The pages that explain how a subject works are in the other sections, and each reference row links to them.

## Pages in this section

### Commands, settings and words

| Page                                                            | What it answers                                                                                      |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [Commands](./commands.md)                                       | Which pnpm command serves a task: set up, develop, check, test, build, data, stack, secrets, servers |
| [Repository scripts](./scripts.md)                              | What a file under `scripts/`, or one of the server's own scripts, does and what runs it              |
| [GitHub workflows](./workflows.md)                              | What starts a workflow, what its form asks, and where it waits for approval                          |
| [Environment variables](../operations/environment-variables.md) | What a setting is for, its default, who reads it, and whether a deploy may run without it            |
| [Glossary](./glossary.md)                                       | What a word means where the project uses it in its own sense, and which page owns it                 |

### API reference

| Page                                                         | What it answers                                                                                               |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| [API overview](../api/overview.md)                           | What the API does, which modules it has, and how to read its reference                                        |
| [API route inventory](../api/route-inventory.md)             | Which routes exist, and which access rule each one carries                                                    |
| [OpenAPI and Scalar reference](../api/openapi-and-scalar.md) | How the OpenAPI document is built from the contracts and decorators, and what the interactive reference shows |
| [API sandbox](../api/sandbox.md)                             | Where the reference's test requests go, how the sandbox signs people in, and how its demo data resets         |

### Database

| Page                                                                               | What it answers                                                                                       |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [Database overview](../database/overview.md)                                       | How MongoDB is used and what the adapter holds                                                        |
| [Mongo adapter map](../database/current-adapter-map.md)                            | Where the models, repositories, mappers and seed tools are, and which commands run the local database |
| [Transactions and generated catalogue](../database/transactions-and-generation.md) | How atomic writes work, how a migration is written, and how the database catalogue is generated       |
| [Storefront data and search](../database/storefront-cutover.md)                    | How the shop's catalogue data, search, old addresses, stock alerts and product relations fit together |
| [Schema Nebula](/database/schema-nebula)                                           | Which collections exist or are planned, and how they relate, as an interactive map                    |

### Generated references

These are produced from the source by a script or a build, so they cannot drift from it. Do not edit them by hand.

| Page                                                                                             | What it answers                                                                        | Written by                                                |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| [Generated surfaces and persistent portal runtime](../tooling/generated-surfaces-and-runtime.md) | How the four builds below and the route inventory are made and put under the portal    | Hand-written                                              |
| [Scalar API reference](/tools/scalar)                                                            | What every operation's request and response look like, with a way to try it            | The API's OpenAPI document, at each portal build          |
| [TypeScript reference](/tools/typedoc)                                                           | Which types and functions the contracts and core domain packages export                | TypeDoc, at each portal build                             |
| [Angular Storybook](/tools/storybook)                                                            | How storefront, admin and shared components look, drawn by the real Angular code       | Storybook, at each portal build                           |
| [MongoDB catalogue](/tools/database-catalogue)                                                   | Which fields, indexes and links every collection has, and which routes and jobs use it | The Mongo adapter's catalogue build, at each portal build |

The [API route inventory](../api/route-inventory.md) is written from the controllers too: `pnpm docs:routes` writes it, and `pnpm lint` fails when it differs from them.

## Where to go next

- [Monorepo map](../architecture/monorepo-map.md): which package owns what.
- [Local development](../getting-started/local-development.md): setting up a machine to run the commands.
- [Operations overview](../operations/overview.md): the runbooks the settings and commands serve.
- [Engineering standards](../governance/engineering-standards.md): the guards behind the check commands.
