---
title: Operator path
description: Reading path for deployment and runtime operations.
status: implemented
audience: [operator]
last_verified: '2027-01-02'
source_of_truth:
    - docker/production/README.md
    - .github/workflows
    - apps/release-console
    - scripts/split-server/run.mjs
---

# Operator path

Use this path for runtime readiness, deployment, rollback, monitoring, backup, recovery or third-party service checks.

## Scope

Operations run from commands on one machine and from workflows on the hosted environments.

| Entry point               | What it does                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| The local stack           | Runs the production images on a developer machine                                                                          |
| `pnpm production:proof`   | Runs the staging and production stack, with its deploy, rollback, backup and restore scripts, on one machine               |
| `pnpm split-server:proof` | Runs the production images on three stand-in servers on one machine, with its drills                                       |
| `deploy.yml`              | Deploys a hosted environment, rolls it back, moves a database, Redis or search to another server, and restarts a container |
| `scale.yml`               | Sets how many copies of a part run on a server                                                                             |
| `traffic.yml`             | Takes one copy out of the edge's traffic or puts it back                                                                   |
| `rotation.yml`            | Takes one server's address out of Cloudflare's DNS or puts it back                                                         |

The four workflows are started from GitHub or the [Release Console](/tooling/release-console). `scale.yml`, `traffic.yml` and `rotation.yml` change a running environment without a deploy. The pages below state which procedures are available and which are planned.

## Read in this order

1. [Deployment overview](/deployment/overview)
2. [Release pipeline](/deployment/release-pipeline) and [Deploy and recovery](/deployment/deploy-and-recovery)
3. [Server scaler](/deployment/server-scaler) for copies, health watchers and server rotation
4. [Operations overview](/operations/overview)
5. [Troubleshooting overview](/troubleshooting/overview)
6. [Failure recovery and debugging](/business-flows/failure-recovery-and-debugging) for business symptoms
7. [Readiness, observability and verification](/backend/readiness-testing-and-observability) for health endpoints
8. [Any number of copies](/maintenance/any-number-of-copies) for the two-copy and split-server runs
9. [Transactions and generated catalogue](/database/transactions-and-generation) for persistence and recovery
10. [Local development](/getting-started/local-development) for local environment setup

## Requirements for an operational procedure

A procedure is ready for use when:

- A command or automation entry point exists.
- Required environment values and permissions are documented without exposing secrets.
- Expected output is recorded.
- Failure and rollback steps are documented.
- The procedure has been run in the matching environment.

## Reading health correctly

A successful build, a running API process or a parsed configuration file does not show that a deployment is healthy. Database connectivity, migrations, backups, external providers, secrets, network policy and recovery behaviour each need their own check.
