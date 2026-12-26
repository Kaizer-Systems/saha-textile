/**
 * Leases on named pieces of work, so any number of copies (on any number of servers) can each offer to run a timed job
 * or a release, and exactly one does it at a time (owner, round 3 of the droplet brief, R3-A). The lease lives in the
 * database and is taken with one conditional write that reads the database's own clock, so a server whose clock is off
 * never decides who holds it.
 */

/** A lease on one named piece of work: one holder at a time, decided by the database's clock. */
export interface JobLease {
	readonly name: string;
	readonly holder: string;
	/** Fencing token, new on every acquire. Renew and release act only while it still matches. */
	readonly token: string;
	/** Database time the lease was taken (a scheduled run's start). */
	readonly acquiredAt: Date;
	/** Database time the lease lapses unless renewed. */
	readonly until: Date;
	/** When a scheduled job is next due (database clock); null for a lease that is not a schedule. */
	readonly nextRunAt: Date | null;
	/** What the last holder finished, as it said on release (a start-up task: the release it ran for); null if none. */
	readonly mark: string | null;
	/** On a lease just taken: the run it was taken over from, which never gave it back; null when it had been. */
	readonly interrupted?: InterruptedRun | null;
}

/** A run whose lease lapsed before it was given back: its copy was killed, or hung longer than the lease time. */
export interface InterruptedRun {
	readonly holder: string;
	readonly token: string;
	readonly startedAt: Date;
	/** Database time its lease lapsed; the run was last known to be alive before this. */
	readonly until: Date;
}

export interface JobLeaseAcquireOptions {
	/** Take it only when `nextRunAt` has passed (scheduled jobs). */
	readonly dueOnly?: boolean;
	/** For a job never seen before: its first due time, stored once. Default: due at once. */
	readonly firstRunAt?: Date;
}

export interface JobLeaseReleaseOptions {
	/** When the job is next due; scheduled jobs set it after each run. */
	readonly nextRunAt?: Date;
	/** What this holder finished, kept on the lease for the next holder to read. */
	readonly mark?: string;
}

export interface JobLeasePort {
	/**
	 * Takes the lease when it is free, lapsed or already this holder's. Null when another holder has it, or, with
	 * `dueOnly`, when the job is not due yet.
	 */
	acquire(name: string, holder: string, ms: number, options?: JobLeaseAcquireOptions): Promise<JobLease | null>;
	/** Extends a lease still carrying its token. Null when the token no longer matches (someone took it over). */
	renew(lease: JobLease, ms: number): Promise<JobLease | null>;
	/** Gives the lease back; when its token no longer matches, nothing happens. */
	release(lease: JobLease, options?: JobLeaseReleaseOptions): Promise<void>;
	/** The lease as stored, or null. */
	read(name: string): Promise<JobLease | null>;
}

/** How one run of a scheduled job ended: `lost` when its copy stopped part-way or its lease was taken over. */
export type JobRunOutcome = 'done' | 'failed' | 'lost';

/** One finished run of a scheduled job, before the store adds its finish time. */
export interface JobRunRecord {
	readonly job: string;
	readonly holder: string;
	readonly token: string;
	/** The lease's `acquiredAt` (database time). */
	readonly startedAt: Date;
	readonly outcome: JobRunOutcome;
	/** What the run said it did, or the error's message; empty when there was nothing to say. */
	readonly detail: string;
}

/** One finished run as stored (`jobRuns`), read by the Release Console and the overlap checks. */
export interface JobRun extends JobRunRecord {
	/** `<job>:<token>`. */
	readonly id: string;
	/** Database time the row was written; for a run whose copy stopped part-way, when its lease lapsed. */
	readonly finishedAt: Date;
	/** How long it took; null when nobody saw it end (its copy stopped part-way). */
	readonly ms: number | null;
}

export interface JobRunRepository {
	/** Writes one finished run; its finish time and length come from the database's clock. Idempotent per run. */
	record(run: JobRunRecord): Promise<void>;
	/**
	 * Writes the `lost` row of a run whose copy never ended it, by the copy that took its lease over. Once per run: a
	 * run that has a row (it was recorded, and only giving the lease back failed) keeps it.
	 */
	cutShort(job: string, run: InterruptedRun, detail: string): Promise<void>;
	/** Newest first. */
	recent(job: string, limit: number): Promise<JobRun[]>;
}

/** How long a finished run's row is kept. */
export const JOB_RUN_KEEP_DAYS = 14;

/** Where a timed job stands: its last start, whether it is running, and when it is next due. */
export interface TimedJobState {
	readonly job: string;
	/** The copy that started the last run; null for a job last run before this was kept. */
	readonly ranBy: string | null;
	readonly startedAt: Date | null;
	/** When the last run gave its lease back; null while it runs, or when its copy stopped part-way. */
	readonly endedAt: Date | null;
	/** While the lease is held: when it lapses unless renewed. */
	readonly heldUntil: Date | null;
	/** Null for a job whose schedule lives elsewhere (the worker's queue). */
	readonly nextRunAt: Date | null;
}

/** What one job's kept runs add up to. */
export interface TimedJobTotals {
	readonly runs: number;
	readonly failed: number;
	readonly cutShort: number;
	/** The middle length of the runs that were done; null when none was. */
	readonly usualMs: number | null;
	readonly longestMs: number | null;
}

/** The timed jobs' states, with the database's clock read at the same moment. */
export interface TimedJobStates {
	/**
	 * The database's time when the states were read. Whether a job is running (its lease's `heldUntil` is still ahead)
	 * or late is judged against it, never against the answering copy's own clock: the lease times are the database's.
	 */
	readonly at: Date;
	/** The jobs that have ever run, of those named. */
	readonly states: TimedJobState[];
}

/** The timed jobs' states and kept runs, read for the Release Console's Schedules page. Nothing here changes a job. */
export interface TimedJobHistoryPort {
	/** The states of the jobs that have ever run, of those named, and the database's time of the read. */
	states(jobs: readonly string[]): Promise<TimedJobStates>;
	/** One job's kept runs, newest first; with `wrongOnly`, those that failed or were cut short. */
	runs(job: string, limit: number, wrongOnly?: boolean): Promise<JobRun[]>;
	totals(job: string): Promise<TimedJobTotals>;
	/** How many runs of any job failed since a time. */
	failedSince(since: Date): Promise<number>;
}
