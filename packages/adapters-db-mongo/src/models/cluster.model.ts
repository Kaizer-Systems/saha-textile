import { type Model, Schema, model, models } from 'mongoose';

/**
 * Leases on timed jobs and release work (`jobLeases`): one row per job name, taken by one copy at a time with a
 * conditional write on the database's clock (droplet brief round 3, R3-A). `nextRunAt` is the job's next due time for
 * every copy, so a schedule no longer depends on when each copy started. Machinery, not shop data.
 */
export interface JobLeaseDoc {
	_id: string;
	holder: string | null;
	token: string | null;
	acquiredAt: Date | null;
	until: Date;
	nextRunAt: Date | null;
	/** What the last holder finished (a start-up task: the release it ran for). */
	mark: string | null;
}

const JobLeaseSchema = new Schema<JobLeaseDoc>(
	{
		_id: { type: String, required: true },
		holder: { type: String, default: null },
		token: { type: String, default: null },
		acquiredAt: { type: Date, default: null },
		until: { type: Date, required: true },
		nextRunAt: { type: Date, default: null },
		mark: { type: String, default: null },
	},
	{ collection: 'jobLeases', timestamps: false, versionKey: false },
);

export const JobLeaseModel: Model<JobLeaseDoc> =
	(models.JobLease as Model<JobLeaseDoc>) ?? model<JobLeaseDoc>('JobLease', JobLeaseSchema);

/** How long a finished run's row is kept for the Release Console's Timed jobs list and the overlap checks. */
export const JOB_RUN_KEEP_SECONDS = 14 * 24 * 60 * 60;

/** One finished run of a timed job (`jobRuns`): who ran it, from when to when (database clock), and how it ended. */
export interface JobRunDoc {
	_id: string;
	job: string;
	holder: string;
	token: string;
	startedAt: Date;
	finishedAt: Date;
	ms: number;
	outcome: 'done' | 'failed' | 'lost';
	detail: string;
}

const JobRunSchema = new Schema<JobRunDoc>(
	{
		_id: { type: String, required: true },
		job: { type: String, required: true },
		holder: { type: String, required: true },
		token: { type: String, required: true },
		startedAt: { type: Date, required: true },
		finishedAt: { type: Date, required: true },
		ms: { type: Number, required: true },
		outcome: { type: String, enum: ['done', 'failed', 'lost'], required: true },
		detail: { type: String, default: '' },
	},
	{ collection: 'jobRuns', timestamps: false, versionKey: false },
);
JobRunSchema.index({ job: 1, startedAt: -1 });
JobRunSchema.index({ finishedAt: 1 }, { expireAfterSeconds: JOB_RUN_KEEP_SECONDS });

export const JobRunModel: Model<JobRunDoc> =
	(models.JobRun as Model<JobRunDoc>) ?? model<JobRunDoc>('JobRun', JobRunSchema);

/**
 * Change records (`changeSignals`, owner pick R3-B d): one row per topic whose version the saving copy raises. Every
 * copy follows them through a change stream and re-reads them every 30 seconds, and drops what changed.
 */
export interface ChangeSignalDoc {
	_id: string;
	v: number;
	at: Date;
}

const ChangeSignalSchema = new Schema<ChangeSignalDoc>(
	{
		_id: { type: String, required: true },
		v: { type: Number, required: true },
		at: { type: Date, required: true },
	},
	{ collection: 'changeSignals', timestamps: false, versionKey: false },
);

export const ChangeSignalModel: Model<ChangeSignalDoc> =
	(models.ChangeSignal as Model<ChangeSignalDoc>) ?? model<ChangeSignalDoc>('ChangeSignal', ChangeSignalSchema);
