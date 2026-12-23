import { Logger } from '@nestjs/common';
import type { JobLease } from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChangeSignals, SignalledValue } from '../src/infra/cluster/change-signals';
import {
	type ClusterOptions,
	clusterHolder,
	clusterOptionsFrom,
	errorText,
	pause,
} from '../src/infra/cluster/cluster-config';
import { Draining, attachReadinessDrain } from '../src/infra/cluster/draining';
import { keepLease } from '../src/infra/cluster/lease-keeper';
import { ReleaseLeaseHeldError, RELEASE_LEASE, withReleaseLease } from '../src/infra/cluster/release-lease';
import { defineJob, type JobContext, ScheduledJobs } from '../src/infra/cluster/scheduled-jobs';
import { RedisCounterStore, SHARED_LIMIT_PREFIX, SharedLimit } from '../src/infra/cluster/shared-limit';
import { defineStartupTask, StartupTasks } from '../src/infra/cluster/startup-tasks';
import { MemoryLeases, MemoryRuns, MemorySignals } from './cluster-memory-ports';

const options = (over: Partial<ClusterOptions> = {}): ClusterOptions => ({
	timers: true,
	startupTasks: true,
	pollMs: 5_000,
	speed: 1,
	rereadMs: 30_000,
	drainDelayMs: 0,
	drainJobWaitMs: 20_000,
	...over,
});

const lease = (over: Partial<JobLease> = {}): JobLease => ({
	name: 'job',
	holder: 'copy-a',
	token: 't1',
	acquiredAt: new Date(0),
	until: new Date(60_000),
	nextRunAt: null,
	mark: null,
	...over,
});

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
	error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
	log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('cluster options', () => {
	it('turns timers off under Vitest and the documentation build, and start-up tasks off only for the documentation build', () => {
		const config = { cluster: { jobSpeed: 60, drainDelayMs: 5_000 } };
		expect(clusterOptionsFrom(config, {})).toEqual({
			timers: true,
			startupTasks: true,
			pollMs: 5_000,
			speed: 60,
			rereadMs: 30_000,
			drainDelayMs: 5_000,
			drainJobWaitMs: 20_000,
		});
		expect(clusterOptionsFrom(config, { VITEST: 'true' })).toMatchObject({ timers: false, startupTasks: true });
		expect(clusterOptionsFrom(config, { SAHA_TEXTILE_DOCUMENTATION_BUILD: '1' })).toMatchObject({
			timers: false,
			startupTasks: false,
		});
		expect(clusterOptionsFrom(config)).toMatchObject({ timers: false });
	});

	it('names a holder by host, process and a random part', () => {
		expect(clusterHolder()).toMatch(new RegExp(`^.+:${process.pid}:[0-9a-f]{8}$`));
		expect(clusterHolder('release-steps')).toMatch(/^release-steps:.+:\d+:[0-9a-f]{8}$/);
		expect(errorText(new Error('down'))).toBe('down');
		expect(errorText('plain')).toBe('plain');
	});

	it('pauses without holding the process', async () => {
		vi.useFakeTimers();
		const done = vi.fn();
		void pause(1_000).then(done);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(done).toHaveBeenCalledOnce();
	});
});

describe('Draining', () => {
	it('starts once, runs every hook, survives a failing one, and waits its delay', async () => {
		vi.useFakeTimers();
		const draining = new Draining({ drainDelayMs: 2_000 });
		const first = vi.fn();
		const gone = vi.fn();
		draining.onDrain(first);
		draining.onDrain(() => {
			throw new Error('lease store away');
		});
		const unsubscribe = draining.onDrain(gone);
		unsubscribe();
		expect(draining.isDraining()).toBe(false);
		const done = vi.fn();
		const started = draining.beforeApplicationShutdown('SIGTERM').then(done);
		expect(draining.isDraining()).toBe(true);
		expect(draining.start('again')).toBe(draining.start('later'));
		await vi.advanceTimersByTimeAsync(1_999);
		expect(done).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await started;
		expect(first).toHaveBeenCalledExactlyOnceWith('SIGTERM');
		expect(gone).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledWith('A drain step failed: lease store away');
		expect(log).toHaveBeenCalledWith(expect.stringContaining('Draining (SIGTERM)'));
	});

	it('names a shutdown without a signal, and waits nothing without a delay', async () => {
		const draining = new Draining({ drainDelayMs: 0 });
		await draining.beforeApplicationShutdown();
		expect(log).toHaveBeenCalledWith(expect.stringContaining('Draining (shutdown)'));
	});
});

describe('keepLease', () => {
	it('renews every third of the lease time and keeps the newest lease', async () => {
		vi.useFakeTimers();
		const renewed = lease({ token: 't1', until: new Date(90_000) });
		const leases = { renew: vi.fn().mockResolvedValue(renewed) } as never as MemoryLeases;
		const keeper = keepLease(leases, lease(), 30_000);
		await vi.advanceTimersByTimeAsync(10_000);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(leases.renew).toHaveBeenCalledTimes(2);
		expect(keeper.current()).toBe(renewed);
		expect(keeper.held()).toBe(true);
		keeper.stop();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(leases.renew).toHaveBeenCalledTimes(2);
	});

	it('answers lost at once when another holder took the lease', async () => {
		vi.useFakeTimers();
		const onLost = vi.fn();
		const keeper = keepLease({ renew: vi.fn().mockResolvedValue(null) } as never, lease(), 3_000, { onLost });
		await vi.advanceTimersByTimeAsync(1_000);
		expect(keeper.held()).toBe(false);
		expect(keeper.signal.aborted).toBe(true);
		expect(onLost).toHaveBeenCalledExactlyOnceWith('taken over by another holder');
		const quiet = keepLease({ renew: vi.fn().mockResolvedValue(null) } as never, lease(), 3_000);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(quiet.held()).toBe(false);
	});

	it('keeps trying through failed renewals until the lease time has passed', async () => {
		vi.useFakeTimers();
		let now = 0;
		const onLost = vi.fn();
		const renew = vi.fn().mockRejectedValue(new Error('no primary'));
		const keeper = keepLease({ renew } as never, lease(), 3_000, { onLost, now: () => now });
		now = 1_000;
		await vi.advanceTimersByTimeAsync(1_000);
		expect(keeper.held()).toBe(true);
		now = 3_000;
		await vi.advanceTimersByTimeAsync(1_000);
		expect(keeper.held()).toBe(false);
		expect(onLost).toHaveBeenCalledWith('not renewed within its time: no primary');
		await vi.advanceTimersByTimeAsync(5_000);
		expect(renew).toHaveBeenCalledTimes(2);
	});

	it('says nothing about a renewal that ends after it was stopped', async () => {
		vi.useFakeTimers();
		const onLost = vi.fn();
		let answer: (value: JobLease | null) => void = () => undefined;
		const keeper = keepLease({ renew: () => new Promise((done) => (answer = done)) } as never, lease(), 3_000, {
			onLost,
		});
		await vi.advanceTimersByTimeAsync(1_000);
		keeper.stop();
		answer(null);
		await vi.advanceTimersByTimeAsync(0);
		expect(onLost).not.toHaveBeenCalled();
		let fail: (error: Error) => void = () => undefined;
		const second = keepLease({ renew: () => new Promise((_, no) => (fail = no)) } as never, lease(), 3_000, {
			onLost,
			now: () => 10_000,
		});
		await vi.advanceTimersByTimeAsync(1_000);
		second.stop();
		fail(new Error('late'));
		await vi.advanceTimersByTimeAsync(0);
		expect(onLost).not.toHaveBeenCalled();
	});
});

describe('defineJob', () => {
	const run = async () => undefined;
	it('accepts a job run every so often or at set times, and refuses anything else', () => {
		expect(defineJob({ name: 'cash-suspense', every: 60_000, leaseMs: 60_000, run })).toMatchObject({
			every: 60_000,
		});
		expect(Object.isFrozen(defineJob({ name: 'nightly', at: () => new Date(), leaseMs: 60_000, run }))).toBe(true);
		expect(() => defineJob({ name: 'Bad Name', every: 1_000, leaseMs: 1_000, run })).toThrow('kebab-case');
		expect(() =>
			defineJob({ name: 'both', every: 1_000, at: () => new Date(), leaseMs: 1_000, run } as never),
		).toThrow('not both or neither');
		expect(() => defineJob({ name: 'neither', leaseMs: 1_000, run } as never)).toThrow('not both or neither');
		expect(() => defineJob({ name: 'short', every: 1_000, leaseMs: 10, run })).toThrow();
		expect(() => defineJob({ name: 'no-run', every: 1_000, leaseMs: 1_000 } as never)).toThrow('run function');
	});
});

describe('ScheduledJobs', () => {
	let now: number;
	let leases: MemoryLeases;
	let runs: MemoryRuns;
	let draining: Draining;
	const make = (holder = 'copy-a', over: Partial<ClusterOptions> = {}) =>
		new ScheduledJobs(leases, runs, holder, options(over), draining);

	beforeEach(() => {
		now = 1_000_000;
		leases = new MemoryLeases(() => now);
		runs = new MemoryRuns(() => now);
		draining = new Draining({ drainDelayMs: 0 });
	});

	it('runs a due job in one copy, records it, and makes the next run due one interval later for every copy', async () => {
		const a = make('copy-a');
		const b = make('copy-b');
		const work = vi.fn(async (_context: JobContext) => 'settled 2 payments');
		const job = defineJob({ name: 'shop-payment-round', every: 60_000, leaseMs: 120_000, run: work });
		a.register(job);
		b.register(job);
		expect(a.registered()).toEqual(['shop-payment-round']);
		expect(() => a.register(job)).toThrow('Two timed jobs are named shop-payment-round.');
		const results = await Promise.all([a.poll('shop-payment-round'), b.poll('shop-payment-round')]);
		expect(results.sort()).toEqual(['not-taken', 'ran']);
		expect(work).toHaveBeenCalledOnce();
		expect(work.mock.calls[0]?.[0]).toMatchObject({ name: 'shop-payment-round', startedAt: new Date(now) });
		expect(runs.rows).toEqual([expect.objectContaining({ outcome: 'done', detail: 'settled 2 payments' })]);
		expect(leases.rows.get('shop-payment-round')?.nextRunAt).toEqual(new Date(now + 60_000));
		await expect(b.poll('shop-payment-round')).resolves.toBe('not-taken');
		now += 60_000;
		await expect(b.poll('shop-payment-round')).resolves.toBe('ran');
		expect(() => a.poll('nothing')).toThrow('No timed job is named nothing.');
	});

	it('records a failed run, a lost lease, and keeps quiet runs of a work-only job out of the record', async () => {
		const jobs = make();
		jobs.register(
			defineJob({
				name: 'fails',
				every: 1_000,
				leaseMs: 3_000,
				run: async () => {
					throw new Error('gateway down');
				},
			}),
		);
		await expect(jobs.poll('fails')).resolves.toBe('failed');
		expect(runs.rows.at(-1)).toMatchObject({ job: 'fails', outcome: 'failed', detail: 'gateway down' });
		expect(warn).toHaveBeenCalledWith('fails failed: gateway down');

		let idle = true;
		jobs.register(
			defineJob({
				name: 'undo-send',
				every: 2_000,
				leaseMs: 3_000,
				record: 'work-only',
				run: async () => (idle ? undefined : 'sent 1'),
			}),
		);
		await jobs.poll('undo-send');
		expect(runs.rows.some((row) => row.job === 'undo-send')).toBe(false);
		idle = false;
		now += 2_000;
		await jobs.poll('undo-send');
		expect(runs.rows.at(-1)).toMatchObject({ job: 'undo-send', detail: 'sent 1' });

		jobs.register(
			defineJob({
				name: 'taken-over',
				every: 1_000,
				leaseMs: 3_000,
				run: async (context) => {
					// Another copy takes the lapsed lease while this run is still going.
					const row = leases.rows.get('taken-over');
					if (row) row.token = 'someone-else';
					await vi.advanceTimersByTimeAsync(1_000);
					expect(context.signal.aborted).toBe(true);
				},
			}),
		);
		vi.useFakeTimers();
		await expect(jobs.poll('taken-over')).resolves.toBe('ran');
		expect(runs.rows.at(-1)).toMatchObject({ job: 'taken-over', outcome: 'lost' });
	});

	it('answers busy while a run is going, stopped while draining, and failed when the lease cannot be read', async () => {
		const jobs = make();
		let finish: () => void = () => undefined;
		let started = 0;
		jobs.register(
			defineJob({
				name: 'slow',
				every: 1_000,
				leaseMs: 3_000,
				run: () => new Promise<void>((done) => ((finish = done), (started += 1))),
			}),
		);
		const first = jobs.poll('slow');
		await expect(jobs.poll('slow')).resolves.toBe('busy');
		await vi.waitFor(() => expect(started).toBe(1));
		finish();
		await expect(first).resolves.toBe('ran');

		vi.spyOn(leases, 'acquire').mockRejectedValueOnce(new Error('no primary'));
		await expect(jobs.poll('slow')).resolves.toBe('failed');
		expect(warn).toHaveBeenCalledWith('slow: its lease could not be read (no primary).');

		vi.spyOn(runs, 'record').mockRejectedValueOnce(new Error('disk full'));
		now += 5_000;
		const again = jobs.poll('slow');
		await vi.waitFor(() => expect(started).toBe(2));
		finish();
		await again;
		expect(warn).toHaveBeenCalledWith('slow: the run was not recorded (disk full).');
		// The lease is still given back, with the next due time.
		expect(leases.rows.get('slow')).toMatchObject({ holder: null, nextRunAt: new Date(now + 1_000) });

		vi.spyOn(leases, 'release').mockRejectedValueOnce(new Error('no primary'));
		now += 5_000;
		const third = jobs.poll('slow');
		await vi.waitFor(() => expect(started).toBe(3));
		finish();
		await third;
		expect(warn).toHaveBeenCalledWith('slow: its lease was not given back (no primary); it lapses on its own.');
		expect(runs.rows.at(-1)).toMatchObject({ job: 'slow', outcome: 'done' });

		await draining.start('SIGTERM');
		await expect(jobs.poll('slow')).resolves.toBe('stopped');
	});

	it('works out the first and next run of a job at set times', async () => {
		const jobs = make();
		const at = vi.fn((after: Date) => new Date(after.getTime() + 3_600_000));
		jobs.register(defineJob({ name: 'sandbox-nightly-reset', at, leaseMs: 60_000, run: async () => undefined }));
		await expect(jobs.poll('sandbox-nightly-reset')).resolves.toBe('not-taken');
		expect(leases.rows.get('sandbox-nightly-reset')?.nextRunAt?.getTime()).toBeGreaterThan(Date.now());
		leases.rows.get('sandbox-nightly-reset')!.nextRunAt = new Date(now - 1);
		await expect(jobs.poll('sandbox-nightly-reset')).resolves.toBe('ran');
		expect(leases.rows.get('sandbox-nightly-reset')?.nextRunAt).toEqual(new Date(now + 3_600_000));
	});

	it('polls on timers with jitter, faster for a job due every few seconds, and at JOB_SPEED', async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, 'random').mockReturnValue(0);
		const jobs = make('copy-a', { speed: 60 });
		const often = vi.fn(async () => undefined);
		const hourly = vi.fn(async () => undefined);
		jobs.register(defineJob({ name: 'undo-send', every: 2_000, leaseMs: 3_000, run: often }));
		jobs.onApplicationBootstrap();
		jobs.register(defineJob({ name: 'cash-suspense', every: 3_600_000, leaseMs: 60_000, run: hourly }));
		jobs.start();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(often).toHaveBeenCalledOnce();
		expect(hourly).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(4_000);
		expect(hourly).toHaveBeenCalledOnce();
		// At 60 times the speed an hour is a minute.
		expect(leases.rows.get('cash-suspense')?.nextRunAt).toEqual(new Date(now + 60_000));
		await jobs.onApplicationShutdown();
		const calls = often.mock.calls.length;
		await vi.advanceTimersByTimeAsync(10_000);
		expect(often).toHaveBeenCalledTimes(calls);
		jobs.start();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(often).toHaveBeenCalledTimes(calls);
	});

	it('polls a job at set times every few seconds, and arms no new poll once stopped mid-run', async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, 'random').mockReturnValue(0);
		const jobs = make('copy-a', { drainJobWaitMs: 10 });
		let finish: () => void = () => undefined;
		const at = vi.fn((_after: Date) => new Date(0));
		jobs.register(
			defineJob({
				name: 'nightly',
				at,
				leaseMs: 60_000,
				run: () => new Promise<void>((done) => (finish = done)),
			}),
		);
		jobs.start();
		await vi.advanceTimersByTimeAsync(5_000);
		await vi.waitFor(() => expect(leases.rows.get('nightly')?.holder).toBe('copy-a'));
		expect(at).toHaveBeenCalled();
		const stopping = jobs.stop();
		finish();
		await stopping;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('starts nothing without timers, and a drain waits for a running run up to its limit', async () => {
		vi.useFakeTimers();
		const quiet = make('copy-a', { timers: false, drainJobWaitMs: 1_000 });
		quiet.onApplicationBootstrap();
		let seen: AbortSignal | undefined;
		quiet.register(
			defineJob({
				name: 'long',
				every: 1_000,
				leaseMs: 60_000,
				run: (context) => {
					seen = context.signal;
					return new Promise(() => undefined);
				},
			}),
		);
		void quiet.poll('long');
		await vi.advanceTimersByTimeAsync(0);
		const stopped = vi.fn();
		void draining.start('SIGTERM').then(stopped);
		await vi.advanceTimersByTimeAsync(999);
		expect(seen?.aborted).toBe(true);
		expect(stopped).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(stopped).toHaveBeenCalledOnce();
		await make().stop();
	});
});

describe('defineStartupTask and StartupTasks', () => {
	let leases: MemoryLeases;
	let signals: MemorySignals;
	let draining: Draining;
	const make = (holder = 'copy-a', on = true) =>
		new StartupTasks(leases, signals, holder, { startupTasks: on }, draining);

	beforeEach(() => {
		leases = new MemoryLeases();
		signals = new MemorySignals();
		draining = new Draining({ drainDelayMs: 0 });
	});

	it('refuses a lease task without its lease time, a bad name and a duplicate', () => {
		const run = async () => undefined;
		expect(() => defineStartupTask({ name: 'x', safeTwice: 'lease', run })).toThrow('needs leaseMs');
		expect(() => defineStartupTask({ name: 'X y', safeTwice: 'keyed', run })).toThrow('kebab-case');
		const tasks = make();
		tasks.register({ name: 'media-roles', safeTwice: 'keyed', run });
		expect(() => tasks.register({ name: 'media-roles', safeTwice: 'keyed', run })).toThrow('Two start-up tasks');
		expect(tasks.registered().map((task) => task.name)).toEqual(['media-roles']);
	});

	it('runs every task in order at start, logs what each said, and never lets one failure stop the rest', async () => {
		const tasks = make();
		const order: string[] = [];
		tasks.register({ name: 'books-start', safeTwice: 'versioned', run: async () => void order.push('books') });
		tasks.register({
			name: 'tds-legs',
			safeTwice: 'keyed',
			run: async () => {
				order.push('tds');
				throw new Error('ledger away');
			},
		});
		tasks.register({
			name: 'edocs-status',
			safeTwice: 'read',
			run: async () => (order.push('edocs'), 'connected'),
		});
		await tasks.onApplicationBootstrap();
		expect(order).toEqual(['books', 'tds', 'edocs']);
		expect(error).toHaveBeenCalledWith('tds-legs failed at start: ledger away');
		expect(log).toHaveBeenCalledWith('edocs-status: connected');
		await expect(tasks.runAll()).resolves.toEqual([
			{ name: 'books-start', outcome: 'done', detail: '' },
			{ name: 'tds-legs', outcome: 'failed', detail: 'ledger away' },
			{ name: 'edocs-status', outcome: 'done', detail: 'connected' },
		]);
		const off = make('copy-a', false);
		const never = vi.fn();
		off.register({ name: 'never', safeTwice: 'keyed', run: never });
		await off.onApplicationBootstrap();
		expect(never).not.toHaveBeenCalled();
		await draining.start('SIGTERM');
		await expect(tasks.runAll()).resolves.toEqual([
			{ name: 'books-start', outcome: 'skipped', detail: 'the copy is stopping' },
			{ name: 'tds-legs', outcome: 'skipped', detail: 'the copy is stopping' },
			{ name: 'edocs-status', outcome: 'skipped', detail: 'the copy is stopping' },
		]);
	});

	it('runs a lease task in one copy, once per release, and again after the next release', async () => {
		const a = make('copy-a');
		const b = make('copy-b');
		const work = vi.fn(async (context: { releaseId: string }) => `ran for ${context.releaseId}`);
		const task = { name: 'search-catch-up', safeTwice: 'lease' as const, leaseMs: 60_000, run: work };
		a.register(task);
		b.register(task);
		const both = await Promise.all([a.runAll(), b.runAll()]);
		expect(work).toHaveBeenCalledOnce();
		expect(
			both
				.flat()
				.map((outcome) => outcome.outcome)
				.sort(),
		).toEqual(['done', 'skipped']);
		await expect(b.runAll()).resolves.toEqual([
			{ name: 'search-catch-up', outcome: 'skipped', detail: 'already ran for release-0' },
		]);
		await signals.bump('release');
		await expect(b.runAll()).resolves.toEqual([
			{ name: 'search-catch-up', outcome: 'done', detail: 'ran for release-1' },
		]);
		expect(leases.rows.get('startup:search-catch-up')?.mark).toBe('release-1');

		// A lease task that fails gives the lease back without marking the release, so the next start tries again.
		const failing = make('copy-c');
		failing.register({
			name: 'fails',
			safeTwice: 'lease',
			leaseMs: 60_000,
			run: async () => Promise.reject(new Error('x')),
		});
		await expect(failing.runAll()).resolves.toEqual([{ name: 'fails', outcome: 'failed', detail: 'x' }]);
		expect(leases.rows.get('startup:fails')).toMatchObject({ holder: null, mark: null });
		vi.spyOn(signals, 'versions').mockResolvedValueOnce({});
		await expect(failing.runAll()).resolves.toEqual([{ name: 'fails', outcome: 'failed', detail: 'x' }]);
	});
});

describe('withReleaseLease', () => {
	it('runs the work holding the release lease, gives it back, and refuses a second runner', async () => {
		const leases = new MemoryLeases();
		const seen: string[] = [];
		const result = await withReleaseLease(leases, 'runner-1', async (guard) => {
			seen.push(guard.holder, guard.token);
			guard.assertHeld();
			await expect(withReleaseLease(leases, 'runner-2', async () => 'never')).rejects.toThrow(
				/Another release-steps run holds the release lock \(runner-1, until .+Z\)/,
			);
			return 'released';
		});
		expect(result).toBe('released');
		expect(seen[0]).toBe('runner-1');
		expect(leases.rows.get(RELEASE_LEASE)?.holder).toBeNull();
	});

	it('stops the work once the lease is lost, and gives back even when the store is away', async () => {
		vi.useFakeTimers();
		const leases = new MemoryLeases();
		vi.spyOn(leases, 'renew').mockResolvedValue(null);
		vi.spyOn(leases, 'release').mockRejectedValue(new Error('away'));
		await expect(
			withReleaseLease(
				leases,
				'runner-1',
				async (guard) => {
					await vi.advanceTimersByTimeAsync(1_000);
					guard.assertHeld();
				},
				3_000,
			),
		).rejects.toThrow('The release lock was lost');
	});

	it('says plainly when the lock could not be taken and nobody is named', () => {
		expect(new ReleaseLeaseHeldError(null, null).message).toBe(
			'The release lock could not be taken. Nothing was changed; run again.',
		);
		expect(new ReleaseLeaseHeldError('runner-9', null).message).toContain('until unknown');
	});

	it('reads the holder when the lock is taken, and names nobody for a released row', async () => {
		const leases = new MemoryLeases();
		vi.spyOn(leases, 'acquire').mockResolvedValueOnce(null).mockResolvedValueOnce(null);
		await expect(withReleaseLease(leases, 'runner-1', async () => 'x')).rejects.toThrow('could not be taken');
		leases.rows.set(RELEASE_LEASE, {
			holder: null,
			token: null,
			acquiredAt: null,
			until: 0,
			nextRunAt: null,
			mark: null,
		});
		await expect(withReleaseLease(leases, 'runner-1', async () => 'x')).rejects.toThrow('could not be taken');
	});
});

describe('SignalledValue', () => {
	it('loads once, keeps the value for its age, loads again after it, and drops it when told', async () => {
		let now = 0;
		let version = 0;
		const load = vi.fn(async () => (version += 1));
		const cache = new SignalledValue(load, 1_000, () => now);
		const [x, y] = await Promise.all([cache.get(), cache.get()]);
		expect([x, y]).toEqual([1, 1]);
		expect(load).toHaveBeenCalledOnce();
		now = 999;
		await expect(cache.get()).resolves.toBe(1);
		now = 1_000;
		await expect(cache.get()).resolves.toBe(2);
		cache.invalidate();
		await expect(cache.get()).resolves.toBe(3);
	});

	it('hands a load that a change overtook to its callers, but does not keep it', async () => {
		let release: (value: string) => void = () => undefined;
		const load = vi.fn(() => new Promise<string>((done) => (release = done)));
		const cache = new SignalledValue(load, 60_000);
		const first = cache.get();
		cache.invalidate();
		release('old');
		await expect(first).resolves.toBe('old');
		const second = cache.get();
		release('new');
		await expect(second).resolves.toBe('new');
		expect(load).toHaveBeenCalledTimes(2);
		await expect(cache.get()).resolves.toBe('new');
		expect(load).toHaveBeenCalledTimes(2);
		new SignalledValue(async () => 1, 10).invalidate();
	});
});

describe('ChangeSignals', () => {
	let port: MemorySignals;
	let draining: Draining;
	const make = (over: Partial<ClusterOptions> = {}) => new ChangeSignals(port, options(over), draining);

	beforeEach(() => {
		port = new MemorySignals();
		draining = new Draining({ drainDelayMs: 0 });
	});

	it('drops a cache in this copy at once when it raises a topic, and in the other copy through the stream', async () => {
		const mine = make();
		const theirs = make();
		mine.start();
		theirs.start();
		mine.start();
		let words = ['silk'];
		const load = vi.fn(async () => [...words]);
		const here = mine.cache('search-vocabulary', load, { maxAgeMs: 60_000 });
		const there = theirs.cache(['search-vocabulary', 'languages'], load, { maxAgeMs: 60_000 });
		await here.get();
		await there.get();
		words = ['silk', 'cotton'];
		await mine.bump('search-vocabulary');
		await expect(here.get()).resolves.toEqual(['silk', 'cotton']);
		await expect(there.get()).resolves.toEqual(['silk', 'cotton']);
		expect(load).toHaveBeenCalledTimes(4);
		await mine.stop();
		await theirs.onApplicationShutdown();
	});

	it('re-reads every 30 s, catches a change the stream missed, and opens a failed stream again', async () => {
		vi.useFakeTimers();
		const signals = make();
		const seen: number[] = [];
		const unsubscribe = signals.onChange('brand', (version) => seen.push(version));
		signals.onApplicationBootstrap();
		port.fail(new Error('connection reset'));
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('The change stream stopped (connection reset)'));
		port.versionsOf.set('brand', 4);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(seen).toEqual([4]);
		expect(port.watchers.size).toBe(1);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(seen).toEqual([4]);
		unsubscribe();
		await port.bump('brand');
		expect(seen).toEqual([4]);
		await signals.stop();
		await vi.advanceTimersByTimeAsync(60_000);
	});

	it('survives a failed raise, a failed re-read, a stream that will not open and a listener that throws', async () => {
		const signals = make({ timers: false });
		signals.onApplicationBootstrap();
		await signals.reread();
		const seen: number[] = [];
		signals.onChange('brand', (version) => seen.push(version));
		signals.onChange('brand', () => {
			throw new Error('listener broke');
		});
		vi.spyOn(port, 'bump').mockRejectedValueOnce(new Error('no primary'));
		await signals.bump('brand');
		expect(seen).toEqual([0]);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('The change of brand was not recorded (no primary)'));
		expect(warn).toHaveBeenCalledWith('A listener of brand failed (listener broke).');
		await signals.bump('brand');
		expect(seen).toEqual([0, 1]);
		vi.spyOn(port, 'bump').mockRejectedValueOnce(new Error('again'));
		await signals.bump('brand');
		expect(seen).toEqual([0, 1, 1]);
		vi.spyOn(port, 'versions').mockRejectedValueOnce(new Error('timed out'));
		await signals.reread();
		expect(warn).toHaveBeenCalledWith('Change records not re-read (timed out).');
		vi.spyOn(port, 'versions').mockResolvedValueOnce({});
		await signals.reread();
		vi.spyOn(port, 'watch').mockImplementationOnce(() => {
			throw new Error('not a replica set');
		});
		signals.start();
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining('The change stream did not open (not a replica set)'),
		);
		await signals.bump('nobody-listens');
		await draining.start('SIGTERM');
	});

	it('closes a stream that fails to close without complaint', async () => {
		const signals = make();
		vi.spyOn(port, 'watch').mockReturnValueOnce({ close: () => Promise.reject(new Error('already closed')) });
		signals.start();
		await expect(signals.stop()).resolves.toBeUndefined();
	});

	it('stops cleanly when stopped while a re-read is under way', async () => {
		vi.useFakeTimers();
		const signals = make();
		signals.onChange('brand', () => undefined);
		let answer: (versions: Record<string, number>) => void = () => undefined;
		vi.spyOn(port, 'versions').mockImplementationOnce(() => new Promise((done) => (answer = done)));
		signals.start();
		await vi.advanceTimersByTimeAsync(30_000);
		await signals.stop();
		answer({ brand: 2 });
		await vi.advanceTimersByTimeAsync(60_000);
		expect(port.watchers.size).toBe(0);
	});
});

describe('SharedLimit', () => {
	it('allows up to the limit across copies and says when to try again', async () => {
		const counts = new Map<string, number>();
		const store = {
			hit: vi.fn(async (key: string) => {
				counts.set(key, (counts.get(key) ?? 0) + 1);
				return { count: counts.get(key) as number, resetInMs: 40_000 };
			}),
		};
		const limit = new SharedLimit(store);
		await expect(limit.take('ops:1.2.3.4', 2, 60_000)).resolves.toEqual({
			allowed: true,
			remaining: 1,
			retryAfterMs: 0,
		});
		await expect(limit.take('ops:1.2.3.4', 2, 60_000)).resolves.toEqual({
			allowed: true,
			remaining: 0,
			retryAfterMs: 0,
		});
		await expect(limit.take('ops:1.2.3.4', 2, 60_000)).resolves.toEqual({
			allowed: false,
			remaining: 0,
			retryAfterMs: 40_000,
		});
		expect(store.hit).toHaveBeenCalledWith(`${SHARED_LIMIT_PREFIX}ops:1.2.3.4`, 60_000);
		await limit.onApplicationShutdown();
	});

	it('lets requests through when Redis cannot answer, warning at most once a minute', async () => {
		let now = 0;
		const close = vi.fn(async () => undefined);
		const open = vi.fn();
		const limit = new SharedLimit(
			{ hit: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')), close, open },
			() => now,
			true,
		);
		limit.onApplicationBootstrap();
		expect(open).toHaveBeenCalledOnce();
		await expect(limit.take('k', 1, 1_000)).resolves.toEqual({ allowed: true, remaining: 1, retryAfterMs: 0 });
		now = 59_999;
		await limit.take('k', 1, 1_000);
		expect(warn).toHaveBeenCalledOnce();
		now = 60_000;
		await limit.take('k', 1, 1_000);
		expect(warn).toHaveBeenCalledTimes(2);
		expect(warn).toHaveBeenCalledWith(
			'Shared limits are not being counted (ECONNREFUSED); requests are let through.',
		);
		await limit.onApplicationShutdown();
		expect(close).toHaveBeenCalledOnce();
	});
});

describe('RedisCounterStore', () => {
	it('counts with one script call and reads the window left', async () => {
		const client = {
			eval: vi.fn().mockResolvedValueOnce([3, 12_000]).mockResolvedValueOnce([1, -1]),
			disconnect: vi.fn(),
			status: 'ready',
			connect: vi.fn(),
		};
		const store = new RedisCounterStore(client);
		await expect(store.hit('saha-textile:limit:k', 60_000)).resolves.toEqual({ count: 3, resetInMs: 12_000 });
		await expect(store.hit('saha-textile:limit:k', 60_000)).resolves.toEqual({ count: 1, resetInMs: 60_000 });
		expect(client.eval).toHaveBeenCalledWith(
			expect.stringContaining("redis.call('INCR', KEYS[1])"),
			1,
			'saha-textile:limit:k',
			60_000,
		);
		client.eval.mockResolvedValueOnce('OK');
		await expect(store.hit('k', 1)).rejects.toThrow();
		await expect(store.close()).resolves.toBeUndefined();
		// Closed at once, without a command: a QUIT would open the connection of a client that never counted.
		expect(client.disconnect).toHaveBeenCalledOnce();
		expect(client.eval).toHaveBeenCalledTimes(3);
	});

	it('connects lazily on the queues’ connection and fails fast when Redis is not there', async () => {
		const store = RedisCounterStore.connect({ host: '127.0.0.1', port: 1, db: 0 });
		await expect(store.hit('saha-textile:limit:k', 1_000)).rejects.toThrow();
		// The client's own error events are dropped: SharedLimit reports each failed count itself.
		(store as unknown as { client: { emit(event: string, error: Error): boolean } }).client.emit(
			'error',
			new Error('x'),
		);
		await store.close();
		// Disconnected while connecting: no reconnect follows, and the client ends.
		await vi.waitFor(() => expect((store as unknown as { client: { status: string } }).client.status).toBe('end'));
	});

	it('opens the connection once, only from a client that never connected', () => {
		const client = { status: 'wait', connect: vi.fn(async () => undefined), eval: vi.fn(), disconnect: vi.fn() };
		const store = new RedisCounterStore(client);
		store.open();
		client.status = 'connecting';
		store.open();
		expect(client.connect).toHaveBeenCalledOnce();
		const refused = {
			...client,
			status: 'wait',
			connect: vi.fn(async () => Promise.reject(new Error('ECONNREFUSED'))),
		};
		expect(() => new RedisCounterStore(refused).open()).not.toThrow();
	});

	it('closes a client that never counted without ever connecting it (one-shot scripts must exit)', async () => {
		const store = RedisCounterStore.connect({ host: '127.0.0.1', port: 1, db: 0 });
		const client = (store as unknown as { client: { status: string } }).client;
		expect(client.status).toBe('wait');
		await store.close();
		expect(client.status).toBe('end');
	});
});

describe('readiness while draining', () => {
	const hookOf = (draining: Pick<Draining, 'isDraining'>) => {
		let hook: (request: unknown, reply: unknown) => Promise<unknown> = async () => undefined;
		attachReadinessDrain({ addHook: (_name: string, added: typeof hook) => (hook = added) } as never, draining);
		return hook;
	};
	const reply = () => {
		const sent = { code: vi.fn(), send: vi.fn() };
		sent.code.mockReturnValue(sent);
		sent.send.mockReturnValue(sent);
		return sent;
	};

	it('answers 503 to the readiness probe once draining, and lets everything else through', async () => {
		let draining = false;
		const hook = hookOf({ isDraining: () => draining });
		const quiet = reply();
		await expect(hook({ method: 'GET', url: '/health/ready' }, quiet)).resolves.toBeUndefined();
		draining = true;
		const answered = reply();
		await expect(hook({ method: 'GET', url: '/health/ready?full=1' }, answered)).resolves.toBe(answered);
		expect(answered.code).toHaveBeenCalledWith(503);
		expect(answered.send).toHaveBeenCalledWith(
			expect.objectContaining({ status: 'draining', service: 'saha-textile-api' }),
		);
		await expect(hook({ method: 'GET', url: '/health/live' }, quiet)).resolves.toBeUndefined();
		await expect(hook({ method: 'HEAD', url: '/health/ready' }, quiet)).resolves.toBeUndefined();
		expect(quiet.code).not.toHaveBeenCalled();
	});
});

describe('pause', () => {
	it('ends early, and at once, when its signal aborts, and lets go of its timer', async () => {
		vi.useFakeTimers();
		const stop = new AbortController();
		const done = vi.fn();
		void pause(60_000, stop.signal).then(done);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(done).not.toHaveBeenCalled();
		stop.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(done).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
		await expect(pause(60_000, stop.signal)).resolves.toBeUndefined();
		const plain = vi.fn();
		void pause(10, new AbortController().signal).then(plain);
		await vi.advanceTimersByTimeAsync(10);
		expect(plain).toHaveBeenCalledOnce();
	});
});
