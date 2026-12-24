---
title: Developer portal overview
description: Start here when maintaining the Saha Textile platform.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-24'
source_of_truth:
    - docs/_data/portal-manifest.json
    - scripts/serve-developer-portal-persistent.mjs
---

# Developer portal overview

The developer portal is the private manual of the Saha Textile platform. It serves three readers: a person learning to use the admin, a developer joining the project, and an operator who releases and runs the platform. It describes what the software does, how each part is built, and how the platform is operated.

This section is where a reader starts: it helps choose what to read first and sets up a machine to run the code.

## Pages in this section

| Page                                        | What it answers                                                                     |
| ------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Choose your path](./choose-your-path.md)   | Which reading path fits a role, and what to check on any page before trusting it    |
| [First Flight](./first-flight.mdx)          | The same paths as a guided tour, with checkpoints on each page                      |
| [Beginner path](./beginner-path.md)         | Where a first day starts: the repository, the architecture and how a change is made |
| [Frontend path](./frontend-path.md)         | What a storefront or admin developer reads, in order                                |
| [Backend path](./backend-path.md)           | What a developer of the API, contracts, domain or adapters reads, in order          |
| [Operator path](./operator-path.md)         | What a person who deploys and runs the platform reads, in order                     |
| [Local development](./local-development.md) | How a machine is set up to run the monorepo and the portal                          |

## How the portal is organised

The sidebar follows what a reader is doing: learn to use the software, understand how it is built, change one part, operate it, look something up.

| Section                                       | What it holds                                                                                                                                                                                                                  | Mainly for                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| [Guides](/guides/overview)                    | Everyday tasks in the admin, step by step, by role                                                                                                                                                                             | People who use the software   |
| [Architecture](/architecture/system-overview) | The parts of the system, the dependency rule, the packages, and the rules both Angular applications share                                                                                                                      | Every developer               |
| [Business journeys](/business-flows/overview) | What a shopper or a member of staff does, end to end, with the rules each step follows                                                                                                                                         | Every developer               |
| [Storefront](/storefront/overview)            | The public shop: what a shopper can do and how the application is built                                                                                                                                                        | Frontend developers           |
| [Admin](/admin/overview)                      | Every screen of the back office, and how the admin application is built                                                                                                                                                        | Staff and frontend developers |
| [Accounts and tax](/accounts/overview)        | The books, money, sales and purchase documents, GST, TDS and e-invoices                                                                                                                                                        | Accountants and developers    |
| [Payroll and attendance](/payroll/overview)   | Employees, attendance and leave, payroll runs, statutory returns                                                                                                                                                               | Accountants and developers    |
| [Payment gateways](/payments)                 | Each provider's own documentation and the calls the project makes                                                                                                                                                              | Backend developers            |
| [Backend platform](/backend/overview)         | The API and the worker: requests, contracts, the core, adapters, security, queues, search, pictures, messages                                                                                                                  | Backend developers            |
| Operations                                    | [Deployment](/deployment/overview), [runbooks and configuration](/operations/overview), [maintenance](/maintenance/overview), [troubleshooting](/troubleshooting/overview) and the [Release Console](/tooling/release-console) | Operators                     |
| [Reference](/reference/overview)              | Commands, scripts, workflows, settings, the glossary, the API and database references                                                                                                                                          | Everyone                      |
| Engineering governance                        | The [engineering standards](/governance/engineering-standards), the [documentation standard](/governance/contribution-standard) and the pages about the portal itself                                                          | Every developer               |

Engineering Live Context is a separate section. It holds the project roadmap, the decision log, the progress record and the questionnaires for the chartered accountant (CA), with **Questions for our CA** as their live page.

Every page states its [status](/governance/status-model), the date it was last checked and the files it describes. The command palette (⌘K) searches every page; its index is generated from page front matter at build time.

## Access

The complete portal runs on a local server that accepts loopback connections only and requires a local username and password. See [Developer portal commands](/getting-started/local-development#developer-portal-commands). These credentials belong to the portal server and are unrelated to storefront or admin accounts. The local server passes requests under `/live/` to the answers program of the [live CA questionnaire](/tooling/live-ca-questionnaire), when that program runs on the same machine.

The portal can also run from its own image, on a server or on a developer's Mac, where it is reached only through a Cloudflare tunnel with Cloudflare Access over the whole host. See [Developer portal](/deployment/overview#developer-portal) in the deployment overview.

## Resolving conflicts

Tested code describes how the system behaves. The decision log describes intended behaviour. If the portal disagrees with either, follow [Source of truth and freshness](/governance/source-of-truth-and-freshness).

## Where to go next

- [Choose your path](./choose-your-path.md) or [First Flight](./first-flight.mdx): pick a reading path.
- [Guides](/guides/overview): learn a task in the admin.
- [System overview](/architecture/system-overview): the architecture in one page.
- [Glossary](/reference/glossary): the project's own words.
