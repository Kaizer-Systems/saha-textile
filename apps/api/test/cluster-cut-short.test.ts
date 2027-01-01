import type { MediaJobHandlers } from '@saha-textile/adapters-queue-bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { COPY_NAME_WAIT_MS, clusterHolder, copyOf, defineJob, ownCopyName, recordCutShort } from '../src/infra/cluster';
import { leaseScheduledHandlers, recordsEveryRun } from '../src/worker/leased-schedules';
import { SAFETY_NET, WORKER_TIMED_JOBS } from '../src/worker/timed-jobs';
import { clusterHarness } from './cluster-harness';
import { MemoryLeases, MemoryRuns } from './cluster-memory-ports';

afterEach(() => vi.useRealTimers());

describe('a copy’s name', () => {
	const named = (names: Record<string, string[]>) => ({
		inContainer: () => true,
		addresses: () => Object.keys(names),
		// Docker's name server knows an address only by its record, `7.0.30.172.in-addr.arpa`.
		ask: async (record: string) => {
			const address = /^(\d+)\.(\d+)\.(\d+)\.(\d+)\.in-addr\.arpa$/.exec(record)?.slice(1).reverse().join('.');
			const found = names[address ?? ''];
			if (!found?.length) throw new Error('ENOTFOUND');
			return found;
		},
	});

	it('is its container’s name as Docker’s name server gives it', async () => {
		expect(await ownCopyName(named({ '172.30.0.7': ['saha-textile-api-2.saha-textile_private'] }))).toBe('api-2');
		expect(
			await ownCopyName(named({ '172.30.0.8': [], '172.31.0.8': ['saha-textile-worker-1.saha-textile_link'] })),
		).toBe('worker-1');
		expect(await ownCopyName(named({ '172.30.0.9': ['saha-textile-api-run-1a2b3c.saha-textile_private'] }))).toBe(
			null,
		);
	});

	it('is none outside a container, and none when no name comes in time', async () => {
		expect(await ownCopyName({ inContainer: () => false })).toBeNull();
		expect(await ownCopyName()).toBeNull();
		// This computer's own addresses, asked of a name server that knows none of them.
		expect(await ownCopyName({ inContainer: () => true, ask: async () => [] })).toBeNull();
		vi.useFakeTimers();
		const asked = ownCopyName({
			inContainer: () => true,
			addresses: () => ['172.30.0.7'],
			ask: () => new Promise(() => undefined),
		});
		await vi.advanceTimersByTimeAsync(COPY_NAME_WAIT_MS);
		expect(await asked).toBeNull();
	});

	it('is the holder’s part before the process id, or the host name when it had none', () => {
		expect(copyOf(clusterHolder(undefined, 'api-2'))).toBe('api-2');
		expect(copyOf(`${clusterHolder('worker', 'worker-1')}:9f8e7d6c`)).toBe('worker-1');
		expect(copyOf('3f2a9c1b2d4e:1:0a1b2c3d')).toBe('3f2a9c1b2d4e');
		// A host name that is all digits (a container's id can be) is never taken for the process id, nor is a random
		// part that happens to be all digits.
		expect(copyOf('worker:123456789012:1:0a1b2c3d')).toBe('123456789012');
		expect(copyOf('worker:123456789012:1:0a1b2c3d:9f8e7d6c')).toBe('123456789012');
		expect(copyOf('123456789012:7:12345678')).toBe('123456789012');
		expect(copyOf('worker:worker-1:1:12345678:9f8e7d6c')).toBe('worker-1');
		expect(copyOf('copy-a')).toBe('copy-a');
		expect(copyOf(clusterHolder(undefined, null))).not.toBe('');
	});
});

describe('a run whose copy was killed', () => {
	const START = Date.parse('2026-12-18T21:11:00.000Z');

	it('gets one lost row from the copy that runs the job next, and its times from the lease', async () => {
		let now = START;
		const clock = () => now;
		const killed = clusterHarness('api-2:1:aaaaaaaa', clock);
		// The copy takes the lease and is killed: nothing is recorded and nothing is given back.
		await killed.leases.acquire('paypal-disputes', killed.holder, 60_000, { dueOnly: true });
		now += 61_000;
		const next = clusterHarness('api-1:1:bbbbbbbb', clock, killed.shared);
		next.jobs.register(
			defineJob({
				name: 'paypal-disputes',
				every: 3_600_000,
				leaseMs: 60_000,
				run: async () => 'PayPal listed 1',
			}),
		);
		expect(next.jobs.definitions().map(({ name }) => name)).toEqual(['paypal-disputes']);
		expect(await next.jobs.poll('paypal-disputes')).toBe('ran');
		expect(next.runs.rows).toMatchObject([
			{
				holder: 'api-2:1:aaaaaaaa',
				outcome: 'lost',
				ms: null,
				startedAt: new Date(START),
				finishedAt: new Date(START + 60_000),
				detail: 'api-2 stopped part-way; api-1 ran it again at 02:42',
			},
			{ holder: 'api-1:1:bbbbbbbb', outcome: 'done' },
		]);
		// The next run took a lease that was given back: nothing more is written about the killed one.
		next.due('paypal-disputes');
		await next.jobs.poll('paypal-disputes');
		expect(next.runs.rows.filter((row) => row.outcome === 'lost')).toHaveLength(1);
	});

	it('a round a stopping copy ended early is cut short, not done, and stays due: another copy runs it at once', async () => {
		let now = START;
		const clock = () => now;
		const stopping = clusterHarness('api-2:1:aaaaaaaa', clock);
		let started: () => void = () => {};
		const begun = new Promise<void>((done) => (started = done));
		// An hourly job that honours the stop signal: it returns what it did so far.
		const job = (run: Parameters<typeof defineJob>[0]['run']) =>
			defineJob({ name: 'recurring-entries', every: 3_600_000, leaseMs: 60_000, run });
		stopping.jobs.register(
			job(async ({ signal }) => {
				started();
				await new Promise<void>((stopped) => signal.addEventListener('abort', () => stopped(), { once: true }));
				return '2 of 5 drafts made';
			}),
		);
		const round = stopping.jobs.poll('recurring-entries');
		await begun;
		now += 4_000;
		// The deploy's drain: the round is asked to stop, and is waited for.
		await stopping.jobs.stop();
		expect(await round).toBe('ran');
		expect(stopping.runs.rows).toMatchObject([
			{
				holder: 'api-2:1:aaaaaaaa',
				outcome: 'lost',
				ms: 4_000,
				detail: 'api-2 was stopping and ended the round early; it stays due for another copy (it had said: 2 of 5 drafts made)',
			},
		]);
		// The other copy's next poll, seconds later and not an hour: the job is due and its lease was given back.
		const next = clusterHarness('api-1:1:bbbbbbbb', clock, stopping.shared);
		const whole = vi.fn(async () => '3 drafts made');
		next.jobs.register(job(whole));
		now += 3_000;
		expect(await next.jobs.poll('recurring-entries')).toBe('ran');
		expect(whole).toHaveBeenCalledTimes(1);
		// One row each, and no second cut-short row: the lease was given back, not left to lapse.
		expect(next.runs.rows.map((row) => [copyOf(row.holder), row.outcome])).toEqual([
			['api-2', 'lost'],
			['api-1', 'done'],
		]);
		// A round that ran to its end on a copy that is not stopping moves the job on by its interval, as before.
		expect(await next.jobs.poll('recurring-entries')).toBe('not-taken');
	});

	it('never stops the job when its row cannot be written', async () => {
		let now = START;
		const { jobs, leases, runs } = clusterHarness('api-1:1:bbbbbbbb', () => now);
		await leases.acquire('cash-suspense', 'api-2:1:aaaaaaaa', 60_000, { dueOnly: true });
		now += 61_000;
		vi.spyOn(runs, 'cutShort').mockRejectedValue(new Error('no database'));
		jobs.register(defineJob({ name: 'cash-suspense', every: 60_000, leaseMs: 60_000, run: async () => 'ran' }));
		expect(await jobs.poll('cash-suspense')).toBe('ran');
		expect(runs.rows.map((row) => row.outcome)).toEqual(['done']);
	});

	it('is recorded for the worker’s jobs too', async () => {
		let now = START;
		const leases = new MemoryLeases(() => now);
		const runs = new MemoryRuns(() => now);
		await leases.acquire('worker-media-gc', 'worker:worker-1:1:aaaaaaaa:11111111', 120_000);
		now += 121_000;
		const handlers = leaseScheduledHandlers({ gc: async () => ({ deleted: 3 }) } as unknown as MediaJobHandlers, {
			leases,
			runs,
			holder: 'worker:worker-2:1:bbbbbbbb',
			warn: vi.fn(),
		});
		await handlers.gc({ type: 'gc' });
		expect(runs.rows.map((row) => [row.outcome, row.detail])).toEqual([
			['lost', 'worker-1 stopped part-way; worker-2 ran it again at 02:43'],
			['done', '{"deleted":3}'],
		]);
	});

	it('is not one this same process started, and a failed write is only warned about', async () => {
		const cutShort = vi.fn().mockRejectedValue(new Error('no database'));
		const warn = vi.fn();
		const lease = (holder: string) =>
			({ interrupted: { holder, token: 't', startedAt: new Date(START), until: new Date(START) } }) as never;
		const mine = 'worker:worker-1:1:aaaaaaaa';
		await recordCutShort({ cutShort }, 'job', { interrupted: null } as never, mine, warn);
		await recordCutShort({ cutShort }, 'job', lease(mine), mine, warn);
		await recordCutShort({ cutShort }, 'job', lease(`${mine}:11111111`), mine, warn);
		expect(cutShort).not.toHaveBeenCalled();
		await recordCutShort(
			{ cutShort },
			'job',
			{ ...(lease('api-2:1:cccccccc') as object), acquiredAt: new Date(START) } as never,
			mine,
			warn,
		);
		expect(warn).toHaveBeenCalledWith('job: a run that was cut short was not recorded (no database).');
	});
});

describe('the worker’s timed jobs', () => {
	it('are its queue’s schedules and the safety net, each said to be quiet or not', () => {
		expect(WORKER_TIMED_JOBS).toHaveLength(22);
		expect(WORKER_TIMED_JOBS.filter((job) => job.quiet).map((job) => job.job)).toEqual([
			'worker-search-outbox',
			'worker-attribute-changes',
			'worker-page-go-live-waiting',
			'worker-insights-refresh',
			SAFETY_NET,
			'worker-file-imports',
		]);
		expect(recordsEveryRun({ when: { pattern: '30 3 * * *' } })).toBe(true);
	});
});
