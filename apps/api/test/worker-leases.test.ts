import { MEDIA_SCHEDULES, type MediaJobHandlers } from '@saha-textile/adapters-queue-bullmq';
import type { JobLease, JobLeasePort, JobRunRecord, JobRunRepository } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runUnderLease } from '../src/worker/lease-run';

import { MemoryLeases } from './cluster-memory-ports';
import {
	SCHEDULED_RUN_LEASE_MS,
	leaseScheduledHandlers,
	scheduleLeaseName,
	waitsForItsLease,
} from '../src/worker/leased-schedules';

const lease = (name: string, token = 't1'): JobLease => ({
	name,
	holder: 'worker-a',
	token,
	acquiredAt: new Date('2026-12-16T10:00:00.000Z'),
	until: new Date('2026-12-16T10:02:00.000Z'),
	nextRunAt: null,
	mark: null,
});

/** Leases in memory: one holder per name, as the database decides it. */
function memoryLeases() {
	const held = new Map<string, JobLease>();
	const port = {
		acquire: vi.fn(async (name: string, holder: string) => {
			if (held.has(name)) return null;
			const taken = { ...lease(name, `${name}-${held.size}`), holder };
			held.set(name, taken);
			return taken;
		}),
		renew: vi.fn(async (current: JobLease): Promise<JobLease | null> => current),
		release: vi.fn(async (current: JobLease) => {
			held.delete(current.name);
		}),
		read: vi.fn(async (name: string) => held.get(name) ?? null),
	} satisfies JobLeasePort;
	return { port, held };
}

afterEach(() => vi.useRealTimers());

describe('runUnderLease', () => {
	it('runs the work holding the lease and gives it back', async () => {
		const { port, held } = memoryLeases();
		const settled = await runUnderLease(port, 'job', 'worker-a', 60_000, async (taken) => {
			expect(held.get('job')).toBe(taken);
			return 'done';
		});
		expect(settled).toMatchObject({ lost: false, ok: true, value: 'done' });
		expect(held.size).toBe(0);
		expect(port.acquire).toHaveBeenCalledWith('job', expect.stringMatching(/^worker-a:[0-9a-f]{8}$/), 60_000);
	});

	it('holds the lease per run, so two runs in one process never both get it (a lease is re-entrant for its holder)', async () => {
		const port = new MemoryLeases();
		expect(await port.acquire('same', 'worker-a', 60_000)).not.toBeNull();
		expect(await port.acquire('same', 'worker-a', 60_000)).not.toBeNull();
		let finish: () => void = () => {};
		let started: () => void = () => {};
		const begun = new Promise<void>((done) => (started = done));
		const first = runUnderLease(port, 'job', 'worker-a', 60_000, () => {
			started();
			return new Promise<void>((done) => (finish = done));
		});
		await begun;
		expect(await runUnderLease(port, 'job', 'worker-a', 60_000, async () => 'second')).toBeNull();
		finish();
		expect(await first).toMatchObject({ ok: true });
	});

	it('does nothing when another holder has the lease', async () => {
		const { port } = memoryLeases();
		await port.acquire('job', 'worker-b');
		const work = vi.fn();
		expect(await runUnderLease(port, 'job', 'worker-a', 60_000, work)).toBeNull();
		expect(work).not.toHaveBeenCalled();
	});

	it('gives the lease back after a failure and answers the error', async () => {
		const { port, held } = memoryLeases();
		const boom = new Error('boom');
		expect(
			await runUnderLease(port, 'job', 'worker-a', 60_000, async () => {
				throw boom;
			}),
		).toMatchObject({ ok: false, error: boom, lost: false });
		expect(held.size).toBe(0);
	});

	it('keeps the lease renewed while the work lasts, hands the work its signal, and releases the newest', async () => {
		vi.useFakeTimers();
		const { port } = memoryLeases();
		const renewed = lease('job', 't2');
		port.renew.mockResolvedValueOnce(renewed);
		let finish: () => void = () => {};
		let seen: AbortSignal | undefined;
		const running = runUnderLease(port, 'job', 'worker-a', 30_000, (_taken, signal) => {
			seen = signal;
			return new Promise<void>((done) => (finish = done));
		});
		await vi.advanceTimersByTimeAsync(10_000);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(port.renew).toHaveBeenCalledTimes(2);
		expect(port.renew).toHaveBeenLastCalledWith(renewed, 30_000);
		expect(seen?.aborted).toBe(false);
		finish();
		expect(await running).toMatchObject({ lost: false, ok: true });
		expect(port.release).toHaveBeenCalledWith(renewed);
	});

	it('marks the run lost when the lease was taken over, says why, and leaves the lease to its new holder', async () => {
		vi.useFakeTimers();
		const { port } = memoryLeases();
		port.renew.mockResolvedValueOnce(null);
		const onTrouble = vi.fn();
		let finish: () => void = () => {};
		let seen: AbortSignal | undefined;
		const running = runUnderLease(
			port,
			'job',
			'worker-a',
			3,
			(_taken, signal) => {
				seen = signal;
				return new Promise<void>((done) => (finish = done));
			},
			{ onTrouble },
		);
		await vi.advanceTimersByTimeAsync(1);
		expect(seen?.aborted).toBe(true);
		finish();
		expect(await running).toMatchObject({ lost: true, ok: true });
		expect(onTrouble).toHaveBeenCalledWith('lease job lost: taken over by another holder');
		expect(port.release).not.toHaveBeenCalled();
	});

	it('marks a failed run lost too when its lease went meanwhile', async () => {
		vi.useFakeTimers();
		const { port } = memoryLeases();
		port.renew.mockResolvedValueOnce(null);
		let fail: (error: Error) => void = () => {};
		const running = runUnderLease(port, 'job', 'worker-a', 3, () => new Promise<void>((_done, no) => (fail = no)));
		await vi.advanceTimersByTimeAsync(1);
		fail(new Error('boom'));
		expect(await running).toMatchObject({ lost: true, ok: false });
	});

	it('says when the lease could not be given back, and still answers the work’s outcome', async () => {
		const { port } = memoryLeases();
		port.release.mockRejectedValueOnce(new Error('no primary')).mockRejectedValueOnce('down');
		const onTrouble = vi.fn();
		expect(await runUnderLease(port, 'job', 'worker-a', 60_000, async () => 1, { onTrouble })).toMatchObject({
			ok: true,
			value: 1,
		});
		expect(await runUnderLease(port, 'other', 'worker-a', 60_000, async () => 2, { onTrouble })).toMatchObject({
			ok: true,
		});
		expect(onTrouble.mock.calls).toEqual([
			['lease job not given back: no primary'],
			['lease other not given back: down'],
		]);
	});

	it('works without anyone to tell', async () => {
		vi.useFakeTimers();
		const { port } = memoryLeases();
		port.renew.mockResolvedValueOnce(null);
		port.release.mockRejectedValueOnce(new Error('no primary'));
		let finish: () => void = () => {};
		const lost = runUnderLease(port, 'job', 'worker-a', 3, () => new Promise<void>((done) => (finish = done)));
		await vi.advanceTimersByTimeAsync(1);
		finish();
		expect(await lost).toMatchObject({ lost: true });
		vi.useRealTimers();
		expect(await runUnderLease(port, 'next', 'worker-a', 60_000, async () => 'ok')).toMatchObject({ ok: true });
	});
});

describe('leaseScheduledHandlers', () => {
	const records = () => {
		const rows: JobRunRecord[] = [];
		const runs = {
			record: vi.fn(async (row: JobRunRecord) => {
				rows.push(row);
			}),
			cutShort: vi.fn(async () => undefined),
			recent: vi.fn(async () => []),
		} satisfies JobRunRepository;
		return { rows, runs };
	};
	const handlersWith = (over: Partial<Record<string, (job: never) => Promise<unknown>>>) =>
		new Proxy({} as MediaJobHandlers, {
			get: (_target, type: string) => over[type] ?? (async () => `${type} ran`),
			ownKeys: () => [...new Set([...MEDIA_SCHEDULES.map((schedule) => schedule.type), 'process'])],
			getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
		});

	it('names each lease after its BullMQ scheduler', () => {
		expect(scheduleLeaseName({ scheduler: 'media-gc' })).toBe('worker-media-gc');
		expect(SCHEDULED_RUN_LEASE_MS).toBe(120_000);
	});

	it('runs each recurring job under its own lease and records the run', async () => {
		const { port, held } = memoryLeases();
		const { rows, runs } = records();
		const gc = vi.fn(async () => {
			expect([...held.keys()]).toEqual(['worker-media-gc']);
			return { softDeleted: 2 };
		});
		const handlers = leaseScheduledHandlers(handlersWith({ gc }), {
			leases: port,
			runs,
			holder: 'worker-a',
			warn: vi.fn(),
		});
		expect(await handlers.gc({ type: 'gc' })).toEqual({ softDeleted: 2 });
		expect(port.acquire).toHaveBeenCalledWith(
			'worker-media-gc',
			expect.stringMatching(/^worker-a:/),
			SCHEDULED_RUN_LEASE_MS,
		);
		expect(rows).toEqual([
			{
				job: 'worker-media-gc',
				holder: expect.stringMatching(/^worker-a:[0-9a-f]{8}$/),
				token: 'worker-media-gc-0',
				startedAt: new Date('2026-12-16T10:00:00.000Z'),
				outcome: 'done',
				detail: '{"softDeleted":2}',
			},
		]);
	});

	it('skips a run while another run of the same job holds its lease (N-15)', async () => {
		const { port } = memoryLeases();
		const { rows, runs } = records();
		let finish: () => void = () => {};
		const insights = vi.fn(() => new Promise<string>((done) => (finish = () => done('rows written'))));
		const handlers = leaseScheduledHandlers(handlersWith({ 'insights-refresh': insights }), {
			leases: port,
			runs,
			holder: 'worker-a',
			warn: vi.fn(),
		});
		const first = handlers['insights-refresh']({ type: 'insights-refresh' });
		await vi.waitFor(() => expect(insights).toHaveBeenCalledTimes(1));
		expect(await handlers['insights-refresh']({ type: 'insights-refresh' })).toEqual({
			skipped: 'running-elsewhere',
		});
		finish();
		expect(await first).toBe('rows written');
		expect(insights).toHaveBeenCalledTimes(1);
		// Every two minutes: a run that did its work leaves no record.
		expect(rows).toEqual([]);
	});

	it('a nightly job handed out again after its worker was killed waits for the dead run’s lease, then runs once', async () => {
		const { port, held } = memoryLeases();
		const { rows, runs } = records();
		// The killed run's lease: still held, and it lapses by itself a little later.
		await port.acquire('worker-media-gc', 'worker-b:dead');
		const gc = vi.fn(async () => ({ softDeleted: 4 }));
		let asks = 0;
		const pause = vi.fn(async () => {
			asks += 1;
			if (asks === 3) held.delete('worker-media-gc');
		});
		const handlers = leaseScheduledHandlers(handlersWith({ gc }), {
			leases: port,
			runs,
			holder: 'worker-a',
			warn: vi.fn(),
			pause,
		});
		// Not counted as done while the lease is held: the queue's job ends only when the night's work has run.
		expect(await handlers.gc({ type: 'gc' })).toEqual({ softDeleted: 4 });
		expect(gc).toHaveBeenCalledTimes(1);
		expect(pause).toHaveBeenCalledTimes(3);
		expect(rows).toEqual([expect.objectContaining({ job: 'worker-media-gc', outcome: 'done' })]);
	});

	it('asks again two seconds later when no other pause is given', async () => {
		vi.useFakeTimers();
		try {
			const { port, held } = memoryLeases();
			const { runs } = records();
			await port.acquire('worker-media-gc', 'worker-b:dead');
			const gc = vi.fn(async () => 'done');
			const handlers = leaseScheduledHandlers(handlersWith({ gc }), {
				leases: port,
				runs,
				holder: 'worker-a',
				warn: vi.fn(),
			});
			const run = handlers.gc({ type: 'gc' });
			await vi.advanceTimersByTimeAsync(1_999);
			held.delete('worker-media-gc');
			expect(gc).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(await run).toBe('done');
		} finally {
			vi.useRealTimers();
		}
	});

	it('a waiting job whose lease is still held after the lease’s own time is running elsewhere: skipped, never run twice', async () => {
		const { port } = memoryLeases();
		const { rows, runs } = records();
		await port.acquire('worker-media-gc', 'worker-b:alive');
		const gc = vi.fn(async () => ({ softDeleted: 0 }));
		const pause = vi.fn(async () => undefined);
		const handlers = leaseScheduledHandlers(handlersWith({ gc }), {
			leases: port,
			runs,
			holder: 'worker-a',
			warn: vi.fn(),
			pause,
		});
		expect(await handlers.gc({ type: 'gc' })).toEqual({ skipped: 'running-elsewhere' });
		expect(gc).not.toHaveBeenCalled();
		// The lease's 120 s and one more ask, 2 s apart: a killed run's lease would have lapsed by then.
		expect(pause).toHaveBeenCalledTimes(61);
		expect(rows).toEqual([]);
	});

	it('waits only where the next run is far: a set time or 15 minutes and more, never the jobs every 2 minutes or less', async () => {
		const waiting = MEDIA_SCHEDULES.filter(waitsForItsLease).map((schedule) => schedule.scheduler);
		const frequent = MEDIA_SCHEDULES.filter((schedule) => !waitsForItsLease(schedule)).map(
			(schedule) => schedule.scheduler,
		);
		expect(frequent.sort()).toEqual([
			'attribute-changes',
			'insights-refresh',
			'page-go-live-waiting',
			'search-outbox',
		]);
		expect(waiting).toEqual(
			expect.arrayContaining([
				'media-gc',
				'search-check',
				'insights-nightly',
				'spaces-check',
				'balance-check',
				'weekly-insight',
			]),
		);
		// A frequent one ends at once, with no pause.
		const { port } = memoryLeases();
		const { runs } = records();
		await port.acquire('worker-search-outbox', 'worker-b:run');
		const pause = vi.fn(async () => undefined);
		const handlers = leaseScheduledHandlers(handlersWith({}), {
			leases: port,
			runs,
			holder: 'worker-a',
			warn: vi.fn(),
			pause,
		});
		expect(await handlers['search-outbox']({ type: 'search-outbox' })).toEqual({ skipped: 'running-elsewhere' });
		expect(pause).not.toHaveBeenCalled();
	});

	it('records a frequent job only when it fails, keeps the error for BullMQ, and keeps long details short', async () => {
		const { port } = memoryLeases();
		const { rows, runs } = records();
		const handlers = leaseScheduledHandlers(
			handlersWith({
				'search-outbox': async () => {
					throw new Error('search down');
				},
				'search-check': async () => 'x'.repeat(600),
				'zip-sweep': async () => undefined,
				'cut-sweep': async () => {
					throw 'not an error';
				},
			}),
			{ leases: port, runs, holder: 'worker-a', warn: vi.fn() },
		);
		await expect(handlers['search-outbox']({ type: 'search-outbox' })).rejects.toThrow('search down');
		await handlers['search-check']({ type: 'search-check' });
		await handlers['zip-sweep']({ type: 'zip-sweep' });
		await expect(handlers['cut-sweep']({ type: 'cut-sweep' })).rejects.toBe('not an error');
		expect(rows.map((row) => [row.job, row.outcome, row.detail.length])).toEqual([
			['worker-search-outbox', 'failed', 'search down'.length],
			['worker-search-check', 'done', 500],
			['worker-zip-sweep', 'done', 0],
			['worker-cut-sweep', 'failed', 'not an error'.length],
		]);
		expect(rows[1]?.detail.endsWith('…')).toBe(true);
	});

	it('records a run that lost its lease, and warns about it and about a record that failed', async () => {
		vi.useFakeTimers();
		const { port } = memoryLeases();
		const { runs } = records();
		const warn = vi.fn();
		port.renew.mockResolvedValueOnce(null);
		runs.record.mockRejectedValueOnce(new Error('not written'));
		let finish: () => void = () => {};
		const handlers = leaseScheduledHandlers(
			handlersWith({ 'search-outbox': () => new Promise<string>((done) => (finish = () => done('sent'))) }),
			{ leases: port, runs, holder: 'worker-a', warn },
		);
		const running = handlers['search-outbox']({ type: 'search-outbox' });
		await vi.advanceTimersByTimeAsync(SCHEDULED_RUN_LEASE_MS / 3);
		finish();
		expect(await running).toBe('sent');
		expect(runs.record).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'lost' }));
		expect(warn.mock.calls).toEqual([
			['lease worker-search-outbox lost: taken over by another holder'],
			['Run of worker-search-outbox not recorded: not written'],
		]);
	});

	it('passes on-demand jobs through unchanged', () => {
		const process = vi.fn(async () => 'processed');
		const plain = handlersWith({ process });
		const handlers = leaseScheduledHandlers(plain, {
			leases: memoryLeases().port,
			runs: records().runs,
			holder: 'worker-a',
			warn: vi.fn(),
		});
		expect(handlers.process).toBe(process);
	});
});
