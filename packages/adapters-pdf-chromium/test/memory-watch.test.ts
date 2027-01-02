import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ContainerMemory, containerMemory } from '../src/container-memory';
import { MemoryWatch } from '../src/memory-watch';
import { DRAWN, HELD, OVER, UNREAD, watchMemory } from '../src/memory-watch-thread';

const MB = 1024 * 1024;
let folder: string;
/** Stands in for the browser: the head of a process group of its own, as Playwright starts it. */
let program: ChildProcess;
let group: number;

/** What the container holds from now on; the file changes at once, as the kernel's does. */
const holds = (megabytes: number) => {
	writeFileSync(join(folder, 'next'), `anon ${megabytes * MB}\n`);
	renameSync(join(folder, 'next'), join(folder, 'memory.stat'));
};
const sleep = async (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** This thread does nothing at all meanwhile, not even its timers. */
const heldUp = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = () => program.exitCode === null && program.signalCode === null;

beforeEach(async () => {
	folder = mkdtempSync(join(tmpdir(), 'saha-textile-memory-'));
	writeFileSync(join(folder, 'memory.max'), `${1024 * MB}\n`);
	holds(400);
	program = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], {
		detached: true,
		stdio: 'ignore',
	});
	await once(program, 'spawn');
	group = program.pid as number;
});
afterEach(() => {
	program.kill('SIGKILL');
	rmSync(folder, { recursive: true });
});

describe('the thread that watches the memory for one browser', () => {
	const memory = () => containerMemory(folder) as ContainerMemory;

	it('ends the browser once the mark is passed, while a document is drawn, and never before', async () => {
		const watch = new MemoryWatch(memory(), [group]);
		// Nothing is drawn: whatever fills the container then, it isn't the browser.
		holds(900);
		await sleep(150);
		holds(824);
		const drawn = watch.drawing();
		await sleep(150);
		expect(watch.full()).toBeNull();
		expect(alive()).toBe(true);
		drawn();
		holds(900);
		await sleep(150);
		expect(alive()).toBe(true);
		holds(500);
		watch.drawing();
		await sleep(50);
		holds(827);
		await once(program, 'exit');
		await watch.ended;
		expect(program.signalCode).toBe('SIGKILL');
		expect(watch.full()).toMatchObject({ held: 827 * MB, memory: { mark: 824 * MB } });
	});

	it('ends it also while the main thread is held up and answers nothing', async () => {
		const watch = new MemoryWatch(memory(), [group]);
		watch.drawing();
		await sleep(300);
		holds(870);
		const exited = once(program, 'exit');
		heldUp(500);
		// Known as soon as this thread runs again, before any news has reached it.
		expect(watch.full()).toMatchObject({ held: 870 * MB });
		await exited;
		expect(program.signalCode).toBe('SIGKILL');
	});

	it('looks as long as one of two documents is drawn, and no more once its browser is let go', async () => {
		const watch = new MemoryWatch(memory(), [group]);
		const [first, second] = [watch.drawing(), watch.drawing()];
		first();
		watch.end();
		// The second one ends after its browser was let go: the thread isn't called back.
		second();
		watch.drawing();
		holds(900);
		await sleep(200);
		expect(alive()).toBe(true);
		expect(watch.full()).toBeNull();
	});

	it('says what stopped it when it could not go on', async () => {
		const watch = new MemoryWatch(memory(), null as unknown as number[]);
		watch.drawing();
		await expect(watch.ended).rejects.toThrow(/iterable/);
		expect(watch.hasEnded()).toBe(false);
		// Also when it can't even start, or ends without having seen anything.
		const wontCopy = (() => undefined) as unknown as number;
		await expect(new MemoryWatch(memory(), [wontCopy]).ended).rejects.toThrow(/could not be cloned/);
		const nowhere = { ...memory(), folder: join(folder, 'none') };
		await expect(new MemoryWatch(nowhere, [group]).ended).rejects.toThrow('its thread ended by itself');
	});

	it('ends the browser when the figures can’t be read several times in a row, and passes over a single time', async () => {
		const watch = new MemoryWatch(memory(), [group]);
		watch.drawing();
		await sleep(150);
		const at = join(folder, 'memory.stat');
		renameSync(at, join(folder, 'away'));
		const stopped = expect(watch.ended).rejects.toThrow('its figures could not be read');
		await once(program, 'exit');
		await stopped;
		expect(watch.hasEnded()).toBe(true);
		expect(watch.full()).toBeNull();
	});
});

describe('one look after the other', () => {
	const kill = vi.spyOn(process, 'kill');
	afterEach(() => void kill.mockReset());

	it('goes the way that ends the browser at every look, with signal 0, so that it is in memory when it is needed', () => {
		const state = new Int32Array(new SharedArrayBuffer(8));
		state[DRAWN] = 1;
		const ended = vi.fn();
		kill.mockImplementation(() => {
			if (kill.mock.calls.length === 4) holds(850);
			// Ended by itself just before, as a crashed browser is.
			if (kill.mock.calls.length > 4) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
			return true;
		});
		watchMemory({ folder, groups: [41, 42], shared: state.buffer as SharedArrayBuffer }, ended);
		expect(kill.mock.calls).toEqual([
			[-41, 0],
			[-42, 0],
			[-41, 0],
			[-42, 0],
			[-41, 'SIGKILL'],
			[-42, 'SIGKILL'],
		]);
		expect(ended).toHaveBeenCalledTimes(1);
		expect(state[HELD]).toBe(850 * 1024);
	});

	it('ends the browser at the fifth look in a row that could read nothing, and writes that down for the main thread', () => {
		const state = new Int32Array(new SharedArrayBuffer(8));
		state[DRAWN] = 1;
		const ended = vi.fn();
		rmSync(join(folder, 'memory.stat'));
		kill.mockReturnValue(true);
		const watching = () => watchMemory({ folder, groups: [41], shared: state.buffer as SharedArrayBuffer }, ended);
		expect(watching).toThrow('its figures could not be read');
		expect(kill.mock.calls.map(([, signal]) => signal)).toEqual([0, 0, 0, 0, 'SIGKILL']);
		expect(state[HELD]).toBe(UNREAD);
		expect(ended).not.toHaveBeenCalled();
	});

	it('starts counting anew after a look that could read again', () => {
		const state = new Int32Array(new SharedArrayBuffer(8));
		state[DRAWN] = 1;
		const ended = vi.fn();
		const at = join(folder, 'memory.stat');
		kill.mockImplementation(() => {
			const look = kill.mock.calls.length;
			// Unread at the looks 2 to 5 and 7 to 10, four in a row each time; the container is full at the 11th.
			if (look === 1 || look === 6) renameSync(at, join(folder, 'away'));
			if (look === 5) holds(400);
			if (look === 10) holds(900);
			return true;
		});
		watchMemory({ folder, groups: [41], shared: state.buffer as SharedArrayBuffer }, ended);
		expect(kill).toHaveBeenCalledTimes(11);
		expect(kill).toHaveBeenLastCalledWith(-41, 'SIGKILL');
		expect(ended).toHaveBeenCalledTimes(1);
	});

	it('ends with its browser, and where there is no limit', () => {
		const state = new Int32Array(new SharedArrayBuffer(8));
		const ended = vi.fn();
		const shared = state.buffer as SharedArrayBuffer;
		state[DRAWN] = OVER;
		watchMemory({ folder, groups: [41], shared }, ended);
		state[DRAWN] = 1;
		watchMemory({ folder: join(folder, 'none'), groups: [41], shared }, ended);
		expect(kill).not.toHaveBeenCalled();
		expect(ended).not.toHaveBeenCalled();
	});

	it('begins by itself in a thread that is told what to watch', async () => {
		const state = new Int32Array(new SharedArrayBuffer(8));
		state[DRAWN] = 1;
		holds(900);
		kill.mockReturnValue(true);
		const postMessage = vi.fn();
		vi.doMock('node:worker_threads', () => ({
			parentPort: { postMessage },
			workerData: { folder, groups: [41], shared: state.buffer },
		}));
		vi.resetModules();
		await import('../src/memory-watch-thread.js');
		vi.doUnmock('node:worker_threads');
		expect(kill).toHaveBeenCalledExactlyOnceWith(-41, 'SIGKILL');
		expect(postMessage).toHaveBeenCalledTimes(1);
	});
});
