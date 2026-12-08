import { generateKeyPairSync, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { Agent, type AgentIo } from './agent.js';
import { DockerRefused, containerOf, dockerGet, idOf, pidOf, statsOf } from './docker.js';
import { addressesOf, linksOf, tcpAddress } from './links.js';
import { accessHeaders, agentEnvSchema, forever, realIo, startIfMain, streamUrl } from './main.js';
import { CONTAINER_SKIPS, coreShares, coreTicks, cpuOf, load1, memory, network, uptime } from './proc.js';
import { signer } from './sign.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const KEY = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const ID = 'a'.repeat(64);

describe('the machine’s figures from /proc', () => {
	it('reads cores, memory, network, load and uptime', () => {
		expect(coreTicks('cpu0 x 0 0 7\ncpu1 5')).toEqual([
			[0, 7],
			[5, 5],
		]);
		expect(network('a\nb\nweird\n eth1: 3')).toEqual({ rx: 3, tx: 0 });
		const a = coreTicks('cpu 1 1\ncpu0 100 0 100 700 100 0 0 0\ncpu1 50 0 50 900 0 0 0 0');
		const b = coreTicks('cpu0 150 0 150 750 150 0 0 0\ncpu1 50 0 50 1000 0 0 0 0');
		expect(coreShares(a, b)).toEqual([50, 0]);
		expect(coreShares([], b)).toEqual([0, 0]);
		expect(cpuOf([50, 0])).toBe(25);
		expect(cpuOf([])).toBeNull();
		expect(memory('MemTotal: 1000 kB\nMemAvailable: 400 kB')).toEqual({ total: 1_024_000, used: 614_400 });
		expect(memory('')).toEqual({ total: null, used: null });
		const dev =
			'Inter-|\n face |\n  lo: 9 0 0 0 0 0 0 0 9\n eth0: 100 0 0 0 0 0 0 0 200\ndocker0: 5 0 0 0 0 0 0 0 5\n';
		expect(network(dev)).toEqual({ rx: 100, tx: 200 });
		// A container's own namespace: every interface but the loopback.
		expect(network(dev, CONTAINER_SKIPS)).toEqual({ rx: 105, tx: 205 });
		expect([load1('0.42 0.3 0.2 1/2 3'), load1('x')]).toEqual([0.42, null]);
		expect([uptime('100.6 9'), uptime('')]).toEqual([101, null]);
	});
});

describe('Docker’s fixed read-only calls', () => {
	it('refuses anything not on the list, and reads JSON from the socket', async () => {
		await expect(dockerGet('/nowhere', '/containers/x/exec')).rejects.toBeInstanceOf(DockerRefused);
		const dir = mkdtempSync(join(tmpdir(), 'agent-'));
		const sock = join(dir, 'd.sock');
		const server = createServer((req, res) => {
			if (req.url === '/containers/json?all=1') return res.end('[1]');
			if (req.url?.endsWith('/json')) return res.end('not json');
			res.statusCode = 500;
			res.end();
		});
		await new Promise<void>((r) => server.listen(sock, r));
		expect(await dockerGet(sock, '/containers/json?all=1')).toEqual([1]);
		await expect(dockerGet(sock, `/containers/${ID}/json`)).rejects.toThrow();
		await expect(dockerGet(sock, `/containers/${ID}/stats?stream=false&one-shot=true`)).rejects.toThrow('500');
		await expect(dockerGet(join(dir, 'none.sock'), '/containers/json?all=1')).rejects.toThrow();
		server.close();
		// A Docker that never answers is given up on.
		const silent = join(dir, 'silent.sock');
		const mute = createServer(() => undefined);
		await new Promise<void>((r) => mute.listen(silent, r));
		await expect(dockerGet(silent, '/containers/json?all=1', 50)).rejects.toThrow('did not answer in time');
		mute.closeAllConnections();
		mute.close();
	});

	it('reads a container’s figures, facts and process', () => {
		const stats = {
			cpu_stats: { cpu_usage: { total_usage: 300 }, system_cpu_usage: 2000, online_cpus: 2 },
			memory_stats: { usage: 1000, limit: 4000, stats: { inactive_file: 200 } },
			networks: { eth0: { rx_bytes: 5, tx_bytes: 6 }, eth1: {} },
			blkio_stats: {
				io_service_bytes_recursive: [
					{ op: 'Read', value: 7 },
					{ op: 'write', value: 8 },
					{ op: 'sync', value: 9 },
					{ op: 'read' },
				],
			},
		};
		expect(statsOf(stats, [100, 1000])).toEqual({
			figures: { cpu: 40, mem: 800, memLimit: 4000, netRx: 5, netTx: 6, blkRead: 7, blkWrite: 8 },
			ticks: [300, 2000],
		});
		expect(statsOf({ ...stats, memory_stats: { limit: 4000 } }, undefined).figures).toMatchObject({
			cpu: null,
			mem: null,
		});
		expect(statsOf({}, undefined)).toEqual({
			figures: { cpu: null, mem: null, memLimit: null, netRx: null, netTx: null, blkRead: null, blkWrite: null },
			ticks: null,
		});
		const listed = {
			Id: ID,
			Names: ['/saha-textile-api-1'],
			Image: 'api',
			State: 'running',
			Labels: {
				'com.docker.compose.service': 'api',
				'com.docker.compose.project.working_dir':
					'/srv/saha-textile/releases/production-20261202-0912-4b1c9e2a',
			},
		};
		const facts = {
			Image: 'sha256:abc',
			RestartCount: 2,
			Config: { Image: 'ghcr.io/x/api:1' },
			State: {
				Status: 'running',
				Health: { Status: 'healthy' },
				StartedAt: '2026-12-05T10:00:00Z',
				OOMKilled: true,
				Pid: 42,
			},
			NetworkSettings: { Networks: { a: { IPAddress: '10.0.0.2' }, b: { IPAddress: '' } } },
		};
		expect(containerOf(listed, facts, null)).toMatchObject({
			name: 'saha-textile-api-1',
			service: 'api',
			image: 'ghcr.io/x/api:1',
			digest: 'sha256:abc',
			health: 'healthy',
			restarts: 2,
			oomKilled: true,
			cpu: null,
			release: 'production-20261202-0912-4b1c9e2a',
		});
		// Outside a release folder there is no release.
		expect(
			containerOf(
				{ ...listed, Labels: { 'com.docker.compose.project.working_dir': '/Users/x/stack' } },
				facts,
				null,
			).release,
		).toBeNull();
		expect(containerOf({ Names: 'x', Image: 'i', State: 'exited' }, null, null)).toMatchObject({
			name: '',
			service: '',
			image: 'i',
			state: 'exited',
			health: 'none',
			startedAt: null,
		});
		expect(containerOf(listed, { State: { StartedAt: '0001-01-01T00:00:00Z' } }, null).startedAt).toBeNull();
		expect([idOf(listed), idOf(null), pidOf(facts), pidOf({ State: { Pid: 0 } })]).toEqual([ID, '', 42, null]);
		expect(addressesOf(facts)).toEqual(['10.0.0.2']);
		expect(addressesOf(null)).toEqual([]);
	});
});

describe('who calls whom', () => {
	it('counts each connection once, by the listening port it reached', () => {
		expect(tcpAddress('0100007F:1F90')).toEqual(['127.0.0.1', 8080]);
		expect(tcpAddress('0000000000000000FFFF00000200A8C0:0050')).toEqual(['192.168.0.2', 80]);
		expect(tcpAddress('20010DB8000000000000000000000001:0050')).toBeNull();
		const hex = (ip: string, port: number) =>
			ip
				.split('.')
				.reverse()
				.map((x) => Number(x).toString(16).padStart(2, '0'))
				.join('')
				.toUpperCase() +
			':' +
			port.toString(16).toUpperCase().padStart(4, '0');
		const row = (i: number, l: string, r: string, st: string) => `${i}: ${l} ${r} ${st} 0 0 0`;
		const api = [
			'sl local rem st',
			row(0, hex('0.0.0.0', 4000), hex('0.0.0.0', 0), '0A'),
			row(1, hex('10.0.0.2', 41000), hex('10.0.0.3', 27017), '01'),
			row(2, hex('10.0.0.2', 41001), hex('10.0.0.3', 9999), '01'),
			row(3, hex('10.0.0.2', 41002), hex('10.0.0.2', 4000), '01'),
			row(4, hex('10.0.0.2', 41003), hex('10.0.0.9', 443), '01'),
			row(5, hex('10.0.0.2', 41004), hex('10.0.0.3', 27017), '06'),
		].join('\n');
		const mongo = [
			'sl',
			row(0, hex('0.0.0.0', 27017), hex('0.0.0.0', 0), '0A'),
			row(1, hex('10.0.0.3', 27017), hex('10.0.0.2', 41000), '01'),
		].join('\n');
		const ips = new Map([
			['10.0.0.2', 'api'],
			['10.0.0.3', 'mongo'],
		]);
		expect(
			linksOf(
				[
					{ name: 'mongo', text: mongo },
					{ name: 'api', text: api },
				],
				ips,
			),
		).toEqual([{ from: 'api', to: 'mongo', port: 27017, connections: 1 }]);
		// Two ports between the same pair, and two callees of one caller, sort by callee then port.
		const two = [
			'sl',
			row(0, hex('0.0.0.0', 27017), hex('0.0.0.0', 0), '0A'),
			row(1, hex('0.0.0.0', 27018), hex('0.0.0.0', 0), '0A'),
			row(2, hex('10.0.0.3', 27018), hex('10.0.0.2', 41010), '01'),
			row(3, hex('10.0.0.3', 27017), hex('10.0.0.2', 41011), '01'),
		].join('\n');
		const redis = [
			'sl',
			row(0, hex('0.0.0.0', 6379), hex('0.0.0.0', 0), '0A'),
			row(1, hex('10.0.0.4', 6379), hex('10.0.0.2', 41012), '01'),
		].join('\n');
		const three = new Map([...ips, ['10.0.0.4', 'redis']]);
		expect(
			linksOf(
				[
					{ name: 'redis', text: redis },
					{ name: 'mongo', text: two },
				],
				three,
			).map((l) => `${l.to}:${l.port}`),
		).toEqual(['mongo:27017', 'mongo:27018', 'redis:6379']);
		expect(linksOf([{ name: 'mongo', text: mongo }], ips)).toEqual([
			{ from: 'api', to: 'mongo', port: 27017, connections: 1 },
		]);
		// Cut-off rows (no remote address, no state) count for nothing.
		expect(
			linksOf(
				[{ name: 'api', text: `0:\n1: ${hex('10.0.0.2', 1)}\n2: ${hex('10.0.0.2', 1)} ${hex('10.0.0.3', 2)}` }],
				ips,
			),
		).toEqual([]);
	});
});

describe('signing and one frame', () => {
	it('signs with the server’s key, and refuses a key of another kind', () => {
		const env = signer(KEY)('{"a":1}');
		expect(verify(null, Buffer.from(env.frame), publicKey, Buffer.from(env.sig, 'base64'))).toBe(true);
		const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({
			format: 'der',
			type: 'pkcs8',
		});
		expect(() => signer(rsa.toString('base64'))).toThrow('not an Ed25519');
	});

	it('reads the machine and its containers, and signs each frame with the next number', async () => {
		const files: Record<string, string> = {
			'/p/stat': 'cpu0 100 0 100 700 100 0 0 0',
			'/p/meminfo': 'MemTotal: 1000 kB\nMemAvailable: 400 kB',
			'/p/net/dev': 'a\nb\n eth0: 1 0 0 0 0 0 0 0 2',
			'/p/loadavg': '0.5',
			'/p/uptime': '10',
			'/p/42/net/tcp': '',
		};
		const asked: string[] = [];
		const io: AgentIo = {
			readFile: async (p) => {
				if (p in files) return files[p] as string;
				throw new Error('no file');
			},
			disk: async () => ({ total: 100, used: 40 }),
			docker: async (path) => {
				asked.push(path);
				if (path === '/containers/json?all=1')
					return [
						{ Id: ID, Names: ['/saha-textile-api-1'], Labels: {} },
						{ Id: 'bad', Names: ['/x'] },
						{ Id: 'b'.repeat(12), Names: ['/Not Allowed'] },
						{ Id: 'c'.repeat(12), Names: ['/saha-textile-edge-1'] },
						{ Id: 'd'.repeat(12), Names: ['/saha-textile-web-1'] },
					];
				if (path === `/containers/${'c'.repeat(12)}/json`) throw new Error('gone');
				if (path.endsWith('/json'))
					return {
						State: { Status: 'running', Pid: 42 },
						NetworkSettings: { Networks: { n: { IPAddress: '10.0.0.2' } } },
					};
				if (path.includes(ID)) return { cpu_stats: { cpu_usage: { total_usage: 1 }, system_cpu_usage: 2 } };
				if (path.includes('d'.repeat(12))) return {};
				throw new Error('no stats');
			},
			dockerLogs: async () => 0,
			now: () => Date.parse('2026-12-05T10:00:00.000Z'),
		};
		const cfg = { server: 'app-1', environment: 'staging', hostProc: '/p', cgroupRoot: '/cg' };
		const agent = new Agent(cfg, io, signer(KEY));
		const { live: first, kept } = await agent.next();
		expect(first).toMatchObject({ seq: 0, at: Date.parse('2026-12-05T10:00:00.000Z') });
		// Its backlog copy: the same frame, marked inside what is signed.
		expect(kept).toMatchObject({ seq: 0, at: first.at });
		expect(JSON.parse(kept.envelope.frame)).toEqual({ ...JSON.parse(first.envelope.frame), backlog: true });
		expect(
			verify(null, Buffer.from(kept.envelope.frame), publicKey, Buffer.from(kept.envelope.sig, 'base64')),
		).toBe(true);
		const { frame: text, sig } = first.envelope;
		expect(verify(null, Buffer.from(text), publicKey, Buffer.from(sig, 'base64'))).toBe(true);
		const frame = JSON.parse(text);
		expect(frame).toMatchObject({ server: 'app-1', seq: 0, host: { memUsed: 614_400, diskUsed: 40, load1: 0.5 } });
		expect(frame.containers.map((c: { name: string }) => c.name)).toEqual([
			'saha-textile-api-1',
			'saha-textile-edge-1',
			'saha-textile-web-1',
		]);
		// No cgroup files here, so every container's figures came from Docker's one-shot stats.
		expect(asked.filter((p) => p.includes('/stats?'))).toHaveLength(4);
		expect((await agent.next()).live.seq).toBe(1);
		// After a restart the numbers go on past the frames kept on the disk.
		expect((await new Agent(cfg, io, signer(KEY), 41).next()).live.seq).toBe(41);
		const failing = new Agent(
			{ ...cfg, server: 'a', environment: 'b', hostProc: '/none' },
			{
				...io,
				docker: async () => Promise.reject(new Error('x')),
				disk: async () => Promise.reject(new Error('y')),
			},
			signer(KEY),
		);
		expect((await failing.next()).live.seq).toBe(0);
		const noArray = new Agent(cfg, { ...io, docker: async () => ({}) }, signer(KEY));
		expect((await noArray.frame()).containers).toEqual([]);
		// A frame that cannot be dated is not built.
		await expect(new Agent(cfg, { ...io, now: () => Number.NaN }, signer(KEY)).next()).rejects.toThrow();
	});
});

describe('the edge’s requests and the processes in a frame (owner msg 53, decision 7)', () => {
	it('reads the edge’s log only from the edge, sends its figures from the second frame, and keeps no processes', async () => {
		const EDGE = 'e'.repeat(64);
		const API = 'f'.repeat(64);
		let now = Date.parse('2026-12-07T05:00:00.000Z');
		const files: Record<string, string> = {
			'/p/uptime': '1000',
			'/p/7/stat': `7 (node) S 1 1 1 0 -1 0 0 0 0 0 50 50 0 0 20 0 9 0 1000 0 300 0`,
			'/p/7/status': 'VmRSS:\t1200 kB\n',
			'/p/7/cmdline': 'node\0dist/main.js\0',
		};
		const logs: string[] = [];
		const io: AgentIo = {
			readFile: async (p) => {
				if (p in files) return files[p] as string;
				throw new Error('no file');
			},
			disk: async () => null,
			docker: async (path) => {
				if (path === '/containers/json?all=1')
					return [
						{
							Id: EDGE,
							Names: ['/saha-textile-edge-1'],
							State: 'running',
							Labels: { 'com.docker.compose.service': 'edge' },
						},
						{ Id: API, Names: ['/saha-textile-api-1'], Labels: { 'com.docker.compose.service': 'api' } },
					];
				if (path === `/containers/${EDGE}/json`) return { State: { Status: 'running' } };
				if (path === `/containers/${API}/json`) return { State: { Status: 'running', Pid: 7 } };
				return {};
			},
			dockerLogs: async (path, each) => {
				logs.push(path);
				const line = `2026-12-07T05:00:01.000000000Z {"kind":"edge","host":"api.sahatextile.com","status":200,"seconds":0.02}`;
				each(line);
				return 1;
			},
			now: () => now,
		};
		const agent = new Agent(
			{ server: 'web-1', environment: 'production', hostProc: '/p', cgroupRoot: '/cg' },
			io,
			signer(KEY),
		);
		const first = await agent.next();
		const frame = JSON.parse(first.live.envelope.frame);
		// The first frame only marks where the edge's log is read from; the API's main process is listed.
		expect(frame.requests).toBeUndefined();
		expect(logs).toEqual([]);
		expect(frame.containers[1].processes).toEqual([
			{ pid: 7, command: 'node', args: 'node dist/main.js', cpu: null, rssKb: 1200, threads: 9, elapsedS: 990 },
		]);
		// Its backlog copy fills history only: no processes in it.
		expect(JSON.parse(first.kept.envelope.frame).containers[1].processes).toBeUndefined();
		now += 2000;
		const second = JSON.parse((await agent.next()).live.envelope.frame);
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatch(new RegExp(`^/containers/${EDGE}/logs\\?`));
		expect(second.requests).toMatchObject({ seconds: 2, count: 1, services: [{ service: 'api', count: 1 }] });
		// The API's process spent 0 ticks in 2 s.
		expect(second.containers[1].processes[0].cpu).toBe(0);
	});
});

describe('starting the agent', () => {
	const env = {
		CONSOLE_URL: 'https://console.example.com/',
		AGENT_SERVER: 'app-1',
		AGENT_ENVIRONMENT: 'staging',
		AGENT_KEY: KEY,
		BACKLOG_DIR: mkdtempSync(join(tmpdir(), 'agent-backlog-')),
	};

	it('checks its settings: an https console (or this machine), plain names, a key', () => {
		expect(agentEnvSchema.parse(env)).toMatchObject({
			HOST_PROC: '/host/proc',
			CGROUP_ROOT: '/host/sys/fs/cgroup',
		});
		expect(agentEnvSchema.parse({ ...env, BACKLOG_DIR: undefined }).BACKLOG_DIR).toBe(
			'/var/lib/release-console-agent',
		);
		expect(agentEnvSchema.safeParse({ ...env, CONSOLE_URL: 'http://evil.example.com' }).success).toBe(false);
		expect(agentEnvSchema.safeParse({ ...env, CONSOLE_URL: 'http://127.0.0.1:4417' }).success).toBe(true);
		expect(agentEnvSchema.safeParse({ ...env, CONSOLE_URL: 'http://host.docker.internal:4417/' }).success).toBe(
			true,
		);
		expect(agentEnvSchema.safeParse({ ...env, CONSOLE_URL: 'http://127.0.0.1.example.com' }).success).toBe(false);
		expect(
			agentEnvSchema.safeParse({ ...env, CONSOLE_URL: 'http://host.docker.internal.example.com' }).success,
		).toBe(false);
		expect(agentEnvSchema.safeParse({ ...env, AGENT_SERVER: '../x' }).success).toBe(false);
	});

	it('reaches the console’s live line on wss (ws only on this machine), with the Access token when set', () => {
		expect(streamUrl(agentEnvSchema.parse(env))).toBe('wss://console.example.com/api/agent/stream');
		expect(streamUrl(agentEnvSchema.parse({ ...env, CONSOLE_URL: 'http://127.0.0.1:4417' }))).toBe(
			'ws://127.0.0.1:4417/api/agent/stream',
		);
		expect(accessHeaders(agentEnvSchema.parse(env))).toEqual({});
		expect(
			accessHeaders(agentEnvSchema.parse({ ...env, CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: 's' })),
		).toEqual({ 'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': 's' });
	});

	it('posts to the console through Access, reads the machine, and starts only as the program run', async () => {
		const fetcher = vi.fn(async () => new Response(JSON.stringify({ everyMs: 5000 }), { status: 200 }));
		const io = realIo(
			agentEnvSchema.parse({
				...env,
				CF_ACCESS_CLIENT_ID: 'id',
				CF_ACCESS_CLIENT_SECRET: 'secret',
				DISK_PATH: tmpdir(),
				DOCKER_SOCKET: join(tmpdir(), 'no-docker-here.sock'),
			}),
			fetcher as unknown as typeof fetch,
		);
		const envelope = { frame: '{}', sig: 'x' };
		expect(await io.post(envelope)).toEqual({ kind: 'taken', everyMs: 5000 });
		const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('https://console.example.com/api/agent/frames');
		expect(init.headers).toMatchObject({ 'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': 'secret' });
		// A 2xx is the frame taken, whatever its pace says.
		fetcher.mockResolvedValueOnce(new Response('{"everyMs":1}', { status: 200 }));
		expect(await io.post(envelope)).toEqual({ kind: 'taken', everyMs: null });
		fetcher.mockResolvedValueOnce(new Response('not json', { status: 200 }));
		expect(await io.post(envelope)).toEqual({ kind: 'taken', everyMs: null });
		// A 4xx refuses the frame; "not now" (408, 429) and 5xx keep it for later.
		fetcher.mockResolvedValueOnce(new Response('nope', { status: 403 }));
		expect(await io.post(envelope)).toEqual({ kind: 'refused' });
		for (const status of [408, 429, 502]) {
			fetcher.mockResolvedValueOnce(new Response('later', { status }));
			expect(await io.post(envelope)).toEqual({ kind: 'failed' });
		}
		const bare = realIo(agentEnvSchema.parse(env), fetcher as unknown as typeof fetch);
		await bare.post(envelope);
		expect((fetcher.mock.calls.at(-1) as unknown as [string, RequestInit])[1].headers).toEqual({
			'content-type': 'application/json',
		});
		expect((await io.disk())?.total).toBeGreaterThan(0);
		expect(await io.readFile(join(tmpdir(), 'none-such-file')).catch(() => 'missing')).toBe('missing');
		await expect(io.docker('/containers/json?all=1')).rejects.toThrow();
		await expect(
			io.dockerLogs(
				`/containers/${ID}/logs?stdout=1&stderr=0&timestamps=1&since=1.000000000&tail=256`,
				() => undefined,
			),
		).rejects.toThrow();
		expect(io.now()).toBeGreaterThan(0);
		expect(startIfMain(undefined, 'file:///x', {})).toBe(false);
		expect(startIfMain('/a/main.js', 'file:///b/main.js', {})).toBe(false);
		expect(() => startIfMain('/a/main.js', pathToFileURL('/a/main.js').href, {})).toThrow();
		// Started and stopped at once: the socket it began to open is closed again.
		expect(startIfMain('/a/main.js', pathToFileURL('/a/main.js').href, env, () => true)).toBe(true);
		expect(forever()).toBe(false);
	}, 20_000);
});
