---
title: Any number of copies
description: The guard rails that keep code right with any number of copies of each part, on one server or many.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - scripts/check-single-copy.mjs
    - scripts/single-copy-allowlist.json
    - packages/adapters-db-mongo/src/once-per.ts
    - scripts/test-support/race.mjs
    - scripts/assert-no-duplicates.mjs
    - docker/two-copies/two-copies.compose.yaml
    - docker/two-copies/race-specs.json
    - .github/workflows/ci.yml
    - .github/workflows/two-copies-nightly.yml
    - e2e/stack/run.mjs
    - e2e/stack/copies-proxy.mjs
    - e2e/two-copies/copies.ts
    - e2e/two-copies/selling.ts
    - scripts/test-support/plug-puller.mjs
    - scripts/split-server/run.mjs
    - docker/split-server/layout.yaml
---

# Any number of copies

Every part of the platform must stay correct with 1, 2 or N copies, on one server or several. Redis runs as one main
with up to three standbys and three Sentinels on three servers (`docker/production/layouts/README.md`,
"Redis standbys and Sentinels"): code reaches it only through `createRedisClient`, which follows the Sentinels. Production
runs two copies of the API and of the shop, and staging one of each on its 4 GB server. Code that is right only while one copy runs is
caught in four places:

| Guard rail                | Where                                                                           | When                                  |
| ------------------------- | ------------------------------------------------------------------------------- | ------------------------------------- |
| `pnpm check:single-copy`  | `scripts/check-single-copy.mjs`, allowlist `scripts/single-copy-allowlist.json` | `pnpm lint`, `pnpm lint:shop`, CI     |
| "Once per" unique indexes | `packages/adapters-db-mongo/src/once-per.ts` and its three tests                | adapter tests                         |
| Race tests per claim      | `scripts/test-support/race.mjs`                                                 | the API and adapter tests that use it |
| Two of every part in CI   | `docker/two-copies/` and `scripts/assert-no-duplicates.mjs`                     | the two-copy job                      |

The mechanisms the guard rails point to live in `apps/api/src/infra/cluster`: timed jobs under a lease held in MongoDB,
start-up tasks that declare how they are safe twice, caches that hear about changes, shared request limits and a
readiness drain. Which copy ran each timed job, when and how it ended is on the Release Console's **Run › Data ›
Schedules**; a run whose copy was killed shows there as cut short, written by the copy that took it over.

## `pnpm check:single-copy`

The check parses the shipping TypeScript of `apps/api/src` (the worker included), `apps/storefront/src` and every
`packages/*/src` with TypeScript's compiler, and lists each shape that goes wrong with more than one copy:

| Rule             | What it catches                                                                                                                                                                                                                                                                      | Fix                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| `timer`          | `setInterval`, a BullMQ `upsertJobScheduler`, a `setTimeout` not known to be 2 s or less, or a shorter one whose callback reaches a write in the same file (a call that is not a read on something the class was given, or a write on a store): it is lost when the copy stops first | F-LEASE                             |
| `hook`           | An `onApplicationBootstrap` or `onModuleInit` that does more than register a job, a start-up task or a listener                                                                                                                                                                      | F-LEASE                             |
| `module-state`   | A top-level `let`/`var`, or a top-level Map, Set, array or object changed later; also a shop page-server plugin's variables                                                                                                                                                          | F-SIGNAL                            |
| `service-state`  | An API or adapter class changing a property after its constructor, unless typed `SignalledCache`, `ImmutableCache`, `SingleFlight` or `JobLease`                                                                                                                                     | F-SIGNAL                            |
| `disk`           | `writeFile`, `appendFile`, `createWriteStream`, `mkdir`, `mkdtemp` or `os.tmpdir()`                                                                                                                                                                                                  | P7                                  |
| `host`           | `localhost`, `127.0.0.1`, `::1`, `mongo:27017`, `redis:6379`, the ports 27017, 6379 and 7700, outside the config default files                                                                                                                                                       | F-MONGO-SEEDS, F-REDIS, F-MEILI, P8 |
| `rate-limit`     | `@fastify/rate-limit` registered without `redis` or `store`, or a Map whose values count requests per window                                                                                                                                                                         | F-LIMIT                             |
| `unkeyed-effect` | A Gmail import, refund, cancel, ledger post, card insert, coupon use, draft, message send or model insert reached from a timer or job handler in the same file, with no key argument and outside a `claim…()`                                                                        | F-CLAIM                             |
| `startup-task`   | A start-up task registered without `safeTwice`, or with a value other than `keyed`, `versioned`, `lease` or `read`                                                                                                                                                                   | F-LEASE                             |

The **Fix** column is the id the check prints with each finding:

| Fix id                                | What to do                                                                                                                                                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `F-LEASE`                             | Run the timer or handler as a timed job under a lease (`defineJob`), and start-up work as a start-up task that declares `safeTwice` (`defineStartupTask`). A write that follows another one goes in its transaction, or on a queue written there |
| `F-SIGNAL`                            | Hold the state in a cache that hears about changes (`SignalledCache`) or one that never changes (`ImmutableCache`)                                                                                                                               |
| `F-CLAIM`                             | Claim the item, or carry a key, before the effect, so a second run does nothing                                                                                                                                                                  |
| `F-LIMIT`                             | Count the requests in the shared store, not in the copy                                                                                                                                                                                          |
| `F-MONGO-SEEDS`, `F-REDIS`, `F-MEILI` | Reach MongoDB, Redis and Meilisearch through their configured connections, never a fixed address                                                                                                                                                 |
| `P7`                                  | Keep nothing on a server's own disk                                                                                                                                                                                                              |
| `P8`                                  | Reach every part by its configured name                                                                                                                                                                                                          |

[Many copies of the API](../backend/many-copies.md) describes the helpers.

Tests, test helpers, seeds, `scripts/` folders, the gateway simulator and the Release Console (one per server
by design) are not read. The shop's browser code is read for module state, disk and hosts only, since its timers and
component state live in each visitor's browser. The cluster helpers' own folder is exempt from the timer, hook and
service-state rules: their timers, registries and drain flag are the mechanism, held per copy by design.

```sh
pnpm check:single-copy                          # exits 1 on any finding the allowlist does not hold
pnpm report:single-copy                         # prints every finding, writes the report, exits 0
node scripts/check-single-copy.mjs --list       # every finding, as JSON
node scripts/check-single-copy.mjs --prune      # allowlist entries nothing matches any more
```

`pnpm lint` and CI run the check, so a new finding stops the change until it uses the cluster helpers or is allowlisted
with its reason. `pnpm report:single-copy` writes `.claude/droplet-build/single-copy-report.md`: totals by rule and by
mover, where each problem in the allowlist's `ncopy` list is found (or why the check cannot see it), and every finding
with its file, line, symbol and fix.

### The allowlist

Each entry of `scripts/single-copy-allowlist.json` names a `file`, a `rule` and a `symbol` (`Class.member`, a function or
a variable), with the `fix` id, the `ncopy` id of the known problem it belongs to when it has one, and either:

- `mover`: who is moving the code onto the cluster helpers; the entry is deleted with that change; or
- `reason`: why it may stay (a request timeout, a per-copy connection handle, a build-time tool), with `maxStaleness`
  for a cache and `acceptedBy` for who accepted it.

A finding matches an entry with the same file, rule and symbol, one entry per finding, so edits elsewhere in a file never
trip it while a second timer in the same method does. The file's `ncopy` object lists the known many-copy problems by
id (`N-…` with two copies, `A-…` with more copies on one server, `S-…` across servers), each with its title and how
it is handled, including those that are not in code (deploy scripts, Nginx, compose) or not a code shape.

## "Once per" unique indexes

Every rule of the form "one card per order line", "one coupon use per order", "one draft per rent day" is a unique
index, so two copies racing end with one row and a duplicate-key answer the code treats as already done. A claim or a
lease can lapse while a slow holder still works; the index cannot.

`packages/adapters-db-mongo/src/once-per.ts` lists each rule: its words, collection, key and partial filter, and
`guarded: true` for an index its own release step builds once the data allows it (`guarded-indexes.ts`). New "once per"
code adds its line there. Three tests check the list:

- `test/once-per.unit.test.ts` finds each rule among the schemas' declared indexes and the guarded ones;
- `test/once-per-indexes.persistence.test.ts` runs the release's index steps on an empty test database
  (`RUN_DB_IT=1`) and finds each index built;
- `test/lookups-use-their-index.persistence.test.ts` checks that a lookup by such a key reads one row. The partial
  filter of a new key is `IS_TEXT`, never `$type` ([why](../database/current-adapter-map.md#partial-indexes-and-the-lookups-they-answer)).

A rule keyed by `_id`, such as a job lease per job name, is unique by nature and needs no line.

### Turns

Some steps judge by many rows at once, so no unique key can keep two of them apart: the balance of a cash box, or where
every old address leads. Such a step writes one named row of `cashTurns` in its own transaction and reads what it judges
by in that same transaction. Of two steps at the same moment, on one copy or on two, the database lets one through and
runs the other again on what the first one saved.

| Turn                                | What the steps judge by, one after the other                                                                                                                                                                                                                                     |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ledger:<ledger>`                   | What a cash box should hold: a payment out of it, and an entry of an earlier day in it                                                                                                                                                                                           |
| `account:<business>`                | What a business owes and is owed                                                                                                                                                                                                                                                 |
| `books-month:<month>`               | Whether a month of the books takes an entry: each entry dated in it, a change of its locks, a return that covers it marked filed and the close of its year. With the books' first month goes the month of the day before, where the opening balances and the opening stock stand |
| `ledger-role:<role>`                | Which ledger plays a role in the books: the role given to a ledger by a person or a chart template, and its ledger made at the first use                                                                                                                                         |
| `gst-returns:<registration>`        | The papers of a GST return being closed, and those issued under its GSTIN meanwhile                                                                                                                                                                                              |
| `stockCount`                        | A stock count being posted, and goods counted before their bill was entered                                                                                                                                                                                                      |
| `openingStock`, `broughtInBalances` | The day the books start, and the balances brought in from before it                                                                                                                                                                                                              |
| `attendance:<month>`                | Whether a month of attendance is locked, and what its days say: the lock, and every mark, change, request and penalty of the month                                                                                                                                               |
| `leave:<employee>`                  | The days of leave a person has left: each request for their leave, whoever asks for it                                                                                                                                                                                           |
| `storeLocations`                    | Which place in the list of stores is the last: each new store                                                                                                                                                                                                                    |
| `companyKind`                       | The kind of business: a save that changes it, and the books being set up for it                                                                                                                                                                                                  |
| `home-state`                        | The State of the shop's GSTIN: the save that changes it, and each supplier or business saved with a tax type worked out from it                                                                                                                                                  |
| A payee's day, a buyer's day        | The limits on cash paid to, or taken from, one person on a day                                                                                                                                                                                                                   |
| `old-addresses`                     | Where every old address leads; taken only when a product, category or post changes its address or takes one that has a row, or a row on **Redirects** is saved or removed                                                                                                        |

A new turn is listed here and in the comment at the top of `once-per.ts`.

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

The job "Business flows with two of every part" (`two-copies` in `.github/workflows/ci.yml`, on every pull request)
runs the browser suite with two copies of the API, storefront and worker, and every timed job 60 times as often
(`JOB_SPEED=60`), so the copies' rounds collide many times in one run. It runs on the e2e stack, like the browser job:

```sh
pnpm e2e:stack -- --two-copies
```

| Part            | With `--two-copies`                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| API             | Two copies on 4101 and 4102, behind a round-robin front on 4000 (`e2e/stack/copies-proxy.mjs`)                              |
| Storefront      | Two copies on 4211 and 4212, behind a front on 4210, which the TLS proxy on 4200 forwards to                                |
| Worker          | Two copies                                                                                                                  |
| Timed jobs      | `JOB_SPEED=60` on every API and worker copy                                                                                 |
| Shared keys     | A throwaway `SHOP_SERVER_TOKEN` for the API and the shop (shared critical CSS), `OPS_TOKEN`, and `EDOC_KEYS_KEY` when unset |
| After the suite | The gateway round (both copies on the gateway simulator), the races, then the duplicate checks                              |

The ports are the ones a run uses unless its settings name others (`E2E_API_COPY_PORTS`, `E2E_STOREFRONT_COPY_PORTS`
and the rest, listed in [Readiness, observability, and verification](../backend/readiness-testing-and-observability.md#test-layers)).
The shop's server reaches the API on the stack's own address (`ST_API_INTERNAL_URL`), one copy or two. After the stack,
the job runs the two-server search copies test (`RUN_SEARCH_COPIES_IT`) against a second Meilisearch service on 7701.

The front hands each new connection to the next copy and skips a copy that refuses, as the edge does. It is test
support: nothing shipped imports it. Without `--two-copies` the stack runs one copy of each part.

### The races

The races live in `e2e/two-copies/*.race.spec.ts` and run only in Playwright's `races` project, which exists when
`E2E_API_COPIES` names each API copy's address. Every other project ignores them. A race signs the test administrator in
through the API once (sessions live in MongoDB, so the cookies open every copy) and sends its requests to the copies
directly, at the same moment where the race needs it. `docker/two-copies/race-specs.json` lists each race with its spec
file and what it must leave; a race that waits for code or for a test step is marked `fixme` with what it waits
for, so it still shows in every run.

| Race                           | Checks                                                                                                                                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `limits-across-copies`         | One caller's requests to each copy in turn draw down one count                                                                                                                                                                |
| `bundle-preview-across-copies` | A preview code made on one copy swaps on the other; one code swapped twice opens one preview                                                                                                                                  |
| `recurring-entry-rounds`       | An entry due today gets one draft while both copies run the round                                                                                                                                                             |
| `search-word-across-copies`    | A search word saved on one copy works on the other; the check that the other copy's product documents carry it is marked `fixme`                                                                                              |
| `contact-message-rounds`       | One Contact Us message is imported once while both copies run the round, once when Gmail's answer is lost, and once at the shop's own address while no mailbox is chosen (the gateway simulator's stand-in Gmail counts them) |
| `ccavenue-return-and-notice`   | CCAvenue's return to one copy and its notice to the other: one payment, coupon use, gift card and Order confirmed                                                                                                             |
| `paypal-webhook-beside-return` | PayPal's webhook to one copy beside the buyer's return to the other: one capture, one payment                                                                                                                                 |
| `money-actions-twice`          | A refund to the card or the wallet, a payment request's cancel, and a payment landing on a staff cancel, each sent to both copies                                                                                             |
| `settings-seen-by-both`        | E-invoice status, sale prices and the online warehouse seen by the other copy within 25 s                                                                                                                                     |

The money races pay at the gateway simulator and post the gateway's answer to the copy they choose, since the
simulator itself knows only the front. `e2e/two-copies/selling.ts` holds what they share: the shop set up to sell,
seeded shoppers signed in through the API with the stack's fixed one-time code, admin orders, and the simulator's
pages and webhooks. A race that exposes a known fault is marked as an expected failure (`test.fail`) with the
fault in words. Playwright reports it as passing unexpectedly when the fault is gone, and the mark is then removed.

### The nightly drill

`.github/workflows/two-copies-nightly.yml` runs the same stack with the pull-the-plug drill:

```sh
pnpm e2e:stack -- --two-copies --pull-the-plug
```

During the browser suite, every 20 to 40 seconds one API, worker or storefront copy is killed outright and started
again 3 seconds later (`scripts/test-support/plug-puller.mjs`), one copy at a time, as a crash and a container's
restart policy would. The suite gets two retries for a request cut with its copy. After the drill the races and the
duplicate checks run as usual, with `--after-drill`: no photo may still be waiting for its versions 10 minutes later.

### The split-server run

The same workflow's `split-server` job runs the production images on three stand-in servers on one machine, nightly and on every pull request or push that changes a layout (`docker/production/layouts/**`,
`scripts/deploy/layout/**`):

```sh
pnpm split-server:proof                                   # build, deploy, drill, check, tear down
pnpm split-server:proof -- --drills=freeze,cut-off --keep # some drills only; leave the servers running
pnpm split-server:proof clean                             # remove what a run left behind
```

Each server of `docker/split-server/layout.yaml` is a Docker host of its own inside a privileged container
(`docker/split-server/server.Dockerfile`), on one stand-in private network at a fixed address that is its
`PRIVATE_IP`, so the layout's compose files publish the link's ports and the edge's health listener unchanged. A
registry on that network stands in for GHCR. The run writes one whole release folder with throwaway values and the
test database `saha_textile_split_e2e`, lets `plan-layout.mjs prepare` cut it into each server's release (the
Infisical folders it reads are written by the run), and runs the waves of `waves.txt` inside each server with
`bin/deploy-wave.sh`. Then it loads the demo catalogue, rebuilds the search copies and makes the first administrator.

| Server  | Parts                                   |
| ------- | --------------------------------------- |
| split-a | mongo, redis, search, api, shop, admin  |
| split-b | mongo, redis, search, api, worker, shop |
| split-c | mongo, api, worker, shop, admin         |

| Drill           | What it does                                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `copies`        | Three random API, worker or shop copies killed outright, each started 3 s later                                         |
| `mongo-primary` | The database's primary stopped; a new primary must be elected within 60 s and take a write                              |
| `redis-main`    | Redis's main stopped; a standby must be the main within 45 s, and the old main a standby again within 60 s of its start |
| `whole-server`  | One server stopped, then started                                                                                        |
| `freeze`        | One server paused, then unpaused                                                                                        |
| `edge`          | One server's edge Nginx stopped, then started                                                                           |
| `cut-off`       | One server cut off the private network, then joined again at its address                                                |

Redis runs a main and a standby (split-a, split-b) with three Sentinels, one per server. A layout whose Redis has no
standby marks `redis-main` as waiting, and its drills that take a whole server away never pick Redis's server. A move
takes 5 to 9 s. When it takes longer than 15 s or fails, the drill prints what each Sentinel wrote about it. `+tilt`
there means that the Sentinel stood still for more than 2 s and decides nothing for 30 s: here all three share one
machine and can stand still together, while on three servers the other two decide in the usual time. After
each drill the run checks the shop's pages and search through the other servers' edges (each edge only for the
public parts it answers for) while it holds, every edge again after it is put right, and, for a server taken away,
the watchers' votes in `serverWatches` (at least two see it unwell, at the latest a minute after the drill's hold, then
none) and what each watcher decided, in its scaler's `state.json`: it would take that server out of the rotation, and
no other one. At the end,
`assert-no-duplicates.mjs --after-drill` reads the database through a door on the first server: nothing done twice,
and every photo job finished within 10 minutes. The watchers cannot reach Cloudflare here, so the rotation call itself
is left to the server scaler's own tests.

### The duplicate checks

`scripts/assert-no-duplicates.mjs` reads the database the run used (`MONGODB_URI`, `MONGODB_DB_NAME`) and fails when any
check finds rows:

- one live sold gift card per order line;
- each coupon's use count equals its use rows;
- one stored Contact Us message per Gmail message;
- one voucher draft per key, one voucher per idempotency key, one payment per gateway reference;
- no two sent messages for one key;
- no two runs of one timed job overlap (`jobRuns`).

It only reads, so it can also check a staging database.

### Files

| File                                        | What it holds                                                                                                   |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `e2e/stack/run.mjs`                         | The `--two-copies` mode                                                                                         |
| `e2e/stack/copies-proxy.mjs`                | The round-robin front                                                                                           |
| `e2e/two-copies/`                           | The races and their helpers (`copies.ts`, `selling.ts`)                                                         |
| `scripts/test-support/plug-puller.mjs`      | The pull-the-plug drill                                                                                         |
| `.github/workflows/two-copies-nightly.yml`  | The nightly drill                                                                                               |
| `docker/two-copies/race-specs.json`         | The races, what each must leave, and the checks after the run                                                   |
| `docker/two-copies/ci-job.yml`              | A reference copy of the job that nothing runs; CI runs `two-copies` in `ci.yml`                                 |
| `docker/two-copies/two-copies.compose.yaml` | Two of every part layered over the production compose; no run uses it (the split-server run has its own layout) |
| `docker/split-server/`                      | The split-server run's layout and its stand-in server image                                                     |
| `scripts/split-server/`                     | The split-server run: stand-in servers, drills, checks                                                          |
| `scripts/assert-no-duplicates.mjs`          | The read-only database checks                                                                                   |
