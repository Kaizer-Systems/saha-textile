---
title: Maintenance Overview
description: Routine maintenance for dependencies, schemas, permissions and translations.
status: implemented
audience: [frontend, backend, operator]
last_verified: '2026-12-05'
source_of_truth:
    - package.json
    - apps/api/package.json
    - packages/adapters-db-mongo/src/release/data-migrations.ts
    - scripts/check-i18n-parity.mjs
    - scripts/check-icon-titles.mjs
---

# Maintenance overview

This page describes routine maintenance for the platform.

## Dependency upgrades

Versions are pinned. Do not upgrade a major version silently.

1. Read the dependency's release notes.
2. Upgrade in a dedicated change.
3. Run `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm e2e`.
4. Update the portal if behaviour changes.

## Schema and index changes

Follow [Migration discipline](/database/transactions-and-generation#migration-discipline). After changing a model:

1. Update `packages/adapters-db-mongo/src/collection-names.ts` for a new collection.
2. Update `docs/_data/instruments/schema-nebula.json`.
3. Regenerate the catalogue.
4. Run `pnpm local:refresh` on your machine. A deploy reconciles indexes and runs pending data migrations itself, in its [release steps](/deployment/release-steps). `pnpm mongo:reconcile-indexes` runs the index step alone.
5. For a change to existing data, add a migration to `packages/adapters-db-mongo/src/release/data-migrations.ts`, in two halves across two releases (add, then remove).

## Adding a permission

1. Add the code to `packages/contracts/src/permission.ts`.
2. Declare it on the route with `@RequirePermissions`.
3. Run `pnpm local:refresh` locally. Every deploy runs the system-roles release step, which gives the Administrator role every permission code the release knows. `pnpm check:permission-registry` fails when a code is outside the registry, and `pnpm check:route-authorization` fails when an admin route declares no permission.

## API compatibility

Follow the [evolution rules](/backend/contracts-and-validation#evolution-rules). Run `pnpm --filter @saha-textile/api check:openapi` after route changes.

## Translations

Add every key to both `en.json` and `bn.json`. `pnpm check:i18n-parity` enforces this; see [Languages](/maintenance/languages).

An icon-only admin action takes its hover name from a translation key. `pnpm check:icon-titles` fails the lint when one is missing.

## Security

- Run `pnpm audit` regularly.
- Rotate secrets through Infisical and a deploy with `rotate`, and at once after a suspected leak. See [Deploy and recovery](/deployment/deploy-and-recovery#secrets).
- Keep Docker base images pinned.

## Planned

Release checklists and payment-provider change procedures.
