import { afterEach, describe, expect, it, vi } from 'vitest';

import { FOLLOW_MS, READ_TRIES, ServerRestartFlow, namedHost, restartHost } from './server-restart';

import type { ConsoleApi } from '../data/console-api';
import type { ServerRestartRun } from '@saha-textile/release-console-contracts';

const TARGET = { projectId: 'proj_1', repoId: 'shop', environment: 'production', server: 'app-1', part: 'worker-1' };
const REQUEST = '0123456789ab';
const run = (over: Partial<ServerRestartRun> = {}): ServerRestartRun => ({
	id: 9,
	url: 'https://github.com/o/r/actions/runs/9',
	status: 'in_progress',
	conclusion: null,
	createdAt: '2026-12-07T10:00:05Z',
	waiting: [],
	job: null,
	failure: null,
	...over,
});
const WAITING = run({ status: 'waiting', waiting: [41] });
const DONE = run({ status: 'completed', conclusion: 'success' });

/** A pending answer the test lets go of. */
function later<T>() {
	let give: (value: T) => void = () => undefined;
	let fail: (err: Error) => void = () => undefined;
	const promise = new Promise<T>((ok, no) => {
		give = ok;
		fail = no;
	});
	return { promise, give, fail };
}

function flow(views: (ServerRestartRun | null | Error)[], target = () => TARGET) {
	const api = {
		restartOnServer: vi.fn(async () => ({ request: REQUEST })),
		reviewServerRestart: vi.fn(async () => ({ ok: true })),
		serverRestart: vi.fn(async () => {
			const next = views.length > 1 ? views.shift() : views[0];
			if (next instanceof Error) throw next;
			return { run: next ?? null };
		}),
	};
	const done = vi.fn();
	const f = new ServerRestartFlow(api as unknown as ConsoleApi, target, done);
	return { f, api, done };
}
/** Lets the timed read run and answer. */
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

afterEach(() => vi.useRealTimers());

describe('a restart on a server, followed', () => {
	it('starts with the device check, follows its own run until it is done, and says so', async () => {
		vi.useFakeTimers();
		const { f, api, done } = flow([null, run(), DONE]);
		expect(f.state()).toBeNull();
		expect(await f.start('135790')).toBe(true);
		expect(api.restartOnServer).toHaveBeenCalledWith('proj_1', 'shop', 'production', {
			pin: '135790',
			server: 'app-1',
			part: 'worker-1',
		});
		expect(f.state()).toBe('starting');
		await tick();
		expect(api.serverRestart).toHaveBeenCalledWith('proj_1', 'shop', 'production', {
			server: 'app-1',
			part: 'worker-1',
			request: REQUEST,
		});
		expect(f.state()).toBe('starting');
		await tick(FOLLOW_MS);
		expect(f.state()).toBe('restarting');
		await tick(FOLLOW_MS);
		expect(f.state()).toBe('done');
		expect(done).toHaveBeenCalledTimes(1);
		await tick(FOLLOW_MS * 3);
		expect(api.serverRestart).toHaveBeenCalledTimes(3);
	});

	it('waits for the owner’s approval, approves the restart it started, then follows on', async () => {
		vi.useFakeTimers();
		const { f, api, done } = flow([WAITING, DONE]);
		await f.start('135790');
		await tick();
		expect(f.waiting()).toBe(true);
		expect(await f.approve('482913')).toBe(true);
		expect(api.reviewServerRestart).toHaveBeenCalledWith('proj_1', 'shop', 'production', {
			pin: '482913',
			runId: 9,
			approve: true,
			server: 'app-1',
			part: 'worker-1',
			request: REQUEST,
		});
		expect(f.state()).toBe('restarting');
		await tick();
		expect(f.state()).toBe('done');
		expect(done).toHaveBeenCalled();
	});

	it('says why it failed: the server’s own words, else where to look, with its run', async () => {
		vi.useFakeTimers();
		const failed = flow([
			run({ status: 'completed', conclusion: 'failure', failure: 'worker-1 did not restart.' }),
		]);
		await failed.f.start('135790');
		await tick();
		expect(failed.f.state()).toBe('failed');
		expect(failed.f.message()).toBe('worker-1 did not restart.');
		expect(failed.f.runUrl()).toBe('https://github.com/o/r/actions/runs/9');
		const quiet = flow([run({ status: 'completed', conclusion: 'cancelled' })]);
		await quiet.f.start('135790');
		await tick();
		expect(quiet.f.message()).toBe('The restart did not finish on GitHub. Its run says why.');
		expect(flow([null]).f.runUrl()).toBeNull();
	});

	it('says why the check was refused, and sends nothing more while one is on its way', async () => {
		vi.useFakeTimers();
		const refused = flow([null]);
		refused.api.restartOnServer.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
		expect(await refused.f.start('000000')).toBe(false);
		expect(refused.f.message()).toBe('Wrong PIN or password.');
		expect(refused.f.state()).toBeNull();
		const pending = later<{ request: string }>();
		refused.api.restartOnServer.mockReturnValueOnce(pending.promise);
		const first = refused.f.start('135790');
		expect(await refused.f.start('135790')).toBe(false);
		pending.give({ request: REQUEST });
		expect(await first).toBe(true);
	});

	it('R3 #1: closed while “Restarting…” (the start still on its way), it never reads', async () => {
		vi.useFakeTimers();
		const { f, api, done } = flow([null]);
		const pending = later<{ request: string }>();
		api.restartOnServer.mockReturnValueOnce(pending.promise);
		const started = f.start('135790');
		f.stop();
		pending.give({ request: REQUEST });
		await started;
		await tick(FOLLOW_MS * 10);
		expect(api.serverRestart).not.toHaveBeenCalled();
		expect(f.state()).toBeNull();
		expect(done).not.toHaveBeenCalled();
		// Closed while the approval is on its way: nothing follows either.
		const waiting = flow([WAITING]);
		await waiting.f.start('135790');
		await tick();
		const review = later<{ ok: true }>();
		waiting.api.reviewServerRestart.mockReturnValueOnce(review.promise);
		const approved = waiting.f.approve('482913');
		waiting.f.stop();
		review.give({ ok: true });
		await approved;
		await tick(FOLLOW_MS * 10);
		expect(waiting.api.serverRestart).toHaveBeenCalledTimes(1);
	});

	it('R3 #1: closed while a read is on its way, its answer is dropped and no read follows', async () => {
		vi.useFakeTimers();
		const { f, api, done } = flow([null]);
		const pending = later<{ run: ServerRestartRun | null }>();
		api.serverRestart.mockReturnValueOnce(pending.promise);
		await f.start('135790');
		await tick();
		expect(api.serverRestart).toHaveBeenCalledTimes(1);
		f.stop();
		pending.give({ run: DONE });
		await tick(FOLLOW_MS * 10);
		expect(api.serverRestart).toHaveBeenCalledTimes(1);
		expect(f.state()).toBe('starting');
		expect(done).not.toHaveBeenCalled();
		// A read that fails after the close says nothing either.
		const lost = flow([null]);
		const failing = later<{ run: ServerRestartRun | null }>();
		lost.api.serverRestart.mockReturnValueOnce(failing.promise);
		await lost.f.start('135790');
		await tick();
		lost.f.stop();
		failing.fail(new Error('The console API is not answering.'));
		await tick(FOLLOW_MS * 10);
		expect(lost.f.message()).toBe('');
		expect(lost.api.serverRestart).toHaveBeenCalledTimes(1);
	});

	it('R3 #1: one read at a time, and an older answer never undoes a newer state', async () => {
		vi.useFakeTimers();
		const { f, api } = flow([WAITING, run()]);
		await f.start('135790');
		await tick();
		expect(f.waiting()).toBe(true);
		// A timed read leaves with GitHub's earlier state while the owner approves.
		const old = later<{ run: ServerRestartRun | null }>();
		api.serverRestart.mockReturnValueOnce(old.promise);
		await tick(FOLLOW_MS);
		expect(api.serverRestart).toHaveBeenCalledTimes(2);
		await f.approve('482913');
		await tick();
		// The approval's read waits for the one in flight: still two asked.
		expect(api.serverRestart).toHaveBeenCalledTimes(2);
		old.give({ run: WAITING });
		await tick();
		// The old answer is dropped; the approval's own read asked next, and its answer counts.
		expect(api.serverRestart).toHaveBeenCalledTimes(3);
		expect(f.state()).toBe('restarting');
		// Closed with a read queued behind the one in flight: the queued one never asks.
		const queued = flow([WAITING]);
		await queued.f.start('135790');
		await tick();
		const slow = later<{ run: ServerRestartRun | null }>();
		queued.api.serverRestart.mockReturnValueOnce(slow.promise);
		await tick(FOLLOW_MS);
		await queued.f.approve('482913');
		await tick();
		queued.f.stop();
		slow.give({ run: WAITING });
		await tick(FOLLOW_MS * 5);
		expect(queued.api.serverRestart).toHaveBeenCalledTimes(2);
	});

	it('R3 #4: a read that fails is tried again, waiting longer each time; after five it says so', async () => {
		vi.useFakeTimers();
		const down = new Error('GitHub answered 502.');
		const { f, api } = flow([down, down, WAITING]);
		await f.start('135790');
		await tick();
		expect(api.serverRestart).toHaveBeenCalledTimes(1);
		await tick(FOLLOW_MS * 2 - 1);
		expect(api.serverRestart).toHaveBeenCalledTimes(1);
		await tick(1);
		expect(api.serverRestart).toHaveBeenCalledTimes(2);
		await tick(FOLLOW_MS * 4);
		expect(api.serverRestart).toHaveBeenCalledTimes(3);
		expect(f.waiting()).toBe(true);
		expect(f.message()).toBe('');
		// Failing every time: after READ_TRIES reads, the words and the run's link; nothing more is read.
		const gone = flow([run(), ...Array.from({ length: READ_TRIES }, () => down)]);
		await gone.f.start('135790');
		await tick();
		await tick(60_000 * READ_TRIES);
		expect(gone.api.serverRestart).toHaveBeenCalledTimes(1 + READ_TRIES);
		expect(gone.f.state()).toBe('failed');
		expect(gone.f.message()).toBe(
			'The console could not read this restart on GitHub (GitHub answered 502.). It may still run there: its run says how it went.',
		);
		expect(gone.f.runUrl()).toBe('https://github.com/o/r/actions/runs/9');
		await tick(60_000);
		expect(gone.api.serverRestart).toHaveBeenCalledTimes(1 + READ_TRIES);
	});

	it('R3 #3: keeps the target it started with, whatever the page names later', async () => {
		vi.useFakeTimers();
		let server = 'app-1';
		const { f, api } = flow([WAITING, DONE], () => ({ ...TARGET, server }));
		await f.start('135790');
		server = 'app-2';
		await tick();
		await f.approve('482913');
		await tick();
		for (const call of api.serverRestart.mock.calls) expect(call[3]).toMatchObject({ server: 'app-1' });
		expect(api.reviewServerRestart.mock.calls[0]?.[3]).toMatchObject({ server: 'app-1' });
	});
});

describe('where a restart goes', () => {
	it('is a server named and known, never a guessed name; none on this Mac', () => {
		expect(restartHost(null, 'app-1')).toBeNull();
		expect(restartHost('production', null)).toBeNull();
		expect(restartHost('production', 'app-1')).toEqual({ environment: 'production', server: 'app-1' });
	});

	it('R3 #3: on a Fleet page, the server the address names, once its own reading is there', () => {
		expect(namedHost('production', 'app-2', 'app-2')).toEqual({ environment: 'production', server: 'app-2' });
		// The page fell back to another server's reading: no restart.
		expect(namedHost('production', 'app-2', 'app-1')).toBeNull();
		// No reading yet: no restart, and no guessed name.
		expect(namedHost('production', 'app-2', null)).toBeNull();
		expect(namedHost('production', 'mac', null)).toBeNull();
		// The address names none: the environment's first server, as the page shows it.
		expect(namedHost('production', 'mac', 'app-1')).toEqual({ environment: 'production', server: 'app-1' });
		expect(namedHost(null, 'mac', null)).toBeNull();
	});
});
