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

/** How one run of a scheduled job ended: `lost` when its lease was taken over while it ran. */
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
	/** Database time the row was written. */
	readonly finishedAt: Date;
	readonly ms: number;
}

export interface JobRunRepository {
	/** Writes one finished run; its finish time and length come from the database's clock. Idempotent per run. */
	record(run: JobRunRecord): Promise<void>;
	/** Newest first. */
	recent(job: string, limit: number): Promise<JobRun[]>;
}
