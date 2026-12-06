---
title: Operator Path
description: Reading path for deployment and runtime operations.
status: implemented
audience: [operator]
last_verified: '2026-12-07'
source_of_truth:
    - docker/production/README.md
    - .github/workflows
    - apps/release-console
---

# Operator path

Use this path for runtime readiness, deployment, rollback, monitoring, backup, recovery or third-party service checks.

## Scope

The local stack runs the production images on a developer machine. `pnpm production:proof` runs the staging and production stack, with its deploy, rollback, backup and restore scripts, on one machine. Hosted environments are deployed with the `deploy.yml` workflow, started from GitHub or the [Release Console](/tooling/release-console). The pages below state which procedures are available and which are planned.

## Read in this order

1. [Deployment overview](/deployment/overview)
2. [Release pipeline](/deployment/release-pipeline) and [Deploy and recovery](/deployment/deploy-and-recovery)
3. [Operations overview](/operations/overview)
4. [Troubleshooting overview](/troubleshooting/overview)
5. [Failure recovery and debugging](/business-flows/failure-recovery-and-debugging) for business symptoms
6. [Readiness, observability and verification](/backend/readiness-testing-and-observability) for health endpoints
7. [Transactions and generated catalogue](/database/transactions-and-generation) for persistence and recovery
8. [Local development](/getting-started/local-development) for local environment setup

## Requirements for an operational procedure

A procedure is ready for use when:

- A command or automation entry point exists.
- Required environment values and permissions are documented without exposing secrets.
- Expected output is recorded.
- Failure and rollback steps are documented.
- The procedure has been run in the matching environment.

## Reading health correctly

A successful build, a running API process or a parsed configuration file does not show that a deployment is healthy. Database connectivity, migrations, backups, external providers, secrets, network policy and recovery behaviour each need their own check.
