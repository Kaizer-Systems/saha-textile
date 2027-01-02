---
title: Maintenance overview
description: Routine maintenance for dependencies, schemas, permissions and translations.
status: implemented
audience: [frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - package.json
    - apps/api/package.json
    - packages/adapters-db-mongo/src/release/data-migrations.ts
    - scripts/check-i18n-parity.mjs
    - scripts/check-icon-titles.mjs
    - scripts/check-single-copy.mjs
    - scripts/check-query-fields.mjs
    - scripts/check-steps-read-inside.mjs
    - scripts/check-saves-whole.mjs
    - scripts/check-permission-registry.mjs
    - apps/api/src/locations/place.decorator.ts
---

# Maintenance overview

This section is for developers and operators who keep the platform in order between features. This page describes the routine maintenance: upgrading dependencies, changing schemas, adding permissions and translations, and the checks that keep law values, copies and secrets in order.

## Pages in this section

| Page                                                      | What it answers                                                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [Languages and Bengali text](/maintenance/languages)      | How the shop and the admin get one list of languages, and which rules Bengali text, names and numbers follow |
| [Any number of copies](/maintenance/any-number-of-copies) | Which guard rails keep code right with any number of copies of each part, and how a race test proves it      |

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
3. Regenerate the database catalogue; see [Generated catalogue](/database/transactions-and-generation#generated-catalogue).
4. Run `pnpm local:refresh` locally. A deploy reconciles indexes and runs pending data migrations itself, in its [release steps](/deployment/release-steps). `pnpm mongo:reconcile-indexes` runs the index step alone.
5. For a change to existing data, add a migration to `packages/adapters-db-mongo/src/release/data-migrations.ts`, in two halves across two releases (add, then remove).

## Adding a permission

1. Add the code to `PERMISSION_CODES` in `packages/contracts/src/permission-codes.ts`, in alphabetical order; its resource and action are declared in `packages/contracts/src/permission.ts`. Raise the count in `packages/contracts/test/permission.test.ts`.
2. Declare it on the route with `@RequirePermissions`.
3. Give the route its place mark from `apps/api/src/locations/place.decorator.ts`: `@AtPlace`, `@PlaceNamed`, `@WithinReach` or `@EveryPlaceOnly` for a route that reads or changes a location's records, or `@NotPlaceBound('<why>')` for one that belongs to the whole company. `apps/api/test/place-marks.test.ts` fails on an admin route with no mark.
4. Run `pnpm local:refresh` locally. Every deploy runs the system-roles release step, which gives the Administrator role every permission code the release knows. `pnpm check:permission-registry` fails when the registry and the codes the admin menu uses differ; a code that only the server checks goes in `SERVER_ONLY_PERMISSION_CODES` in `permission.ts`, with its reason. Add the code to the menu entry it opens, or to that list. `pnpm check:route-authorization` fails when an admin route declares no permission, unless the script lists the route as one a role alone opens, with its reason.

## API compatibility

Follow the [evolution rules](/backend/contracts-and-validation#evolution-rules). After a route change, run `pnpm --filter @saha-textile/api generate:openapi`: it builds the API, writes the OpenAPI document and checks it. `check:openapi` alone only reads the document written last.

## Translations

Add every key to both `en.json` and `bn.json`. `pnpm check:i18n-parity` enforces this; see [Languages and Bengali text](/maintenance/languages).

An icon-only admin action takes its hover name from a translation key. `pnpm check:icon-titles` fails the lint when one is missing.

## Law values

A law value never sits in code: time limits, rates and rate lists, thresholds, legal dates and States live in dated rule data read by the document's own date, and a State comes from the GST registration, the location or the employee. `pnpm check:law-values` (part of `pnpm lint`) reads the git-tracked shipping source under `apps/*/src` and `packages/*/src` with TypeScript's scanner and fails on a new one:

| Kind    | What it catches                                                                                                                                                                                                           |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state` | A GST State code (01–38) as a string literal on a line about a State, such as `stateCode: shop.stateCode ?? '19'`                                                                                                         |
| `date`  | An ISO date as a string literal, such as `'2026-11-30'` or `'2026-04-01T00:00:00Z'`                                                                                                                                       |
| `rate`  | A `*_RATE`, `*_RATES`, `*_PERCENT` or `*_PCT` constant, `* 0.18`, `* 18 / 100` or a share of an amount such as `profit * 0.9`, or `max(28)` on a rate                                                                     |
| `limit` | A constant named `*_LIMIT*`, `*_ABOVE*`, `*_CAP*` or `*_FROM_INR` holding a number of four or more digits, or an amount such as `600_000` that a line about money compares with, takes the higher or lower of, or returns |

Tests, the dated rule data itself (`packages/core-domain/src/templates`, the turnover limits beside the registration checks, the professional tax starting sets), sample and seed data, and the tools that handle no tax law (Release Console, developer portal, gateway simulator) are left out. Known cases are in `scripts/law-values-allowlist.json`, each with its path, kind, line text and reason. An entry whose reason starts with LAW is a law value that belongs in rule data. A finding passes when its path, kind and line text match an entry, so edits elsewhere in a file never trip it. When a value moves into rule data, delete its entry (`node scripts/check-law-values.mjs --prune` lists entries that match nothing). A line that only looks like a law value, such as a sample row, can carry `law-values:allow` with the reason.

## Any number of copies

Code must stay right with any number of copies of each part. `pnpm check:single-copy` (part of `pnpm lint` and CI) refuses timers
outside the lease registry, start-up work, state held in one copy, local disk, fixed hosts, per-copy limits and
unclaimed effects in timed jobs; see [Any number of copies](/maintenance/any-number-of-copies) for its rules, the "once
per" index list, the race helper and the two-copy CI job.

## Query filters

The Mongo connection drops, without an error, a filter on a path the model's schema does not declare, and the query then matches every document. `pnpm check:query-fields` (part of `pnpm lint` and CI) reads every query on a model in `packages/adapters-db-mongo` and fails when a filter names an undeclared path, or cannot be read. When it fails, declare the field on the schema with its stored type, or correct the filter; a path that is free-form on purpose says so on the query with `.setOptions({ strictQuery: false })`. A field of a list with its own schema (`lines.sku`) follows that schema's setting, not the model's. [Engineering standards](../governance/engineering-standards.md#a-query-filters-only-on-fields-its-model-declares) gives the rule in full.

| Command                                        | What it does                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------- |
| `pnpm check:query-fields`                      | Builds the adapter's dependencies, then fails on any finding                |
| `node scripts/check-query-fields.mjs --list`   | Every finding and every allowlisted one, as JSON                            |
| `node scripts/check-query-fields.mjs --sites`  | Every query read: file, line, model, method and the keys cast               |
| `node scripts/check-query-fields.mjs --writes` | Fields a write names that a strict schema does not declare; never a failure |
| `node scripts/check-query-fields.mjs --prune`  | Allowlist entries that match nothing                                        |

A list of `{ model, path }` that a query walks (the media owner registry) is named in the script's `REGISTRIES`, and each of its entries is cast on its own model.

## What a step reads and saves

A step (`withTransaction`) is saved whole or not at all, and it runs again when another step changed a row it writes. Both hold only for reads and saves that carry the step's session. `pnpm check:steps-read-inside` (part of `pnpm lint` and CI) follows every step of the API to the store methods it calls and fails when a query there carries none, or when two of them are sent side by side on the session, which takes one at a time. When it fails, put the step on the query (`.session(sessionFrom(context) ?? null)` on a read, `{ session: sessionFrom(context) }` on a write) and await a step's reads one after the other, a list with `readEach`. Where nothing can be lost, the place stands in `scripts/reads-outside-steps.json` with its reason. To add one:

1. Take the two names from the finding: the store method, and the API function that calls it in a step.
2. Under `places`, add the function to the store method's entry when its reason holds there too. Else add an entry:

    ```json
    {
    	"store": "MongoCashMoveRepository.list",
    	"in": ["CashService.takeFromBox"],
    	"reason": "The box has its turn first, so a second payment out of it waits."
    }
    ```

3. Say in the reason what happens when somebody else saves at that moment, not what the function does.
4. Run the check again. The person who reviews the change reads the reason.

It also refuses waiting work that is handed over inside a step (`WaitingMessages.send`), wherever the call stands: the work would begin before the step is saved, also when the step is undone. For that there is no entry: call it after the step.

`everywhere` holds the store methods that no step decides by against somebody else (who is asking, a setting), and names no function. `together` holds the functions whose `Promise.all` looks as if it asked twice at once and doesn't, with no store method. An entry that nothing matches any more fails too, and is deleted with the change that ended it. `node scripts/check-steps-read-inside.mjs --all` prints every place found, listed or not, as JSON. [Transaction rules](/database/transactions-and-generation#transaction-rules) gives the rule in full.

## What is saved in one step

An operation is saved whole or not at all. `pnpm check:saves-whole` (part of `pnpm lint` and CI) works out for every function of the API how often one way through it saves. A transaction counts as one save however much is saved in it, and so does one query outside a transaction. It follows the calls through services, ports and the functions handed on; of an `if` and its `else` the longer one counts. It fails in two cases:

| Kind      | What was found                                             |
| --------- | ---------------------------------------------------------- |
| `several` | Two saves or more, one after the other, each by itself     |
| `each`    | One save made again for each row of a list, each by itself |

The finding names the two places and the way that leads to them: a route, a timed job, a command or a release step. When it fails, put one `withTransaction` round all of it and hand the context on to every store method. For a setting and its line in the edit log, use `SettingsLog.step`. A mail, a payment, a file or a search index can't be undone: write a queued job in the transaction, or claim the item first and send its key.

Rows written down in a step for another system, and handed over after it, are no second save. The check (`scripts/kept-rows.mjs`) accepts the hand-over only where the code shows all three:

- a list of rows is written in the step, every one of them with that step's own context (`WaitingMessages.keep`, or `WaitingMediaJobs.keep` in front of it);
- the step gives back that very list, itself or through the functions between;
- `send` is given the list by its name, and nothing was added to it or changed in it on the way.

It refuses a row made after the step, one never kept or kept without the step's context, one sent before the step, a loop over other rows, and a save written inside the brackets of `send(…)`: with an optional service (`this.follows?.send(await save())`) such a save never runs. A single row kept by itself isn't followed, and its function gives its reason in the list. A `send` that stands inside a step is refused by `check:steps-read-inside`.

Where a stop between two saves loses nothing, name the function in `scripts/saves-not-whole.json`, under `several` or `each`, with the reason:

```json
{
	"in": ["nightlySearchCheck"],
	"reason": "The nightly check asks for each difference it finds, and the next night finds what is left."
}
```

A save that stands for itself, such as a list written at its first reading, goes under `byItself` with its reason: it then counts for nobody who calls it.

The places older than the check stand under `toDo`, by the part of the code they belong to, each with how often it saves. That list only gets shorter. A new place is refused, and so is an older one that saves more often than its number says. After a repair, `node scripts/check-saves-whole.mjs --tidy` takes the places off; it never adds one.

The Release Console's API is read the same way, by `ConsoleStore.step` in place of `withTransaction`. Its reasons stand in a list of their own, `scripts/console-saves-not-whole.json`, which holds no `toDo`.

Say in the reason what a server that stops between the two saves leaves behind, and what puts it right. An entry that nothing matches any more fails too, and is deleted with the change that ended it. `node scripts/check-saves-whole.mjs --all` prints every place found, listed or not, as JSON.

## Security

- Run `pnpm audit` regularly, and `pnpm audit --prod` for what ships. Read the release notes for a change of behaviour, then take the fixed version by the first of these that works:
    1. A package the repository asks for itself: raise it in that `package.json`.
    2. A package that comes through another one and whose asker allows the fixed version: `pnpm update -r --depth Infinity --no-save <package>` changes the lock file alone.
    3. An asker that still names the old version: raise the asker, or else name the fixed version under `overrides` in `pnpm-workspace.yaml` with its reason, and take the entry out once the asker moves on.
- pnpm takes no version younger than a day, so that a harmful release is found before it is installed. Leave that setting alone; a fix that is hours old waits. The exact versions under `minimumReleaseAgeExclude` in `pnpm-workspace.yaml` are the only exceptions.
- Rotate secrets through Infisical and a deploy with `rotate`, and at once after a suspected leak. See [Deploy and recovery](/deployment/deploy-and-recovery#secrets).
- Keep Docker base images pinned.

## Limitations

There is no written release checklist and no written procedure for changing a payment provider.

## Where to go next

- [Engineering standards](/governance/engineering-standards): every repository guard, what its failure means and how to put it right.
- [Release steps](/deployment/release-steps): what a deploy does with indexes, data migrations and system roles.
- [Secrets and configuration](/operations/secrets-and-configuration): rotating a secret.
- [Commands](/reference/commands): every command named on this page, by task.
