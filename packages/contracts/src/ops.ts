import { z } from 'zod';

/**
 * The API's read-only operations address (`/ops`), read by the Release Console with its own key
 * (brief 26gq3NbcbBESea6abRtsa3, Q1 A): counts and statuses only, never a person's details, a
 * message's text, a destination or a job's data.
 */
export const OpsQueue = z.object({
	queue: z.string(),
	waiting: z.number().int(),
	active: z.number().int(),
	delayed: z.number().int(),
	failed: z.number().int(),
	completed: z.number().int(),
});
export const OpsJobs = z.object({ at: z.string(), queues: z.array(OpsQueue) });
export type OpsJobs = z.infer<typeof OpsJobs>;

export const OpsMessagesQuery = z.object({ hours: z.coerce.number().int().min(1).max(168).default(24) });
export const OpsMessages = z.object({
	at: z.string(),
	since: z.string(),
	/** Per channel: how many were sent, delivered, failed, held back (suppressed) or still queued. */
	channels: z.array(
		z.object({
			channel: z.string(),
			total: z.number().int(),
			sent: z.number().int(),
			delivered: z.number().int(),
			failed: z.number().int(),
			suppressed: z.number().int(),
			queued: z.number().int(),
		}),
	),
	/** The newest messages: when, which channel and template, and how it ended. No destination. */
	recent: z.array(
		z.object({
			at: z.string(),
			channel: z.string(),
			category: z.string(),
			template: z.string(),
			status: z.string(),
		}),
	),
});
export type OpsMessages = z.infer<typeof OpsMessages>;

/**
 * The message kill switches (Settings › Communications, a channel × kind each), for the console's Run › Switches
 * (round-7 brief part G, G-11): on or off and when changed. A pair never saved is not listed; it follows its default.
 */
export const OpsSwitches = z.object({
	at: z.string(),
	switches: z.array(
		z.object({
			channel: z.string(),
			category: z.string(),
			enabled: z.boolean(),
			updatedAt: z.string().nullable(),
		}),
	),
});
export type OpsSwitches = z.infer<typeof OpsSwitches>;

/**
 * The "background jobs paused" notice (round-7 brief part F, Q4 A). While a Redis move holds the worker's queues,
 * the console puts it up on the operations address for a bounded time and takes it down when they resume; the admin
 * shows its banner on every page until then. It ends by itself at its until time, so a lost clear never leaves the
 * banner up. Kept in MongoDB and the API's memory, never in Redis, which is what moves.
 *
 * `PUT /ops/jobs-paused` takes how long, in whole seconds.
 */
export const JobsPausedRequest = z.object({ seconds: z.number().int().min(10).max(3600) });
export type JobsPausedRequest = z.infer<typeof JobsPausedRequest>;

/** What `GET /admin/jobs-paused` and the `/ops/jobs-paused` routes answer. */
export const JobsPausedNotice = z.object({
	/** When the notice ends by itself; null while the jobs run. */
	pausedUntil: z.iso.datetime().nullable(),
	/** Seconds until then, on the API's clock, so the admin needs no correct clock of its own; 0 while the jobs run. */
	secondsLeft: z.number().int().nonnegative(),
});
export type JobsPausedNotice = z.infer<typeof JobsPausedNotice>;

/**
 * Sale events coming up and running, for the on-server scaler (SC7), which raises the shop's minimum copies before
 * a sale starts: each event's id and its start and end (ISO times), nothing else. Ended, cancelled and draft events
 * are left out.
 */
export const OpsSaleEvents = z.object({
	at: z.iso.datetime(),
	events: z.array(z.object({ id: z.string(), startsAt: z.iso.datetime(), endsAt: z.iso.datetime() })),
});
export type OpsSaleEvents = z.infer<typeof OpsSaleEvents>;

/**
 * Environment-wide locks for the deploy tools (droplet brief round 3, F-GLOBAL-LOCK and F-BACKUP-ONCE): one change at
 * a time across every server of an environment (`environment`), and one backup per database (`backup`). Taken, renewed
 * and given back on the operations address by the server scripts; each lapses by itself at its until time, measured by
 * the database's clock, so a script that stops never leaves the environment locked.
 */
export const OpsLockName = z.enum(['environment', 'backup']);
export type OpsLockName = z.infer<typeof OpsLockName>;

/** What the holder is doing, shown to a second taker that is refused. */
export const OpsLockKind = z.enum(['deploy', 'restart', 'scale', 'traffic', 'move', 'backup']);
export type OpsLockKind = z.infer<typeof OpsLockKind>;

/** How long one take or renewal holds the lock, in whole seconds. */
export const OpsLockTtlSeconds = z.number().int().min(30).max(900);

/** Names the run that takes it (server, script and process), so a refusal says who holds the lock. */
export const OpsLockHolder = z.string().regex(/^[A-Za-z0-9._:@/-]{1,160}$/);

/** `POST /ops/locks/:name/take`. */
export const OpsLockTake = z.object({ holder: OpsLockHolder, kind: OpsLockKind, ttlSeconds: OpsLockTtlSeconds });
export type OpsLockTake = z.infer<typeof OpsLockTake>;

/** The lock is yours: the token renews and gives it back; it lapses at `until` unless renewed. */
export const OpsLockGranted = z.object({ token: z.string().min(1), until: z.iso.datetime() });
export type OpsLockGranted = z.infer<typeof OpsLockGranted>;

/** `POST /ops/locks/:name/renew`. */
export const OpsLockRenew = z.object({ token: z.string().min(1), ttlSeconds: OpsLockTtlSeconds });
export type OpsLockRenew = z.infer<typeof OpsLockRenew>;

export const OpsLockRenewed = z.object({ until: z.iso.datetime() });
export type OpsLockRenewed = z.infer<typeof OpsLockRenewed>;

/** `POST /ops/locks/:name/release`: gives the lock back when the token still holds it (204 either way). */
export const OpsLockRelease = z.object({ token: z.string().min(1) });
export type OpsLockRelease = z.infer<typeof OpsLockRelease>;

/**
 * 409: who holds the lock now, what they are doing and until when; all null when nobody holds it (a renewal whose
 * lock lapsed and is free).
 */
export const OpsLockConflict = z.object({
	holder: z.string().nullable(),
	kind: OpsLockKind.nullable(),
	until: z.iso.datetime().nullable(),
});
export type OpsLockConflict = z.infer<typeof OpsLockConflict>;
