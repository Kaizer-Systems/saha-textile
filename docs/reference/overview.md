---
title: Reference overview
description: The look-up pages of the portal in one place: commands, scripts, workflows, settings, routes and the generated references.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-23'
search_keywords: reference look up index commands scripts workflows environment variables routes openapi typedoc storybook database catalogue
source_of_truth:
    - package.json
    - scripts
    - .github/workflows
    - docker/infisical/variable-names.json
    - scripts/portal/route-inventory.mjs
---

# Reference overview

Reference pages answer a question of the form "what is the name of…" or "what does this one do". They are tables to look things up in, not pages to read from top to bottom. The pages that explain how a subject works are in the other sections, and each reference row links to them.

## Hand-written references

| Page                                                            | Look up                                                                                                  |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [Commands](./commands.md)                                       | A pnpm command by the task it serves: set up, develop, check, test, build, data, stack, secrets, servers |
| [Repository scripts](./scripts.md)                              | A file under `scripts/` or one of the server's own scripts: what it does and what runs it                |
| [GitHub workflows](./workflows.md)                              | A workflow: what starts it, what its form asks, where it waits for approval                              |
| [Environment variables](../operations/environment-variables.md) | A setting by name: its purpose, default, reader, and whether a deploy may run without it                 |
| [Glossary](./glossary.md)                                       | A word the project uses in its own sense: its meaning and the page that owns it                          |

## References written from the code

These are produced from the source by a script or a build, so they cannot drift from it. Do not edit them by hand.

| Page                                             | Holds                                                                             | Written by                                                                 |
| ------------------------------------------------ | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [API route inventory](../api/route-inventory.md) | Every API route with its access rule                                              | `pnpm docs:routes`; `pnpm lint` fails when it differs from the controllers |
| [Scalar API reference](/tools/scalar)            | Every operation's request and response, with a way to try it                      | The API's OpenAPI document, at each portal build                           |
| [TypeScript reference](/tools/typedoc)           | The exported types and functions of the contracts and core domain packages        | TypeDoc, at each portal build                                              |
| [Angular Storybook](/tools/storybook)            | Storefront, admin and shared components, drawn by the real Angular code           | Storybook, at each portal build                                            |
| [MongoDB catalogue](/tools/database-catalogue)   | Every collection, its fields, indexes, links, and the routes and jobs that use it | The Mongo adapter's catalogue build, at each portal build                  |

[Generated surfaces and runtime](../tooling/generated-surfaces-and-runtime.md) explains how those four builds are put under the portal.

## Related pages

- [Monorepo map](../architecture/monorepo-map.md)
- [Local development](../getting-started/local-development.md)
- [Operations overview](../operations/overview.md)
