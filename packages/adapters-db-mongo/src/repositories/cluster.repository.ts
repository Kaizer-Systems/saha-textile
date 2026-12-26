import { randomUUID } from 'node:crypto';

import type {
	ChangeSignalPort,
	ChangeSignalWatch,
	ChangeVersions,
	InterruptedRun,
	JobLease,
	JobLeaseAcquireOptions,
	JobLeasePort,
	JobLeaseReleaseOptions,
	JobRun,
	JobRunRecord,
	JobRunRepository,
	TimedJobHistoryPort,
	TimedJobStates,
	TimedJobTotals,
} from '@saha-textile/core-domain';

import {
	ChangeSignalModel,
	JobLeaseModel,
	JobRunModel,
	type ChangeSignalDoc,
	type JobLeaseDoc,
	type JobRunDoc,
} from '../models/cluster.model';

const isDuplicateKey = (error: unknown): boolean => (error as { code?: number } | null)?.code === 11000;

/** The lease has lapsed, by the database's clock. */
const LAPSED = { $expr: { $lte: ['$until', '$$NOW'] } };
/** The job's next due time has passed (a row with none is due), by the database's clock. */
const DUE = { $expr: { $lte: ['$nextRunAt', '$$NOW'] } };

const toLease = (row: JobLeaseDoc): JobLease => ({
	name: row._id,
	holder: row.holder ?? '',
	token: row.token ?? '',
	acquiredAt: row.acquiredAt ?? new Date(0),
	until: row.until,
	nextRunAt: row.nextRunAt ?? null,
	mark: row.mark ?? null,
	interrupted: row.interrupted ?? null,
});

/**
 * Leases in `jobLeases` (droplet brief round 3, R3-A). Every decision is one conditional write whose test and new
 * times use `$$NOW`, the database's clock, so two copies on two servers with different clocks still agree who holds a
 * lease. Values a copy supplies are wrapped in `$literal`, so a holder or mark is never read as a field path.
 */
export class MongoJobLeaseRepository implements JobLeasePort {
	async acquire(
		name: string,
		holder: string,
		ms: number,
		options: JobLeaseAcquireOptions = {},
	): Promise<JobLease | null> {
		const take = [
			{
				$set: {
					holder: { $literal: holder },
					token: { $literal: randomUUID() },
					acquiredAt: '$$NOW',
					until: { $add: ['$$NOW', ms] },
					nextRunAt: { $ifNull: ['$nextRunAt', null] },
					mark: { $ifNull: ['$mark', null] },
					ranBy: { $literal: holder },
					// Read before this write changes them: a token still there was never given back.
					interrupted: {
						$cond: [
							{ $ne: [{ $ifNull: ['$token', null] }, null] },
							{ holder: '$holder', token: '$token', startedAt: '$acquiredAt', until: '$until' },
							null,
						],
					},
				},
			},
		];
		const free = { $or: [{ holder }, LAPSED] };
		// MongoDB refuses `$expr` in an upsert's filter, so a missing row is made first, then taken conditionally.
		const attempt = () =>
			JobLeaseModel.findOneAndUpdate({ _id: name, $and: options.dueOnly ? [free, DUE] : [free] }, take, {
				returnDocument: 'after',
				updatePipeline: true,
			})
				.lean<JobLeaseDoc>()
				.exec();
		const row = await attempt();
		if (row) return toLease(row);
		if (await JobLeaseModel.exists({ _id: name }).exec()) return null;
		// A name never seen before: its row, free, and for a schedule due at `firstRunAt` (or at once); then one more try.
		try {
			await JobLeaseModel.create({
				_id: name,
				holder: null,
				token: null,
				acquiredAt: null,
				until: new Date(0),
				nextRunAt: options.dueOnly ? (options.firstRunAt ?? new Date(0)) : null,
				mark: null,
				ranBy: null,
				interrupted: null,
			});
		} catch (error) {
			// Another copy made it at the same moment: the row is there either way.
			if (!isDuplicateKey(error)) throw error;
		}
		const second = await attempt();
		return second ? toLease(second) : null;
	}

	async renew(lease: JobLease, ms: number): Promise<JobLease | null> {
		const row = await JobLeaseModel.findOneAndUpdate(
			{ _id: lease.name, token: lease.token },
			[{ $set: { until: { $add: ['$$NOW', ms] } } }],
			{ returnDocument: 'after', updatePipeline: true },
		)
			.lean<JobLeaseDoc>()
			.exec();
		return row ? toLease(row) : null;
	}

	async release(lease: JobLease, options: JobLeaseReleaseOptions = {}): Promise<void> {
		await JobLeaseModel.updateOne(
			{ _id: lease.name, token: lease.token },
			[
				{
					$set: {
						holder: null,
						token: null,
						until: '$$NOW',
						...(options.nextRunAt ? { nextRunAt: { $literal: options.nextRunAt } } : {}),
						...(options.mark === undefined ? {} : { mark: { $literal: options.mark } }),
					},
				},
			],
			{ updatePipeline: true },
		).exec();
	}

	async read(name: string): Promise<JobLease | null> {
		const row = await JobLeaseModel.findById(name).lean<JobLeaseDoc>().exec();
		return row ? toLease(row) : null;
	}
}

const toRun = (row: JobRunDoc): JobRun => ({
	id: row._id,
	job: row.job,
	holder: row.holder,
	token: row.token,
	startedAt: row.startedAt,
	finishedAt: row.finishedAt,
	ms: row.ms,
	outcome: row.outcome,
	detail: row.detail ?? '',
});

/** The longest run detail kept. */
const LONGEST_DETAIL = 1_000;

const newestRuns = async (match: Record<string, unknown>, limit: number): Promise<JobRun[]> =>
	(await JobRunModel.find(match).sort({ startedAt: -1 }).limit(limit).lean<JobRunDoc[]>().exec()).map(toRun);

/** Finished runs in `jobRuns`: the finish time and the length come from the database's clock. Kept 14 days. */
export class MongoJobRunRepository implements JobRunRepository {
	async record(run: JobRunRecord): Promise<void> {
		await JobRunModel.updateOne(
			{ _id: `${run.job}:${run.token}` },
			[
				{
					$set: {
						job: { $literal: run.job },
						holder: { $literal: run.holder },
						token: { $literal: run.token },
						startedAt: { $literal: run.startedAt },
						outcome: { $literal: run.outcome },
						detail: { $literal: run.detail.slice(0, LONGEST_DETAIL) },
						finishedAt: '$$NOW',
						ms: { $max: [0, { $subtract: ['$$NOW', { $literal: run.startedAt }] }] },
					},
				},
			],
			{ upsert: true, updatePipeline: true },
		).exec();
	}

	async cutShort(job: string, run: InterruptedRun, detail: string): Promise<void> {
		const _id = `${job}:${run.token}`;
		try {
			await JobRunModel.updateOne(
				{ _id },
				{
					$setOnInsert: {
						job,
						holder: run.holder,
						token: run.token,
						startedAt: run.startedAt,
						finishedAt: run.until,
						ms: null,
						outcome: 'lost',
						detail: detail.slice(0, LONGEST_DETAIL),
					},
				},
				{ upsert: true },
			).exec();
		} catch (error) {
			// The slow run wrote its own row at the same moment: that one stands.
			if (!isDuplicateKey(error)) throw error;
		}
	}

	async recent(job: string, limit: number): Promise<JobRun[]> {
		return newestRuns({ job }, limit);
	}
}

/** The timed jobs' states and kept runs, for the operations address (`GET /ops/timed-jobs`). Reads only. */
export class MongoTimedJobHistoryRepository implements TimedJobHistoryPort {
	/**
	 * The leases and the database's clock in one read: `$facet` answers with exactly one document even when no lease
	 * matches, so `$$NOW` is always there, taken at the moment the leases were read.
	 */
	async states(jobs: readonly string[]): Promise<TimedJobStates> {
		const [read] = (await JobLeaseModel.aggregate([
			{ $facet: { rows: [{ $match: { _id: { $in: [...jobs] } } }] } },
			{ $project: { rows: 1, at: '$$NOW' } },
		]).exec()) as [{ rows: JobLeaseDoc[]; at: Date }];
		const states = read.rows.map((row) => {
			const held = !!row.token;
			return {
				job: row._id,
				ranBy: row.ranBy ?? null,
				startedAt: row.acquiredAt ?? null,
				endedAt: held || !row.acquiredAt ? null : row.until,
				heldUntil: held ? row.until : null,
				nextRunAt: row.nextRunAt ?? null,
			};
		});
		return { at: read.at, states };
	}

	async runs(job: string, limit: number, wrongOnly = false): Promise<JobRun[]> {
		return newestRuns({ job, ...(wrongOnly ? { outcome: { $in: ['failed', 'lost'] } } : {}) }, limit);
	}

	async totals(job: string): Promise<TimedJobTotals> {
		const count = (outcome: JobRunDoc['outcome']) => ({ $sum: { $cond: [{ $eq: ['$outcome', outcome] }, 1, 0] } });
		const [sum] = await JobRunModel.aggregate<TimedJobTotals>([
			{ $match: { job } },
			{
				$group: {
					_id: null,
					runs: { $sum: 1 },
					failed: count('failed'),
					cutShort: count('lost'),
					usualMs: {
						$median: {
							input: { $cond: [{ $eq: ['$outcome', 'done'] }, '$ms', null] },
							method: 'approximate',
						},
					},
					longestMs: { $max: '$ms' },
				},
			},
			{ $project: { _id: 0 } },
		]).exec();
		return sum ?? { runs: 0, failed: 0, cutShort: 0, usualMs: null, longestMs: null };
	}

	async failedSince(since: Date): Promise<number> {
		return JobRunModel.countDocuments({ finishedAt: { $gte: since }, outcome: 'failed' }).exec();
	}
}

/** One change of a change record, as the change stream reports it. */
interface SignalChange {
	operationType: string;
	documentKey?: { _id?: unknown };
	fullDocument?: { v?: unknown };
	updateDescription?: { updatedFields?: { v?: unknown } };
}

/** The topic and version a change carries, or null for one that is not a version change. */
export function signalOf(change: SignalChange): { topic: string; version: number } | null {
	const topic = change.documentKey?._id;
	if (typeof topic !== 'string') return null;
	if (change.operationType === 'delete') return { topic, version: 0 };
	const version = change.fullDocument?.v ?? change.updateDescription?.updatedFields?.v;
	return typeof version === 'number' ? { topic, version } : null;
}

/**
 * Change records in `changeSignals` (owner pick R3-B d). A raise is one `$inc`; copies follow the records through a
 * MongoDB change stream (the launch database is a one-member replica set, so streams work there) and re-read them on
 * a timer, which is the callers' part.
 */
export class MongoChangeSignalRepository implements ChangeSignalPort {
	async bump(topic: string): Promise<number> {
		const raise = () =>
			ChangeSignalModel.findOneAndUpdate(
				{ _id: topic },
				{ $inc: { v: 1 }, $currentDate: { at: true } },
				{ upsert: true, returnDocument: 'after' },
			)
				.lean<ChangeSignalDoc>()
				.exec();
		let row: ChangeSignalDoc | null;
		try {
			row = await raise();
		} catch (error) {
			// Two first raises of one topic at once: one inserted it, so the other raises the row now there.
			if (!isDuplicateKey(error)) throw error;
			row = await raise();
		}
		return (row as ChangeSignalDoc).v;
	}

	async versions(topics: readonly string[]): Promise<ChangeVersions> {
		const versions: ChangeVersions = Object.fromEntries(topics.map((topic) => [topic, 0]));
		if (!topics.length) return versions;
		const rows = await ChangeSignalModel.find({ _id: { $in: [...topics] } }, { v: 1 })
			.lean<Pick<ChangeSignalDoc, '_id' | 'v'>[]>()
			.exec();
		for (const row of rows) versions[row._id] = row.v;
		return versions;
	}

	watch(onChange: (topic: string, version: number) => void, onError: (error: unknown) => void): ChangeSignalWatch {
		const stream = ChangeSignalModel.watch([
			{ $match: { operationType: { $in: ['insert', 'update', 'replace', 'delete'] } } },
		]);
		stream.on('change', (change: SignalChange) => {
			const signal = signalOf(change);
			if (signal) onChange(signal.topic, signal.version);
		});
		let open = true;
		// A closed stream reports "ChangeStream is closed" as an error too: only a failure of an open stream counts.
		stream.on('error', (error: unknown) => {
			if (!open) return;
			open = false;
			void stream.close().catch(() => undefined);
			onError(error);
		});
		return {
			close: async () => {
				open = false;
				await stream.close();
			},
		};
	}
}
