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
