import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { Agent, type AgentIo, SYSTEM_EVERY_MS } from './agent.js';
import { ALLOWED, dockerGet } from './docker.js';
import { TAIL_MAX, TAIL_MIN } from './edge-log.js';
import { HEALTH_LOG_KEPT, ReadyMemory, STOP_GAP_MS, readySeconds } from './ready.js';
import { signer } from './sign.js';
import { SlowQueryReader, mongoLine } from './slow-log.js';
import { dockerVersion, osName } from './system.js';

const KEY = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const MONGO = '0'.repeat(64);
const T0 = Date.parse('2026-12-07T05:00:00.000Z');
const stamp = (ms: number) => `${new Date(ms).toISOString().replace('Z', '')}000000Z`;
const line = (ms: number, msg: string) => `${stamp(ms)} {"t":{"$date":"x"},"s":"I","c":"COMMAND","msg":"${msg}"}`;

describe('the host’s system and Docker’s version (round-7 brief Q6 A)', () => {
	it('names the system from os-release, Docker by its version, and nothing it cannot read', () => {
		expect(osName('PRETTY_NAME="Ubuntu 24.04.1 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\n')).toBe('Ubuntu 24.04');
		expect(osName("NAME='Debian GNU/Linux'\nVERSION_ID=12")).toBe('Debian GNU/Linux 12');
		expect(osName('PRETTY_NAME="Alpine Linux v3.21"\nNAME="Alpine Linux"')).toBe('Alpine Linux v3.21');
		expect(osName('')).toBeNull();
		expect(osName(`NAME=${'x'.repeat(100)}\nVERSION_ID=1`)).toHaveLength(80);
		expect([dockerVersion({ Version: '29.1.2' }), dockerVersion({ Version: '' }), dockerVersion(null)]).toEqual([
			'29.1.2',
			null,
			null,
		]);
		expect(dockerVersion({ Version: 3 })).toBeNull();
	});

	it('asks Docker for its version only on the exact path, as the sixth call', async () => {
		expect(ALLOWED).toHaveLength(6);
		expect(ALLOWED.some((re) => re.test('/version'))).toBe(true);
		expect(ALLOWED.some((re) => re.test('/version?x=1') || re.test('/v1.47/version'))).toBe(false);
		await expect(dockerGet('/nowhere', '/info')).rejects.toThrow('Not on the list');
	});
});

describe('how long a container’s last restart took (round-7 brief Q12 A)', () => {
	const at = (s: number) => new Date(T0 + s * 1000).toISOString();
	const facts = (state: Record<string, unknown>) => ({ State: { Running: true, StartedAt: at(0), ...state } });
	const check = (start: number, ok: boolean) => ({ Start: at(start), End: at(start + 1), ExitCode: ok ? 0 : 1 });

	it('measures from the stop before the start to the first passing check after it', () => {
		const log = [check(-30, true), check(2, false), check(12, true), check(22, true)];
		expect(readySeconds(facts({ FinishedAt: at(-4), Health: { Status: 'healthy', Log: log } }))).toEqual({
			started: at(0),
			seconds: 17,
		});
		// A container made new (no stop of its own) is measured from its start.
		expect(
			readySeconds(facts({ FinishedAt: '0001-01-01T00:00:00Z', Health: { Log: [check(5, true)] } }))?.seconds,
		).toBe(6);
		// A stop long before the start is another story: from the start.
		expect(
			readySeconds(facts({ FinishedAt: at(-STOP_GAP_MS / 1000 - 1), Health: { Log: [check(5, true)] } }))
				?.seconds,
		).toBe(6);
		// No health check: ready at its start.
		expect(readySeconds(facts({ FinishedAt: at(-3) }))?.seconds).toBe(3);
		expect(readySeconds(facts({ FinishedAt: at(-3), Health: null }))?.seconds).toBe(3);
	});

	it('says nothing while it cannot know: not running, no check passed yet, or the first check rolled away', () => {
		expect(readySeconds({ State: { Running: false, StartedAt: at(0) } })).toBeNull();
		expect(readySeconds({ State: { Running: true, StartedAt: '0001-01-01T00:00:00Z' } })).toBeNull();
		expect(readySeconds({ State: { Running: true, StartedAt: 'soon' } })).toBeNull();
		expect(readySeconds(null)).toBeNull();
		expect(readySeconds(facts({ Health: { Log: [check(2, false)] } }))).toBeNull();
		const full = Array.from({ length: HEALTH_LOG_KEPT }, (_, i) => check(100 + i * 10, true));
		expect(readySeconds(facts({ Health: { Log: full } }))).toBeNull();
		// Odd entries (no times) are left out; a log that is not a list reads as none.
		expect(readySeconds(facts({ Health: { Log: [{ Start: 'x' }, check(3, true)] } }))?.seconds).toBe(4);
		expect(readySeconds(facts({ Health: { Log: 'x' } }))).toBeNull();
	});

	it('keeps a measure while the container keeps its start, and forgets gone containers', () => {
		const memory = new ReadyMemory();
		const measured = facts({ Health: { Log: [check(5, true)] } });
		expect(memory.of('a', measured)).toBe(6);
		memory.turn();
		// Its checks rolled on: the kept measure stands for the same start.
		const later = facts({ Health: { Log: Array.from({ length: 5 }, (_, i) => check(100 + i, true)) } });
		expect(memory.of('a', later)).toBe(6);
		memory.turn();
		// A new start is measured again (nothing yet).
		expect(memory.of('a', { State: { ...later.State, StartedAt: at(200) } })).toBeNull();
		memory.turn();
		expect(memory.of('a', later)).toBeNull();
	});
});

describe('MongoDB’s slow queries (round-7 brief part C)', () => {
	it('reads MongoDB’s JSON lines: their time and whether each is a slow query', () => {
		expect(mongoLine(line(T0, 'Slow query'))).toEqual({ ns: BigInt(T0) * 1_000_000n, slow: true });
		expect(mongoLine(line(T0, 'Connection accepted'))?.slow).toBe(false);
		expect(mongoLine('2026-12-07T05:00:00Z {"msg":"Slow query"}')?.slow).toBe(true);
		for (const bad of [
			'no stamp',
			'2026-13-45T99:00:00.000000000Z {"msg":"x"}',
			`${stamp(T0)} not json`,
			`${stamp(T0)} 3`,
			`${stamp(T0)} {"m":1}`,
		])
			expect(mongoLine(bad)).toBeNull();
	});

	it('counts the slow lines since the last read, only from the second read on', async () => {
		let now = T0;
		const asked: string[] = [];
		let lines: string[] = [];
		let fail = false;
		const reader = new SlowQueryReader(async (path, each) => {
			asked.push(path);
			if (fail) throw new Error('Docker answered 500');
			lines.forEach(each);
			return lines.length;
		});
		const clock = () => now;
		expect(await reader.read(null, clock)).toBeNull();
		expect(await reader.read(MONGO, clock)).toBeNull();
		expect(asked).toEqual([]);
		now += 30_000;
		// Docker hands them over in order; the reader does not rely on it.
		lines = [line(T0 + 3000, 'Slow query'), line(T0 + 2000, 'Connection ended'), line(T0 + 1000, 'Slow query')];
		expect(await reader.read(MONGO, clock)).toEqual({ seconds: 30, count: 2 });
		expect(asked[0]).toBe(
			`/containers/${MONGO}/logs?stdout=1&stderr=0&timestamps=1&since=1796619600.000000000&tail=${TAIL_MIN}`,
		);
		// The next read starts after the newest line it saw; lines seen before are not counted again.
		now += 30_000;
		expect(await reader.read(MONGO, clock)).toEqual({ seconds: 30, count: 0 });
		expect(asked[1]).toContain('since=1796619603.000000000');
		// A read that fails, or lines of another kind, say nothing and are read again next time.
		fail = true;
		now += 30_000;
		expect(await reader.read(MONGO, clock)).toBeNull();
		fail = false;
		lines = ['plain words'];
		expect(await reader.read(MONGO, clock)).toBeNull();
		lines = [];
		now += 30_000;
		expect(await reader.read(MONGO, clock)).toEqual({ seconds: 60, count: 0 });
		// No mongo now: the cursor goes.
		expect(await reader.read(null, clock)).toBeNull();
	});

	it('asks for more when a read comes back full, over the time its lines cover', async () => {
		let now = T0;
		let lines: string[] = [];
		const asked: string[] = [];
		const reader = new SlowQueryReader(async (path, each) => {
			asked.push(path);
			lines.forEach(each);
			return lines.length;
		});
		await reader.read(MONGO, () => now);
		now += 60_000;
		lines = Array.from({ length: TAIL_MIN }, (_, i) => line(T0 + 50_000 + i, i % 2 ? 'Slow query' : 'x'));
		expect(await reader.read(MONGO, () => now)).toEqual({ seconds: 10, count: TAIL_MIN / 2 });
		lines = [];
		now += 1;
		// At least a second, and the next read asks four times as many lines.
		expect(await reader.read(MONGO, () => now)).toEqual({ seconds: 1, count: 0 });
		expect(asked[1]).toContain(`tail=${TAIL_MIN * 4}`);
		expect(TAIL_MAX).toBeGreaterThan(TAIL_MIN);
		// A mongo replaced by a deploy starts from now.
		expect(await reader.read('1'.repeat(64), () => now)).toBeNull();
	});
});

describe('a frame with the round-7 figures', () => {
	it('carries the system, Docker’s version, each restart’s seconds and mongo’s slow queries', async () => {
		let now = T0;
		const asked: string[] = [];
		const logs: string[] = [];
		const read: string[] = [];
		const health = {
			Status: 'healthy',
			Log: [{ Start: '2026-12-07T04:00:05Z', End: '2026-12-07T04:00:06Z', ExitCode: 0 }],
		};
		const io: AgentIo = {
			readFile: async (p) => {
				read.push(p);
				if (p === '/os') return 'NAME="Ubuntu"\nVERSION_ID="26.04"';
				throw new Error('no file');
			},
			disk: async () => null,
			docker: async (path) => {
				asked.push(path);
				if (path === '/containers/json?all=1')
					return [
						{
							Id: MONGO,
							Names: ['/saha-textile-mongo-1'],
							Labels: { 'com.docker.compose.service': 'mongo' },
						},
						{
							Id: 'a'.repeat(64),
							Names: ['/saha-textile-api-1'],
							Labels: { 'com.docker.compose.service': 'api' },
						},
					];
				if (path === `/containers/${MONGO}/json`)
					return {
						State: { Status: 'running', Running: true, StartedAt: '2026-12-07T04:00:00Z', Health: health },
					};
				if (path.endsWith('/json'))
					return {
						State: {
							Status: 'running',
							Running: true,
							StartedAt: '2026-12-07T04:00:00Z',
							Health: { Log: [] },
						},
					};
				if (path === '/version') return { Version: '29.1.2' };
				return {};
			},
			dockerLogs: async (path, each) => {
				logs.push(path);
				each(line(now - 500, 'Slow query'));
				return 1;
			},
			now: () => now,
		};
		const agent = new Agent(
			{ server: 'db-1', environment: 'staging', hostProc: '/p', cgroupRoot: '/cg', osRelease: '/os' },
			io,
			signer(KEY),
		);
		const first = await agent.frame();
		expect(first.host).toMatchObject({ os: 'Ubuntu 26.04', docker: '29.1.2' });
		expect(first.containers.map((c) => c.readyS)).toEqual([6, undefined]);
		expect(first.slowQueries).toBeUndefined();
		now += 30_000;
		const second = await agent.frame();
		expect(second.slowQueries).toEqual({ seconds: 30, count: 1 });
		expect(logs.every((p) => p.startsWith(`/containers/${MONGO}/logs?`))).toBe(true);
		// The system is read once in ten minutes.
		expect(asked.filter((p) => p === '/version')).toHaveLength(1);
		expect(read.filter((p) => p === '/os')).toHaveLength(1);
		now += SYSTEM_EVERY_MS;
		await agent.frame();
		expect(asked.filter((p) => p === '/version')).toHaveLength(2);
		// Without its file or Docker's answer: none of either.
		const bare = new Agent(
			{ server: 'db-1', environment: 'staging', hostProc: '/p', cgroupRoot: '/cg' },
			{ ...io, docker: async (p) => (p === '/version' ? Promise.reject(new Error('no')) : io.docker(p)) },
			signer(KEY),
		);
		expect((await bare.frame()).host).toMatchObject({ os: null, docker: null });
		const unread = new Agent(
			{ server: 'db-1', environment: 'staging', hostProc: '/p', cgroupRoot: '/cg', osRelease: '/none' },
			io,
			signer(KEY),
		);
		expect((await unread.frame()).host.os).toBeNull();
	});
});
