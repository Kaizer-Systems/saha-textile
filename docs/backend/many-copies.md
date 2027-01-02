---
title: Many copies of the API
description: The cluster helpers that keep the API correct with any number of copies on any number of servers - leased timed jobs, start-up tasks, change signals, shared limits, shared GST e-document sign-ins, the MongoDB seed list and the drain on stop.
status: implemented
audience: [backend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - packages/core-domain/src/ports/job-lease.port.ts
    - packages/core-domain/src/ports/change-signal.port.ts
    - packages/adapters-db-mongo/src/models/cluster.model.ts
    - packages/adapters-db-mongo/src/repositories/cluster.repository.ts
    - packages/adapters-db-mongo/src/release/database-steps.ts
    - packages/adapters-db-mongo/src/repositories/sandbox-store.ts
    - apps/api/src/infra/cluster/cluster.module.ts
    - apps/api/src/infra/cluster/scheduled-jobs.ts
    - apps/api/src/infra/cluster/startup-tasks.ts
    - apps/api/src/infra/cluster/change-signals.ts
    - apps/api/src/infra/cluster/shared-limit.ts
    - apps/api/src/infra/cluster/draining.ts
    - apps/api/src/infra/cluster/lease-keeper.ts
    - apps/api/src/infra/cluster/release-lease.ts
    - apps/api/src/infra/cluster/cluster-config.ts
    - apps/api/src/infra/cluster/copy-name.ts
    - apps/api/src/infra/cluster/cut-short.ts
    - apps/api/src/ops/ops-locks.service.ts
    - apps/api/src/ops/ops-locks.controller.ts
    - apps/api/src/bootstrap.ts
    - apps/api/src/app.module.ts
    - apps/api/src/main.ts
    - apps/api/src/release-steps.ts
    - packages/core-domain/src/edocs/edoc-sessions.ts
    - packages/adapters-db-mongo/src/repositories/edocs.repository.ts
    - packages/adapters-gst-edocs/src/sign-ins.ts
    - apps/api/src/edocs/edocs.module.ts
    - packages/adapters-db-mongo/src/config.ts
---

# Many copies of the API

The API runs as several copies at once: two by default, and as many as the server layout names, on one server or more. Every
copy is the same image with the same code, so anything a copy does on its own (a timer, a cache, a counter, work at
start) would happen once per copy. The helpers in `apps/api/src/infra/cluster/` are the one place such per-copy state
is allowed; services use them instead of their own timers and caches.

`ClusterModule` is global and imported once in `app.module.ts`, so any service can inject the helpers.

## Background work runs only in the long-running API

`main.ts` composes the application with `createApp(config, { background: true })`; every other caller (the operator
scripts such as `create-first-admin`, the seed and sandbox tools, the OpenAPI build, tests) composes it with background
work off. Only with it on do timed jobs poll, the change stream open, the gift card send queue get consumed and the
shared-limit connection open, so a one-shot script always exits once its work is done.
`apps/api/test/one-shot-scripts-exit.test.ts` builds the API and runs the built `create-first-admin` and
`release-steps` on a test database, outside Vitest, and fails if either does not exit by itself. The worker composes
its own helpers and keeps its timers on.

| Helper          | File                | Use it for                                                                  |
| --------------- | ------------------- | --------------------------------------------------------------------------- |
| `ScheduledJobs` | `scheduled-jobs.ts` | Anything that runs every so often or at a set time                          |
| `StartupTasks`  | `startup-tasks.ts`  | Anything that runs when a copy starts                                       |
| `ChangeSignals` | `change-signals.ts` | Telling every copy that something changed, and caches that follow it        |
| `SharedLimit`   | `shared-limit.ts`   | A limit counted across every copy ("60 a minute" means 60, not 60 per copy) |
| `Draining`      | `draining.ts`       | Knowing that this copy is stopping (claim code checks it)                   |

## Timed jobs: one schedule, any copy

A timed job is registered once by name. Every copy polls it every 5 to 10 seconds (sooner for a job due every few
seconds), and the copy whose conditional write takes the job's lease while the job is due runs it. The lease and the
next due time live in MongoDB (`jobLeases`, one row per job), so every copy sees the same schedule and a restart does not
move it.

```ts
@Injectable()
export class ShopPaymentSweep implements OnModuleInit {
	constructor(
		private readonly payments: ShopPaymentsService,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'shop-payment-round',
				every: SHOP_PAYMENT_SWEEP_MS,
				leaseMs: 2 * SHOP_PAYMENT_SWEEP_MS,
				run: () => this.round(),
			}),
		);
	}
}
```

- `name` is a stable kebab-case id: the lease's `_id` and the `job` of its run records. Never rename it once released.
- `every` (milliseconds) or `at` (a function giving the next due time after a given time, such as the sandbox's 03:00
  India time), never both.
- `leaseMs` is how long a stopped copy's lease blocks the job. While a run lasts, its copy renews the lease every third
  of that time. A lease that cannot be renewed in time counts as lost, and the run's `signal` is aborted.
- `run(context)` returns a short line saying what it did, or nothing. A throw is caught, logged with the job's name and
  recorded as failed; the next due time is set either way.
- `record: 'work-only'` keeps the run records of a job due every few seconds to the runs that did something or failed.

Every run writes one row to `jobRuns`: the job, the copy, its start and finish (database clock), how long it took and
how it ended (`done`, `failed`, or `lost` when another copy took the lease over meanwhile). Rows are kept 14 days. They
feed the Release Console's Schedules page (`GET /ops/timed-jobs`) and the overlap checks. That page judges a run as
running, and a job as late, on the database's clock, read in the same query as the leases, never on the answering
copy's own clock.

- **The copy's name.** In a container a copy asks Docker's name server for its own address's name when it starts, so its
  rows say `api-2` or `worker-1` (`ownCopyName`). Elsewhere, or when no name comes within 2 seconds, they carry the host
  name; a copy in a container that found no name says so in its log once, at start. What a run said is masked for
  emails, phone numbers, keys and tokens before it is written, and again when the operations address reads it. Two servers of one environment can each have an `api-1`: the process id and random part after the name tell them
  apart in the database, the page does not.
- **A round ended by a stopping copy.** A copy that is told to stop (a deploy's drain, a restart) asks its running
  rounds to stop, and a job that honours the signal returns what it did so far. Such a round is written as `lost`
  (cut short) with the copy's name and what the job said, never as `done`, and its lease is given back with the job
  still due: another copy runs the round within its next poll, not an interval later. Running a finished round again
  is harmless, because every item is claimed or keyed.
- **A copy killed part-way** cannot write its row. The lease it never gave back names its run, so the copy that takes the
  lease over writes that row as `lost`, once per run (`recordCutShort`): it finished when the lease lapsed, and its length
  is null because nobody saw it end.
- **Words.** Each job has a title and a sentence in `apps/api/src/ops/timed-job-words.ts`; a test finds a job without.

The lease spaces runs out; it does not make an effect safe on its own. A lease can lapse under a slow run, so every item
a job touches is still claimed with a conditional write, and every outside call still carries a key derived from the
item.

### Timed jobs in the API

| Job                           | Schedule         | Lease  | Records                     |
| ----------------------------- | ---------------- | ------ | --------------------------- |
| `shop-payment-round`          | every minute     | 2 min  | every run                   |
| `gift-card-round`             | every 5 minutes  | 5 min  | every run                   |
| `cash-suspense`               | every hour       | 10 min | every run                   |
| `account-message-round`       | every 20 seconds | 1 min  | only when it sent something |
| `waiting-message-round`       | every 20 seconds | 2 min  | only when it sent something |
| `paypal-disputes`             | every hour       | 10 min | every run                   |
| `payroll-drafts`              | every 15 min     | 10 min | every run                   |
| `voucher-reversals`           | every hour       | 10 min | only when it did something  |
| `payout-row-match`            | every hour       | 10 min | only when it did something  |
| `undo-send`                   | every 2 seconds  | 1 min  | only when it sent something |
| `refund-reask-round`          | every 5 minutes  | 15 min | only when it did something  |
| `credit-reminder-round`       | every hour       | 20 min | only when it sent something |
| `event-message`               | every minute     | 2 min  | only when it did something  |
| `held-offer-sms`              | every minute     | 2 min  | only when it did something  |
| `notification-plan-round`     | every minute     | 2 min  | only when it did something  |
| `countries-not-offered-names` | every 6 hours    | 5 min  | only when it did something  |
| `details-on-their-day`        | every 15 min     | 5 min  | only when it did something  |
| `sandbox-nightly-reset`       | 03:00 IST        | 30 min | every run                   |

Other areas register their own jobs the same way (contact messages, recurring entries, payment requests, the event
clock, the worker's schedules, see [Queues and the worker](./queues-and-worker.md)).

`JOB_SPEED` (two-copies CI job only) divides every `every`, so rounds collide often enough to prove they run once.

## Start-up tasks

Work a copy does when it starts is registered with `StartupTasks` in `onModuleInit`, and runs once, in registration
order, when the application boots. Each task states why two copies may run it at the same moment:

| `safeTwice` | Meaning                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------- |
| `keyed`     | Every effect carries a key; a second run writes nothing                                        |
| `versioned` | A version-checked save; a second run changes nothing                                           |
| `read`      | Only loads this copy's own memory                                                              |
| `lease`     | Runs in one copy only, once per release, under the lease `startup:<name>` (`leaseMs` required) |

A release is the version of the change topic `release`, which the release steps raise after each successful run, so a
`lease` task runs once after every deploy and every local refresh. A task that fails is logged with its name and never
stops the start.

| Task                      | `safeTwice` | What it does                                                                               |
| ------------------------- | ----------- | ------------------------------------------------------------------------------------------ |
| `ledger-receipt-tds-legs` | `keyed`     | Posts the TDS leg of a business receipt that lacks one                                     |
| `company-books-start`     | `versioned` | Proposes the books start for a company without one                                         |
| `media-roles`             | `keyed`     | Puts the seeded image roles back to their fixed shape                                      |
| `media-image-profiles`    | `keyed`     | Puts the built-in image profiles back                                                      |
| `edocs-status`            | `read`      | Loads whether e-invoice and e-way bill are connected                                       |
| `country-time-zones`      | `versioned` | Loads every country's time zones from this copy's tz data, where a row is missing or older |
| `promotional-sms-hours`   | `keyed`     | Adds the starting offer SMS hours and public holidays to a country (or year) that has none |
| `sale-price-book`         | `read`      | Loads the sale prices this copy prices from                                                |

The worker registers two more after its queues are served, each under a `lease` of 5 minutes: `email-pictures-home`,
which sends back to be made every photo whose making stopped at the `email/` folder, and `search-catch-up`, which
replays the search changes the old release took while the new release's index was built.

## Change signals

A copy that saves something other copies hold in memory raises the topic's version in `changeSignals` (one row per
topic, `{ _id: topic, v }`). Every copy follows those rows through a MongoDB change stream, and re-reads the versions of
the topics it holds every 30 seconds, so a change stream that drops never leaves a copy stale. A change stream that
fails is opened again at the next re-read. MongoDB runs as a replica set even with one member, so change streams work
in every layout.

```ts
// Where the data is saved:
await this.signals.bump('search-vocabulary');

// Where it is held:
private readonly words = this.signals.cache('search-vocabulary', () => this.loadWords(), { maxAgeMs: 300_000 });
const words = await this.words.get();
```

- `cache(topic, load, { maxAgeMs })` returns a `SignalledCache`: `get()` loads once and keeps the value until its topic
  changes in any copy or `maxAgeMs` passes, whichever is first. `maxAgeMs` is the declared maximum staleness if every
  signal were lost.
- `bump(topic)` drops this copy's caches at once and never throws: a save that worked is never answered with an error
  because its signal could not be written.
- `onChange(topic, listener)` runs a listener on every change seen.

Without timers (tests, scripts) caches still work: they reload after their maximum age, and a raise in the same process
drops them at once.

## Shared limits

`SharedLimit.take(key, max, windowMs)` counts one use of `key` in Redis (keys `saha-textile:limit:<key>`, a fixed
window, one script call) and answers whether it is allowed, how many are left and when to try again. When Redis cannot
answer, the request is let through and a warning is logged at most once a minute, so a Redis outage never blocks the
shop. The client is the queues' own Redis connection (one Redis, or the main one the Sentinels name), failing fast: it
opens once when the long-running API starts and reconnects by itself after Redis restarts; a count sent before it is
open is let through. On stop it disconnects without sending a command (a `QUIT` would open a connection that never
opened). A count that Redis does not answer within half a second (`COUNT_WITHIN_MS`, the general request limit's too)
is let through, and is never sent again on a later connection. `apps/api/test/shared-limit-redis.test.ts` (`RUN_REDIS_IT=1`, database 15) checks on a real Redis that the 61st
use of a 60-a-minute limit is refused across two copies, and that uses are let through while Redis is away.

What spares a copy's own memory is counted in that copy alone, because each copy has a container of its own: the turns of
large requests ([Request lifecycle](./request-lifecycle.md)) and of the gift card pictures it makes. These are listed with
their reason in `scripts/single-copy-allowlist.json`.

`pause(ms, signal)` (in `cluster-config.ts`) is the wait to use inside a run: it ends at once when the run's `signal`
aborts, so a drain or a script's close is never held up by a wait.

## Ready, then drain

When a copy is told to stop (`SIGTERM`), from the first moment:

1. `GET /health/ready` answers 503 `{ "status": "draining" }`, so the edge and the deploy swap stop sending it new work;
   `/health/live` still answers 200.
2. Timed jobs stop polling, running runs are asked to stop (their `signal` is aborted) and are waited for up to 20
   seconds; each gives its lease back with the next due time.
3. The change stream closes; claim code stops claiming (`Draining.isDraining()`).
4. After `DRAIN_DELAY_MS` (default 0), Nest closes the listener and Fastify finishes the requests already open.

## GST e-document sign-ins

The e-invoice and e-way bill systems give one token per sign-in, and a fresh sign-in (NIC's `ForceRefreshAccessToken`)
can end the token another copy holds. So every copy uses one session per path and GSTIN (one per account for the
provider), kept in `edocSessions`, sealed with `EDOC_KEYS_KEY` like the keys themselves (AES-256-GCM, a row that will
not open reads as no session, the previous key re-sealed on read), and removed by MongoDB once its token has ended.

A sign-in happens under the lease `edoc-session:<key>` (`LeasedEDocSessions` in core-domain): the copy that takes it
reads the row again first, and signs in only when the stored token is missing, near its end (10 minutes for NIC, one
for the provider) or the one the system just refused. Other copies wait up to 20 seconds for its session, then fall
back to the by-hand path. After a refused token the adapters ask once more, naming that token, so it is never handed
out again, and when another copy has already signed in again, its token is used instead of a second forced sign-in.
Settings › Test still signs in afresh for the provider, so the keys themselves are checked. Without `EDOC_KEYS_KEY`
there are no automatic paths and nothing to share; scripts that build an adapter without the share keep the session in
that instance.

Providers that let every copy hold a token of its own (PayPal, Google for the mailboxes) need no share: each copy signs in
for itself and keeps its token in memory (`KeptSignIns` in core-domain). A failed sign-in is never kept, on either path.

## MongoDB members

One member is `MONGODB_HOST` and `MONGODB_PORT`, connected directly. When the layout lists the replica set's
members in `MONGODB_HOSTS` (`host:port,host:port`, three members on three servers), the address names them all as seeds
without `directConnection`, so every copy finds the primary and follows a new one after an election. Writes keep
`w: majority` and retry once, reads stay on the primary and retry once, and server selection waits up to 30 seconds,
longer than an election (about 10 to 12 seconds). See [Mongo adapter map](../database/current-adapter-map.md#connection-behaviour).

## Release steps under one lease

The release steps take the `release` lease before their first step and hold it to the end, so two runners (two servers
deploying at once, a restart beside a deploy) can never work on one database together. See
[Release steps](../deployment/release-steps.md#one-runner-at-a-time).

## Locks for the server scripts

The deploy tools take environment-wide locks through the operations address (`POST /ops/locks/:name/take`, `renew` and
`release`): `environment` (one deploy, restart, scale, traffic change or move at a time across every server), `backup`
(one backup per database) and `certificate` (one edge renews the public certificate). They are the same database leases
as the timed jobs, named `ops-lock:<name>`: taken with one conditional write on the database's clock, renewed and given
back with the token the take answered, and lapsing by themselves at their until time. A refused take answers 409 with
who holds the lock, what for and until when. Every take, granted or refused, and every release is written to the audit
trail.

## The sandbox

The sandbox's nightly reset empties every collection, but keeps `jobLeases` and `jobRuns` (the reset itself runs under
one of those leases), and never saves or restores any of `jobLeases`, `jobRuns` and `changeSignals` from its saved copy:
a stale lease row would make the reset due again at once. `changeSignals` is emptied with the data, so every copy drops
what it held about the old data.

## Testing

`apps/api/test/cluster-memory-ports.ts` has in-memory leases, run records and change signals for tests without a
database. `apps/api/test/cluster-replica-set.test.ts` runs two copies against the real replica set: a job polled by both
at once runs once per tick, runs never overlap, a `lease` start-up task runs once per release, a second release runner
is refused, and a change raised in one copy reaches the other copy's cache through the change stream.
`packages/adapters-db-mongo/test/edoc-sessions.persistence.test.ts` races three copies for one GST sign-in on the replica
set and asserts a single sign-in.
