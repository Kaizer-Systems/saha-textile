import { createSocket } from 'node:dgram';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { diskIo } from './io.js';
import { decisionEvery, every, program as realProgram, start, startIfMain, type Program } from './main.js';
import { readSettings } from './settings.js';

let dir = '';
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'saha-textile-scaler-main-'));
	await mkdir(join(dir, 'out'), { recursive: true });
	await mkdir(join(dir, 'host'), { recursive: true });
});
afterEach(async () => {
	vi.useRealTimers();
	await rm(dir, { recursive: true, force: true });
});

/** A server's layout the scaler can read. */
const LAYOUT = {
	every: 45,
	parts: {},
	guards: {
		serverCpuPct: 85,
		cpuPressurePct: 40,
		idleCores: 1,
		spareMb: 300,
		queueHold: 100,
		queueAlert: 500,
		queueAlertForMin: 5,
	},
	timing: { afterUpMin: 5, afterDownMin: 15 },
	quiet: { from: '01:30', until: '06:30', zone: 'Asia/Kolkata', upOverP95Ms: 2000 },
	noChange: { from: '02:00', until: '03:30' },
	sale: { shopMin: 3, beforeMin: 30 },
	alerts: { atMaxForMin: 10 },
};

describe('every', () => {
	it('runs a round now and again after each one ends, keeps going after a failure, and stops', async () => {
		vi.useFakeTimers();
		const logs: string[] = [];
		let runs = 0;
		const stop = every(
			1000,
			async () => {
				runs += 1;
				if (runs === 2) throw new Error('boom');
				if (runs === 3) throw 'plain';
			},
			(text) => logs.push(text),
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(runs).toBe(1);
		await vi.advanceTimersByTimeAsync(3000);
		expect(runs).toBe(4);
		expect(logs).toEqual(['A round failed: boom', 'A round failed: plain']);
		await stop();
		await vi.advanceTimersByTimeAsync(5000);
		expect(runs).toBe(4);
	});

	it('asks how long to wait before each next round, and stops between rounds', async () => {
		vi.useFakeTimers();
		let runs = 0;
		let release: () => void = () => {};
		const stop = every(
			async () => 2000,
			() =>
				new Promise<void>((done) => {
					runs += 1;
					release = done;
				}),
			() => undefined,
		);
		await vi.advanceTimersByTimeAsync(0);
		release();
		await vi.advanceTimersByTimeAsync(1999);
		expect(runs).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(runs).toBe(2);
		const stopping = stop();
		release();
		await stopping;
		await vi.advanceTimersByTimeAsync(5000);
		expect(runs).toBe(2);
	});

	it('stops while it waits to learn the next wait', async () => {
		let answer: ((ms: number) => void) | null = null;
		let runs = 0;
		const stop = every(
			() => new Promise<number>((done) => (answer = done)),
			async () => void (runs += 1),
			() => undefined,
		);
		await vi.waitFor(() => expect(answer).not.toBeNull());
		const stopping = stop();
		(answer as unknown as (ms: number) => void)(1);
		await stopping;
		await new Promise((done) => setTimeout(done, 20));
		expect(runs).toBe(1);
	});
});

describe('decisionEvery', () => {
	it('waits the layout’s every between decisions, 30 s while it cannot be read', async () => {
		const rules = join(dir, 'host', 'layout.json');
		expect(await decisionEvery(diskIo, rules)).toBe(30_000);
		await writeFile(rules, JSON.stringify({ every: 7 }));
		expect(await decisionEvery(diskIo, rules)).toBe(30_000);
		await writeFile(rules, JSON.stringify(LAYOUT));
		expect(await decisionEvery(diskIo, rules)).toBe(45_000);
	});
});

describe('start', () => {
	const settings = (port: number) =>
		readSettings({
			SCALER_DIR: dir,
			STATUS_DIR: join(dir, 'status'),
			SYSLOG_PORT: String(port),
			HOST_PROC: join(dir, 'proc'),
		});

	it('counts the edge’s lines from UDP, writes its state, and stops', async () => {
		const port = 20_000 + Math.floor(Math.random() * 20_000);
		await writeFile(join(dir, 'host', 'layout.json'), JSON.stringify({ every: 7 }));
		const logs: string[] = [];
		const running = await start(settings(port), (text) => logs.push(text));
		const sender = createSocket('udp4');
		const line = `<190>Dec 16 06:00:00 edge_upstream: ${JSON.stringify({ part: 'api', copy: '10.0.0.5:4000', seconds: '0.050', upstream_status: '200', status: 200 })}`;
		await new Promise<void>((done) => sender.send(line, port, '127.0.0.1', () => done()));
		await new Promise<void>((done) => sender.send('<190>not a line', port, '127.0.0.1', () => done()));
		sender.close();
		await vi.waitFor(() => expect(running.edge.p95('api', 60_000, Date.now())).not.toBeNull());
		await vi.waitFor(async () =>
			expect(JSON.parse(await readFile(join(dir, 'out', 'state.json'), 'utf8')).busy).toBe(true),
		);
		expect(logs[0]).toMatch(/^Scaler started/);
		await running.stop();
		await expect(start(settings(port), () => undefined).then((again) => again.stop())).resolves.toBeUndefined();
	});

	/** The names the scaler gives itself at the operations address, with this host/self.json (none when null). */
	const namesGiven = async (self: object | null): Promise<Set<unknown>> => {
		const names: unknown[] = [];
		const api = createServer((request, response) => {
			names.push(request.headers['x-ops-server']);
			response.writeHead(503).end();
		});
		await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
		await writeFile(join(dir, 'host', 'layout.json'), JSON.stringify(LAYOUT));
		if (self) await writeFile(join(dir, 'host', 'self.json'), JSON.stringify(self));
		const running = await start(
			{
				...settings(20_000 + Math.floor(Math.random() * 20_000)),
				OPS_TOKEN: 'o'.repeat(32),
				OPS_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
			},
			() => undefined,
		);
		await vi.waitFor(() => expect(names.length).toBeGreaterThan(0));
		await running.stop();
		await new Promise((done) => api.close(done));
		return new Set(names);
	};

	it('calls the operations address under the name the host helper gave this server, and without one where it has none', async () => {
		expect(await namesGiven(null)).toEqual(new Set([undefined]));
		const self = { server: 'web-2', privateAddress: null, publicAddress: null, parts: [] };
		expect(await namesGiven(self)).toEqual(new Set(['web-2']));
	});

	it('refuses a port it cannot take', async () => {
		const port = 20_000 + Math.floor(Math.random() * 20_000);
		// With the ops key its watcher runs too: idle here, with no host/self.json.
		const first = await start(
			readSettings({
				...settings(port),
				SYSLOG_PORT: String(port),
				OPS_TOKEN: 'o'.repeat(32),
				OPS_URL: 'http://127.0.0.1:9',
			}),
			() => undefined,
		);
		await expect(start(settings(port), () => undefined)).rejects.toThrow(/EADDRINUSE/);
		await first.stop();
	});
});

describe('startIfMain', () => {
	const program = () => {
		const handlers = new Map<string, () => void>();
		const calls: string[] = [];
		const run: Program = {
			start: async () => ({ stop: async () => void calls.push('stopped') }),
			onSignal: (signal, handler) => void handlers.set(signal, handler),
			exit: (code) => void calls.push(`exit ${code}`),
		};
		return { handlers, calls, run };
	};

	it('starts only as the program, and stops on SIGTERM or SIGINT', async () => {
		const { handlers, calls, run } = program();
		expect(startIfMain(undefined, 'file:///app/dist/main.js', {}, run)).toBe(false);
		expect(startIfMain('/app/dist/other.js', 'file:///app/dist/main.js', {}, run)).toBe(false);
		expect(startIfMain('/app/dist/main.js', pathToFileURL('/app/dist/main.js').href, {}, run)).toBe(true);
		await vi.waitFor(() => expect([...handlers.keys()]).toEqual(['SIGTERM', 'SIGINT']));
		handlers.get('SIGTERM')?.();
		await vi.waitFor(() => expect(calls).toEqual(['stopped', 'exit 0']));
	});

	it('stops at once on settings it cannot use', () => {
		expect(() =>
			startIfMain('/a/main.js', pathToFileURL('/a/main.js').href, { SYSLOG_PORT: '0' }, program().run),
		).toThrow();
	});
});

describe('the real program', () => {
	it('starts the scaler, listens for the signals and exits through the process', async () => {
		const port = 20_000 + Math.floor(Math.random() * 20_000);
		const running = await realProgram.start(
			readSettings({ SCALER_DIR: dir, STATUS_DIR: join(dir, 'status'), SYSLOG_PORT: String(port) }),
		);
		await running.stop();
		const handler = () => undefined;
		realProgram.onSignal('SIGINT', handler);
		expect(process.listeners('SIGINT')).toContain(handler);
		process.removeListener('SIGINT', handler);
		const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
		realProgram.exit(0);
		expect(exit).toHaveBeenCalledWith(0);
		exit.mockRestore();
	});
});
