---
title: Release Steps
description: The checks and refreshes every release runs before the apps switch, their JSON events, and how to run them locally.
status: implemented
audience: [operator, backend]
last_verified: '2026-12-12'
source_of_truth:
    - apps/api/src/release-steps.ts
    - packages/core-domain/src/release/release-steps.ts
    - packages/adapters-db-mongo/src/release/database-steps.ts
    - packages/adapters-db-mongo/src/release/data-migrations.ts
    - apps/api/src/search/search-release.ts
    - apps/api/src/insights/postal-places-release.ts
    - apps/api/src/accounts-templates/template-installs-release.ts
    - packages/adapters-db-mongo/src/release/postal-places-marker.ts
    - docker/production/bin/deploy.sh
    - package.json
---

# Release steps

One runner does every refresh a release needs, in order, before the new apps take traffic. A deploy runs it from the new release's image while the old release keeps serving. The first failed step stops the deploy before the switch.

## The steps

| Step (`step`)                                      | Runs          | What it does                                                                                                                                                                                                                                   |
| -------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| System roles and permissions (`system-roles`)      | every release | Adds missing system roles and permissions, then checks them. Never overwrites changes made in admin.                                                                                                                                           |
| Database indexes (`database-indexes`)              | when changed  | Creates indexes that the models declare and the database lacks, then checks them.                                                                                                                                                              |
| Data migrations (`data-migrations`)                | once each     | Runs each migration missing from the `releaseMigrations` ledger and records it there.                                                                                                                                                          |
| Law rule sets and templates (`accounts-templates`) | every release | Installs new law rule sets and newer law versions that change no recorded document; leaves the others waiting for a person (see [How rule sets and templates install](../accounts/accounts-templates.md#how-rule-sets-and-templates-install)). |
| Postal places (`postal-places`)                    | when changed  | Deploys only. Loads the order globe's postal places once per map version (see below).                                                                                                                                                          |
| Search index (`search-index`)                      | every release | See [Search index](../backend/search-index.md#search-at-release-time).                                                                                                                                                                         |

### Postal places

The Insights order globe places orders with the `postalPlaces` reference. A deploy loads it from the environment's own Spaces bucket:

1. It reads `maps/order-atlas/manifest.json`, which names the current map version.
2. When the `releaseMarkers` entry `postal-places:<version>` already records that version and the reference has places, the step is skipped.
3. Otherwise it streams `maps/order-atlas/<version>/postal-places.ndjson.gz` (private) from the bucket and replaces each country's places. Then it records the version and how many places were stored. A full load of about 1.1 million places takes about a minute.

If the bucket has no map files, or the environment has no Spaces settings, the step says so and the release goes ahead with the reference unchanged. Upload the files with `scripts/geo/upload-order-atlas.mjs`, and the next deploy loads them. A load that starts and fails stops the release, and the next deploy tries again. Orders already in the sales summaries are placed by the nightly refresh for the last 35 days; for older orders, use **Rebuild the figures** in Settings › Insights.

Data migrations live in `packages/adapters-db-mongo/src/release/data-migrations.ts`, each with an id such as `0001-media-profiles-and-versions`, which is its key in the ledger. `0022-purchases-at-a-location` gives purchase orders, entries and returns that name no location the default stock location, and sets the purchase settings' default delivery place to it when none is set ([Purchases at a location](../admin/purchases-and-stock.md#purchases-at-a-location)). `0023-website-stock-ships-online` places stock that has no location at the default stock location and works out each variant's free stock kept off the website, queueing the changed products for search ([Stock for the website](../admin/purchases-and-stock.md#stock-for-the-website)). `0027-variant-picture-version` writes `media.primaryVersionId: null` on variant pictures set before 17 Nov 2026, which had no version key, so the admin product page opens for them; a version that is set is never changed, and a second run writes nothing ([Adding a stored field](../backend/contracts-and-validation.md#adding-a-stored-field)). Write each change in two halves across two releases (add, then remove), so the previous release keeps working if a rollback is needed.

## Running it

| Where                | Command                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| Deploy               | `node dist/release-steps.js --postal-places --release <id>`, called by `deploy.sh` before the switch |
| This computer        | `pnpm local:refresh`                                                                                 |
| The local stack      | `pnpm stack:up` runs the same steps                                                                  |
| From the API package | `pnpm --filter @saha-textile/api release:steps`                                                      |

Options:

- `--json` prints one JSON event per line, for tools such as the Release Console.
- `--without-search` leaves the search step out, for a computer with no search engine running.
- `--postal-places` adds the postal places step. Only deploys pass it, so local runs and test stacks never load the 13 MB file. On this computer, `pnpm --filter @saha-textile/api postal-places:load` loads it from the map build.
- `--release <id>` names the release that the law rule sets step records its installs against. Deploys pass the release folder's name (`yyyymmdd-hhmmss-<commit>`); without it the id is `local-<yyyymmdd-hhmmss>`.

The runner exits with code 1 at the first failed step.

## JSON events

With `--json`, every line is one event:

```json
{
	"type": "release-step",
	"step": "database-indexes",
	"label": "Database indexes",
	"cadence": "when-changed",
	"phase": "done",
	"detail": "2 created",
	"at": "2026-11-10T07:39:55.635Z",
	"ms": 412
}
```

| Field     | Meaning                                                   |
| --------- | --------------------------------------------------------- |
| `phase`   | `start`, `run`, `check`, `done`, `skip` or `fail`         |
| `cadence` | `every-release`, `when-changed` or `once`                 |
| `detail`  | What the step found or did, in plain words                |
| `at`      | When the event happened                                   |
| `ms`      | Time since the step started, on `done`, `skip` and `fail` |
