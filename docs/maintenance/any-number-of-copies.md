---
title: Any Number of Copies
description: The guard rails that keep code right with any number of copies of each part, on one server or many.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-16'
source_of_truth:
    - scripts/check-single-copy.mjs
    - scripts/single-copy-allowlist.json
    - packages/adapters-db-mongo/src/once-per.ts
    - scripts/test-support/race.mjs
    - scripts/assert-no-duplicates.mjs
    - docker/two-copies/two-copies.compose.yaml
    - docker/two-copies/race-specs.json
    - docker/two-copies/ci-job.yml
---

# Any number of copies

Every part of the platform must stay correct with 1, 2 or N copies, on one server or several. Staging and production
already run two copies of the API and of the shop. Code that is right only while one copy runs is caught in four
places:

| Guard rail                | Where                                                                           | When                                  |
| ------------------------- | ------------------------------------------------------------------------------- | ------------------------------------- |
| `pnpm check:single-copy`  | `scripts/check-single-copy.mjs`, allowlist `scripts/single-copy-allowlist.json` | `pnpm lint`, `pnpm lint:shop`         |
| "Once per" unique indexes | `packages/adapters-db-mongo/src/once-per.ts` and its two tests                  | adapter tests                         |
| Race tests per claim      | `scripts/test-support/race.mjs`                                                 | the API and adapter tests that use it |
| Two of every part in CI   | `docker/two-copies/` and `scripts/assert-no-duplicates.mjs`                     | the two-copy job                      |

The mechanisms the guard rails point to live in `apps/api/src/infra/cluster`: timed jobs under a lease held in MongoDB,
start-up tasks that declare how they are safe twice, caches that hear about changes, shared request limits and a
readiness drain.

## `pnpm check:single-copy`

The check parses the shipping TypeScript of `apps/api/src` (the worker included), `apps/storefront/src` and every
`packages/*/src` with TypeScript's compiler, and lists each shape that goes wrong with more than one copy:

| Rule             | What it catches                                                                                                                                                                                               | Fix                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `timer`          | `setInterval`, a BullMQ `upsertJobScheduler`, or a `setTimeout` not known to be 2 s or less                                                                                                                   | F-LEASE                             |
| `hook`           | An `onApplicationBootstrap` or `onModuleInit` that does more than register a job, a start-up task or a listener                                                                                               | F-LEASE                             |
| `module-state`   | A top-level `let`/`var`, or a top-level Map, Set, array or object changed later; also a shop page-server plugin's variables                                                                                   | F-SIGNAL                            |
| `service-state`  | An API or adapter class changing a property after its constructor, unless typed `SignalledCache`, `ImmutableCache`, `SingleFlight` or `JobLease`                                                              | F-SIGNAL                            |
| `disk`           | `writeFile`, `appendFile`, `createWriteStream`, `mkdir`, `mkdtemp` or `os.tmpdir()`                                                                                                                           | P7                                  |
| `host`           | `localhost`, `127.0.0.1`, `::1`, `mongo:27017`, `redis:6379`, the ports 27017, 6379 and 7700, outside the config default files                                                                                | F-MONGO-SEEDS, F-REDIS, F-MEILI, P8 |
| `rate-limit`     | `@fastify/rate-limit` registered without `redis` or `store`, or a Map whose values count requests per window                                                                                                  | F-LIMIT                             |
| `unkeyed-effect` | A Gmail import, refund, cancel, ledger post, card insert, coupon use, draft, message send or model insert reached from a timer or job handler in the same file, with no key argument and outside a `claim…()` | F-CLAIM                             |
| `startup-task`   | A start-up task registered without `safeTwice`, or with a value other than `keyed`, `versioned`, `lease` or `read`                                                                                            | F-LEASE                             |

The fix ids are those of the many-copies design (NCOPY-DESIGN §2.3); P7 is "no local disk" and P8 is "every part found
by name". Tests, test helpers, seeds, `scripts/` folders, the gateway simulator and the Release Console (one per server
by design) are not read. The shop's browser code is read for module state, disk and hosts only, since its timers and
component state live in each visitor's browser. The cluster helpers' own folder is exempt from the timer, hook and
service-state rules: their timers, registries and drain flag are the mechanism, held per copy by design.

```sh
pnpm check:single-copy                          # report mode: prints every finding, writes the report, exits 0
node scripts/check-single-copy.mjs --strict     # exits 1 on any finding the allowlist does not hold
node scripts/check-single-copy.mjs --list       # every finding, as JSON
node scripts/check-single-copy.mjs --prune      # allowlist entries nothing matches any more
```

Report mode writes `.claude/droplet-build/single-copy-report.md`: totals by rule and by builder, where each problem of
NCOPY-DESIGN §1 is found (or why the check cannot see it), and every finding with its file, line, symbol and fix.

### The allowlist

Each entry of `scripts/single-copy-allowlist.json` names a `file`, a `rule` and a `symbol` (`Class.member`, a function or
a variable), with the `fix` id and the NCOPY id it belongs to, and either:

- `mover`: the builder fixing it; delete the entry when the fix lands; or
- `reason`: why it may stay (a request timeout, a per-copy connection handle, a build-time tool), with `maxStaleness`
  for a cache and `acceptedBy` for who accepted it.

A finding matches an entry with the same file, rule and symbol, one entry per finding, so edits elsewhere in a file never
trip it while a second timer in the same method does. The file's `ncopy` object lists every problem of NCOPY-DESIGN §1
and explains those that are not in code (deploy scripts, Nginx, compose) or not a code shape.

## "Once per" unique indexes

Every rule of the form "one card per order line", "one coupon use per order", "one draft per rent day" is a unique
index, so two copies racing end with one row and a duplicate-key answer the code treats as already done. A claim or a
lease can lapse while a slow holder still works; the index cannot.

`packages/adapters-db-mongo/src/once-per.ts` lists each rule: its words, collection, key and partial filter, and
`guarded: true` for an index its own release step builds once the data allows it (`guarded-indexes.ts`). New "once per"
code adds its line there. Two tests check the list:

- `test/once-per.unit.test.ts` finds each rule among the schemas' declared indexes and the guarded ones;
- `test/once-per-indexes.persistence.test.ts` runs the release's index steps on an empty test database
  (`RUN_DB_IT=1`) and finds each index really built.

A rule keyed by `_id`, such as a job lease per job name, is unique by nature and needs no line.

## Race tests per claim

`scripts/test-support/race.mjs` (types in `race.d.mts`) runs N callers at the same moment, the way N copies would. The
API's and the adapters' tests import it by relative path:

```ts
import { expectOnce, expectOneWinner } from '../../../scripts/test-support/race.mjs';

// Two copies claim one message: exactly one gets it.
await expectOneWinner(2, (index) => repository.claim(id, `copy-${index}`, 30_000));
// Two copies issue one order's cards: one card for the line.
await expectOnce(() => GiftCardModel.countDocuments({ orderId, lineId }), 'sold gift card for the line');
```

| Function                                  | What it does                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `raceAtOnce(n, call)`                     | Sets up every caller, lets all go together, and reports how each ended                                                                |
| `expectOneWinner(n, call, { won, lost })` | Fails unless exactly one caller wins; a win is a truthy value by default; a duplicate-key error is a fair loss, any other error fails |
| `expectOnce(read, what)`                  | Fails unless `read()` counts exactly one effect                                                                                       |
| `isDuplicateKeyError(error)`              | MongoDB's duplicate key answer, by code, message or cause                                                                             |

Each caller should be its own service instance on the one test database, outside any session.

## Two of every part in CI

The job "Business flows with two of every part" runs the business flows with two copies of the API, worker, shop and
admin, and every timed job 60 times as often (`JOB_SPEED=60`), so the copies' rounds collide many times in one run.

| File                                        | What it holds                                                                                                                            |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `docker/two-copies/two-copies.compose.yaml` | Layered over the production compose: two copies of each app part, `JOB_SPEED=60`, each API copy on its own loopback port (14001, 14002)  |
| `docker/two-copies/race-specs.json`         | The browser suites to run through the edge, the races between the two API copies with what each must leave, and the checks after the run |
| `docker/two-copies/ci-job.yml`              | The job, and the steps it needs before it joins `.github/workflows/ci.yml`                                                               |
| `scripts/assert-no-duplicates.mjs`          | The read-only database checks after the run                                                                                              |

`scripts/assert-no-duplicates.mjs` reads the database the run used (`MONGODB_URI`, `MONGODB_DB_NAME`) and fails when any
check finds rows:

- one live sold gift card per order line;
- each coupon's use count equals its use rows;
- one stored Contact Us message per Gmail message;
- one voucher draft per key, one voucher per idempotency key, one payment per gateway reference;
- no two sent messages for one key;
- no two runs of one timed job overlap (`jobRuns`).

It only reads, so it can also check a staging database for duplicates made before a fix.

The job lives outside `.github/workflows` until it can pass. `ci-job.yml` lists what it needs first: a stack mode for
the production proof that layers the override and writes the run's addresses, Playwright's client certificate for the
edge and a `races` project, the race specs marked "to write", the worker honouring `JOB_SPEED`, and the many-copies
fixes on dev.
