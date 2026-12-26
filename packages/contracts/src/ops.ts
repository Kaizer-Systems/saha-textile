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
	/**
	 * Saved settings that cannot be read, so what needs them waits: the setting's key and the names inside it, never a
	 * value. Empty while every one reads.
	 */
	unreadableSettings: z.array(z.object({ setting: z.string(), names: z.array(z.string()) })),
});
export type OpsSwitches = z.infer<typeof OpsSwitches>;

/** How a timed job stands: running, how its last run ended, or not run yet. */
export const OpsTimedJobState = z.enum([
	'never',
	'running',
	/** Its last run finished. */
	'done',
	/** Its last run looked and found no work. */
	'nothing',
	'failed',
	/** Its last run's copy stopped part-way, and no copy has run it again yet. */
	'cut-short',
]);
export type OpsTimedJobState = z.infer<typeof OpsTimedJobState>;

/**
 * A timed job for the console's Run › Data › Schedules (brief "Timed jobs", approved 22 Dec 2026): what it is in plain
 * words, and its last run. What a run said has emails, phone numbers and keys masked.
 */
export const OpsTimedJob = z.object({
	/** The job's stable name: its lease and its run records carry it. */
	job: z.string(),
	title: z.string(),
	/** What it does, in a sentence. */
	about: z.string(),
	/** The list's heading it is shown under. */
	group: z.string(),
	/** When and where it runs, in words. */
	runs: z.string(),
	/** It keeps a record only of a run that did something, failed or was cut short. */
	quiet: z.boolean(),
	state: OpsTimedJobState,
	startedAt: z.iso.datetime().nullable(),
	/** How long the last run took; null while it runs, and when its copy stopped part-way. */
	ms: z.number().int().nonnegative().nullable(),
	/** The copy that ran it last, such as `api-2`. */
	by: z.string().nullable(),
	said: z.string(),
	/** The run just before the last one was cut short on this copy. */
	cutShortBy: z.string().nullable(),
	nextAt: z.iso.datetime().nullable(),
	/** Not started two minutes after its time. */
	late: z.boolean(),
});
export type OpsTimedJob = z.infer<typeof OpsTimedJob>;

/** `GET /ops/timed-jobs`. */
export const OpsTimedJobs = z.object({
	at: z.iso.datetime(),
	/** Runs of any job that failed in the last 24 hours. */
	failedLastDay: z.number().int().nonnegative(),
	jobs: z.array(OpsTimedJob),
});
export type OpsTimedJobs = z.infer<typeof OpsTimedJobs>;

/** One kept run: `lost` when its copy stopped part-way or another copy took the job over. */
export const OpsTimedJobRun = z.object({
	startedAt: z.iso.datetime(),
	ms: z.number().int().nonnegative().nullable(),
	by: z.string(),
	outcome: z.enum(['done', 'failed', 'lost']),
	said: z.string(),
});
export type OpsTimedJobRun = z.infer<typeof OpsTimedJobRun>;

/** `GET /ops/timed-jobs/:job`: one job and its kept runs, newest first. */
export const OpsTimedJobRuns = z.object({
	at: z.iso.datetime(),
	job: OpsTimedJob,
	keptDays: z.number().int().positive(),
	totals: z.object({
		runs: z.number().int().nonnegative(),
		failed: z.number().int().nonnegative(),
		cutShort: z.number().int().nonnegative(),
		/** The middle length of the runs that finished. */
		usualMs: z.number().nonnegative().nullable(),
		longestMs: z.number().nonnegative().nullable(),
	}),
	wrong: z.array(OpsTimedJobRun),
	latest: z.array(OpsTimedJobRun),
});
export type OpsTimedJobRuns = z.infer<typeof OpsTimedJobRuns>;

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
 * Environment-wide locks for the deploy tools (droplet brief round 3, F-GLOBAL-LOCK, F-BACKUP-ONCE and F-CERT-ONCE):
 * one change at a time across every server of an environment (`environment`), one backup per database (`backup`), and
 * one public certificate renewal per environment (`certificate`). Taken, renewed
 * and given back on the operations address by the server scripts; each lapses by itself at its until time, measured by
 * the database's clock, so a script that stops never leaves the environment locked.
 */
export const OpsLockName = z.enum(['environment', 'backup', 'certificate']);
export type OpsLockName = z.infer<typeof OpsLockName>;

/** What the holder is doing, shown to a second taker that is refused. */
export const OpsLockKind = z.enum(['deploy', 'restart', 'scale', 'traffic', 'move', 'backup', 'certificate']);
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

/**
 * The servers' health watchers (droplet brief R3-E d): one on every server (the server's scaler), each checking every
 * server that holds a public address every 10 seconds. Each reports what it sees here; when two agree a server has
 * been unwell for 30 seconds, one of them takes that server's address out of Cloudflare, and puts it back after a
 * minute of good health seen by two. One watcher alone changes nothing. Server names are the layout's.
 */
export const OpsWatchServer = z
	.string()
	.regex(/^[a-z](?:-?[a-z0-9])*$/)
	.max(40);
export type OpsWatchServer = z.infer<typeof OpsWatchServer>;
/** The public parts a server's edge serves, each with its public name. */
export const OpsWatchPart = z.enum(['shop', 'api', 'admin']);
export type OpsWatchPart = z.infer<typeof OpsWatchPart>;

/** What a watcher tells about its own server: where the others check it, and what it serves. */
export const OpsWatchSelf = z.object({
	/** Its address on the servers' private network, where its edge answers `/ready/<part>` on port 8091. */
	privateAddress: z.ipv4().nullable(),
	/** Its public address in Cloudflare's records (kept on the operations address only, never shown in full). */
	publicAddress: z.ipv4().nullable(),
	parts: z.array(OpsWatchPart).max(3),
});
export type OpsWatchSelf = z.infer<typeof OpsWatchSelf>;

/** One watcher's view of one server: well or not, since when (the watcher's clock), and the check's short words. */
export const OpsWatchView = z.object({
	server: OpsWatchServer,
	ok: z.boolean(),
	since: z.iso.datetime(),
	detail: z.string().max(120),
});
export type OpsWatchView = z.infer<typeof OpsWatchView>;

/** `PUT /ops/watch/:watcher`: a watcher's report, every 10 seconds. */
export const OpsWatchReport = z.object({ self: OpsWatchSelf, views: z.array(OpsWatchView).max(32) });
export type OpsWatchReport = z.infer<typeof OpsWatchReport>;

/** Whether a server's address is in Cloudflare's rotation, as the watchers last set it, by whom and when. */
export const OpsWatchRotation = z.object({
	server: OpsWatchServer,
	state: z.enum(['in', 'out']),
	by: z.string().max(80),
	at: z.iso.datetime(),
});
export type OpsWatchRotation = z.infer<typeof OpsWatchRotation>;

/**
 * How long a watcher's last report stays in `GET /ops/watch`. A server that froze or died reports nothing more, and its
 * last report is what tells the other watchers where to look: a day, so that it is checked until it is out of the
 * rotation, and again until it is well. A watcher's own word counts only while it is fresh (30 seconds, the scaler's
 * REPORT_FRESH_MS), so an old report never votes. A server taken out of the layout is forgotten a day later.
 */
export const OPS_WATCH_KEPT_MS = 24 * 60 * 60_000;

/** `GET /ops/watch`: every watcher's last report (the last day's), and the rotation, at the database's time. */
export const OpsWatchState = z.object({
	at: z.iso.datetime(),
	watchers: z.array(OpsWatchReport.extend({ watcher: OpsWatchServer, at: z.iso.datetime() })).max(32),
	rotation: z.array(OpsWatchRotation).max(32),
});
export type OpsWatchState = z.infer<typeof OpsWatchState>;

/** `POST /ops/watch/:server/claim`: one watcher takes the change of that server's rotation, for two minutes. */
export const OpsWatchClaim = z.object({ watcher: OpsWatchServer, direction: z.enum(['in', 'out']) });
export type OpsWatchClaim = z.infer<typeof OpsWatchClaim>;
export const OpsWatchClaimed = z.object({ token: z.string(), until: z.iso.datetime() });
export type OpsWatchClaimed = z.infer<typeof OpsWatchClaimed>;

/** `POST /ops/watch/:server/rotated`: the claimant records the change made, and gives the claim back. */
export const OpsWatchRotated = z.object({
	watcher: OpsWatchServer,
	token: z.string().min(1).max(80),
	state: z.enum(['in', 'out']),
});
export type OpsWatchRotated = z.infer<typeof OpsWatchRotated>;
/** A claim or a record refused: the watcher holding that server's change, and until when (nulls when nobody does). */
export const OpsWatchConflict = z.object({ holder: z.string().nullable(), until: z.iso.datetime().nullable() });
export type OpsWatchConflict = z.infer<typeof OpsWatchConflict>;

/** The text a base64 value stands for, or '' when it is not base64 (`atob`: the same in a browser and in Node). */
const decoded = (value: string): string => {
	try {
		return atob(value);
	} catch {
		return '';
	}
};

/** Base64 of a PEM file, at most 32 KiB of text. */
const pemBase64 = (label: RegExp) =>
	z
		.string()
		.min(1)
		.max(32_768)
		.regex(/^[A-Za-z0-9+/]+={0,2}$/)
		.refine((value) => label.test(decoded(value)), { message: 'not the expected PEM file' });

/**
 * The environment's public certificate (F-CERT-ONCE, `GET` and `PUT /ops/certificates/public`): the edge that renewed
 * it hands it to the API, and every other edge takes this copy while it has more than 30 days left. Both files in
 * base64, so no escaping on the way. The key is sealed at rest and never logged.
 */
export const OpsCertificate = z.object({
	pem: pemBase64(/-----BEGIN CERTIFICATE-----/),
	key: pemBase64(/-----BEGIN [A-Z ]*PRIVATE KEY-----/),
});
export type OpsCertificate = z.infer<typeof OpsCertificate>;

/** What `GET /ops/certificates/public` answers: the pair, and when it was handed over. */
export const OpsCertificateStored = z.object({
	pem: z.string(),
	key: z.string(),
	storedAt: z.iso.datetime(),
});
export type OpsCertificateStored = z.infer<typeof OpsCertificateStored>;
