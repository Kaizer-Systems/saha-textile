import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { JobLeasePort, JobRunOutcome, JobRunRepository } from '@saha-textile/core-domain';
import { z } from 'zod';

import { maskPersonalData } from '../log-masking';

import { type ClusterOptions, errorText, pause } from './cluster-config';
import { CLUSTER_HOLDER, CLUSTER_OPTIONS, JOB_LEASES, JOB_RUNS } from './cluster-tokens';
import { copyOf } from './copy-name';
import { recordCutShort } from './cut-short';
import { Draining } from './draining';
import { keepLease } from './lease-keeper';

/** What a run is told about itself. */
export interface JobContext {
	readonly name: string;
	readonly holder: string;
	readonly token: string;
	/** Database time this run began (the lease's acquiredAt). */
	readonly startedAt: Date;
	/** Aborted when the lease is lost or the copy starts draining; long runs check it between items. */
	readonly signal: AbortSignal;
}

export type JobSchedule =
	| { readonly every: number; readonly at?: never }
	/** The next due time strictly after `after` (the sandbox's nightly 03:00 India time, say). */
	| { readonly at: (after: Date) => Date; readonly every?: never };

export type JobDefinition = JobSchedule & {
	/** Stable kebab-case id: the lease's `_id` and the run rows' `job`. Never renamed once released. */
	readonly name: string;
	/** Lapse time of a stopped holder's lease; renewed every third of it while the run lasts. */
	readonly leaseMs: number;
	/** 'every-run' (default) writes a run row per run; 'work-only' only when the run says it did something or fails. */
	readonly record?: 'every-run' | 'work-only';
	/** Returns what it did (kept in the run row), or nothing. A throw is caught, logged and recorded as failed. */
	run(context: JobContext): Promise<string | void>;
};

const isFunction = (value: unknown): boolean => typeof value === 'function';

const JobDefinitionShape = z
	.object({
		name: z.string().regex(/^[a-z][a-z0-9-]*$/, 'A job name is a kebab-case word.'),
		every: z.number().int().positive().optional(),
		at: z.custom<(after: Date) => Date>(isFunction).optional(),
		leaseMs: z.number().int().min(1_000),
		record: z.enum(['every-run', 'work-only']).optional(),
		run: z.custom<JobDefinition['run']>(isFunction, 'A job needs a run function.'),
	})
	.refine((job) => (job.every === undefined) !== (job.at === undefined), {
		message: 'A job runs either every so often or at set times, not both or neither.',
	});

/** Checks a job's definition and freezes it. */
export function defineJob(definition: JobDefinition): JobDefinition {
	JobDefinitionShape.parse(definition);
	return Object.freeze({ ...definition });
}

/** What one poll did: ran the job, ran it and it failed, found it not due or held elsewhere, or was not allowed to try. */
export type JobPollResult = 'ran' | 'failed' | 'not-taken' | 'busy' | 'stopped';

interface JobState {
	readonly job: JobDefinition;
	timer?: NodeJS.Timeout;
	running?: Promise<JobPollResult>;
	stop?: AbortController;
}

/**
 * One schedule, any copy (droplet brief round 3, R3-A). Each timed job is registered once by name; every copy polls it
 * every few seconds with jitter, and the copy whose conditional write takes the lease while the job is due runs it.
 * The next due time lives on the lease row, so it is the same for every copy and survives restarts. Each run is
 * written to `jobRuns` for the Release Console and the overlap checks. The lease only spaces runs out: work items
 * are still claimed and every outside effect still carries its key, because a lease can lapse under a slow holder.
 */
@Injectable()
export class ScheduledJobs implements OnApplicationBootstrap, OnApplicationShutdown {
	private readonly logger = new Logger('ScheduledJobs');
	private readonly jobs = new Map<string, JobState>();
	private started = false;
	private stopped = false;

	constructor(
		@Inject(JOB_LEASES) private readonly leases: JobLeasePort,
		@Inject(JOB_RUNS) private readonly runs: JobRunRepository,
		@Inject(CLUSTER_HOLDER) private readonly holder: string,
		@Inject(CLUSTER_OPTIONS) private readonly options: ClusterOptions,
		private readonly draining: Draining,
	) {
		draining.onDrain(() => this.stop());
	}

	/** Called from the owning service's `onModuleInit()`. */
	register(job: JobDefinition): void {
		const checked = defineJob(job);
		if (this.jobs.has(checked.name)) throw new Error(`Two timed jobs are named ${checked.name}.`);
		const state: JobState = { job: checked };
		this.jobs.set(checked.name, state);
		if (this.started) this.arm(state);
	}

	registered(): readonly string[] {
		return [...this.jobs.keys()];
	}

	/** Every registered job as it was defined, for the Release Console's Schedules page. */
	definitions(): readonly JobDefinition[] {
		return [...this.jobs.values()].map(({ job }) => job);
	}

	onApplicationBootstrap(): void {
		if (this.options.timers) this.start();
	}

	async onApplicationShutdown(): Promise<void> {
		await this.stop();
	}

	/** Starts every job's poll timer. */
	start(): void {
		if (this.started || this.stopped) return;
		this.started = true;
		for (const state of this.jobs.values()) this.arm(state);
	}

	/** Stops polling, asks running runs to stop, and waits for them up to the drain's limit. */
	async stop(): Promise<void> {
		this.stopped = true;
		this.started = false;
		const running: Promise<JobPollResult>[] = [];
		for (const state of this.jobs.values()) {
			clearTimeout(state.timer);
			state.stop?.abort(new Error('draining'));
			if (state.running) running.push(state.running);
		}
		if (running.length) await Promise.race([Promise.allSettled(running), pause(this.options.drainJobWaitMs)]);
	}

	/** One poll of one job now: take the lease if the job is due, run it, give the lease back with the next due time. */
	poll(name: string): Promise<JobPollResult> {
		const state = this.jobs.get(name);
		if (!state) throw new Error(`No timed job is named ${name}.`);
		if (this.stopped || this.draining.isDraining()) return Promise.resolve('stopped');
		if (state.running) return Promise.resolve('busy');
		const running = this.pollOnce(state).finally(() => {
			state.running = undefined;
			state.stop = undefined;
		});
		state.running = running;
		return running;
	}

	/** Every so often, or up to half the job's interval for a job due every few seconds; plus jitter. */
	private period(job: JobDefinition): number {
		const every = job.every === undefined ? undefined : this.interval(job.every);
		const base =
			every === undefined ? this.options.pollMs : Math.min(this.options.pollMs, Math.max(1_000, every / 2));
		const jitter = base >= this.options.pollMs ? base : base / 2;
		return Math.round(base + Math.random() * jitter);
	}

	private interval(every: number): number {
		return Math.max(1, Math.round(every / this.options.speed));
	}

	private arm(state: JobState): void {
		state.timer = setTimeout(() => {
			void this.poll(state.job.name).finally(() => {
				if (this.started) this.arm(state);
			});
		}, this.period(state.job));
		state.timer.unref();
	}

	private nextRunAt(job: JobDefinition, startedAt: Date): Date {
		return job.at ? job.at(startedAt) : new Date(startedAt.getTime() + this.interval(job.every));
	}

	private async pollOnce(state: JobState): Promise<JobPollResult> {
		const { job } = state;
		let lease;
		try {
			lease = await this.leases.acquire(job.name, this.holder, job.leaseMs, {
				dueOnly: true,
				...(job.at ? { firstRunAt: job.at(new Date()) } : {}),
			});
		} catch (error) {
			this.logger.warn(`${job.name}: its lease could not be read (${errorText(error)}).`);
			return 'failed';
		}
		if (!lease) return 'not-taken';
		await recordCutShort(this.runs, job.name, lease, this.holder, (message) => this.logger.warn(message));
		const keeper = keepLease(this.leases, lease, job.leaseMs, {
			onLost: (reason) => this.logger.warn(`${job.name}: its lease was lost while running (${reason}).`),
		});
		const stop = new AbortController();
		state.stop = stop;
		const signal = AbortSignal.any([stop.signal, keeper.signal]);
		let outcome: JobRunOutcome = 'done';
		let detail: string;
		try {
			const said = await job.run({
				name: job.name,
				holder: this.holder,
				token: lease.token,
				startedAt: lease.acquiredAt,
				signal,
			});
			detail = typeof said === 'string' ? said : '';
		} catch (error) {
			outcome = 'failed';
			detail = errorText(error);
			this.logger.warn(`${job.name} failed: ${detail}`);
		} finally {
			keeper.stop();
		}
		if (outcome === 'done' && !keeper.held()) outcome = 'lost';
		// A round that ended after this copy was told to stop (a deploy's drain, a restart) may have ended early: a job
		// that honours the stop signal returns what it did so far. Nobody but the job knows, so the round counts as cut
		// short, never as done, and the job stays due: another copy runs it within its next poll, not an interval later
		// (an hour, for the hourly jobs). Running a finished round again is harmless: every item is claimed or keyed.
		const stoppedEarly = stop.signal.aborted;
		if (stoppedEarly && outcome === 'done') {
			outcome = 'lost';
			detail = `${copyOf(this.holder)} was stopping and ended the round early; it stays due for another copy${detail ? ` (it had said: ${detail})` : ''}`;
		}
		// The run is recorded before the lease is given back, so its finish time is always before the next run's start.
		try {
			if (job.record !== 'work-only' || detail || outcome !== 'done')
				await this.runs.record({
					job: job.name,
					holder: this.holder,
					token: lease.token,
					startedAt: lease.acquiredAt,
					outcome,
					// Kept 14 days in the database: an error's text can carry an email, a phone number or a key.
					detail: maskPersonalData(detail),
				});
		} catch (error) {
			this.logger.warn(`${job.name}: the run was not recorded (${errorText(error)}).`);
		}
		try {
			await this.leases.release(keeper.current(), {
				nextRunAt: stoppedEarly ? lease.acquiredAt : this.nextRunAt(job, lease.acquiredAt),
			});
		} catch (error) {
			this.logger.warn(`${job.name}: its lease was not given back (${errorText(error)}); it lapses on its own.`);
		}
		return outcome === 'failed' ? 'failed' : 'ran';
	}
}
