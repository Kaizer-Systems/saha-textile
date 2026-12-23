import { createHash, createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { MOVE_PART_BYTES } from '@saha-textile/release-console-contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConsoleMoveController } from './console-move.controller.js';
import { ADDRESS_TIMEOUT_MS, ConsoleMove } from './console-move.service.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { KeySourceService } from '../keys/key-source.js';
import { LockService } from '../lock/lock.service.js';
import { PublicAddress } from '../server-mode/public-address.js';
import { ServerSettings } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

import type { AgentEnvelope, AgentFrame, ConsoleModeName } from '@saha-textile/release-console-contracts';

/** The Console settings card's own reads (move brief D1–D6): where it runs, the address, and a copy read first. */
const PIN = '135790';
const NOW = Date.parse('2026-12-06T10:00:00.000Z');
const frameAt = (ms: number, seq: number): AgentFrame => ({
	v: 1,
	server: 'mac-test',
	environment: 'staging',
	at: new Date(ms).toISOString(),
	seq,
	host: {
		cores: [10],
		cpu: 20,
		memTotal: 4e9,
		memUsed: 2e9,
		diskTotal: 1e11,
		diskUsed: 4e10,
		netRx: 1,
		netTx: 1,
		load1: 0.1,
		uptimeS: 1,
	},
	containers: [],
	links: [],
});
const seal = (frame: AgentFrame, privateKey: string): AgentEnvelope => {
	const text = JSON.stringify(frame);
	const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
	return { frame: text, sig: sign(null, Buffer.from(text), key).toString('base64') };
};
const FLEET = { url: 'https://console.example.com', accessId: 'id', accessSecret: 'secret' };

const opened: ConsoleStore[] = [];
function open(mode: ConsoleModeName = 'mac', fleet = false) {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-move-screen-'));
	// Its own (empty) key file: never the Mac's.
	process.env['CONSOLE_KEYS_FILE'] = join(process.env['CONSOLE_DATA_DIR'], 'console.env');
	const store = new ConsoleStore();
	opened.push(store);
	const lock = new LockService(store);
	const session = lock.setup(PIN);
	const agents = new AgentRegistry(store);
	const move = new ConsoleMove(
		store,
		lock,
		agents,
		new ServerSettings({ mode, access: null, infisical: null, fleet: fleet ? FLEET : null }),
		new PublicAddress(new KeySourceService()),
	);
	move.onModuleInit();
	return { store, lock, session, agents, move, controller: new ConsoleMoveController(move) };
}
type Console = ReturnType<typeof open>;
afterEach(() => {
	for (const s of opened.splice(0)) s.onModuleDestroy();
	delete process.env['CONSOLE_DATA_DIR'];
	delete process.env['CONSOLE_ORIGIN'];
	delete process.env['CONSOLE_KEYS_FILE'];
	delete process.env['CONSOLE_PUBLIC_URL'];
	vi.unstubAllGlobals();
});

async function copyOf(from: Console): Promise<Buffer> {
	const copy = await from.move.out(from.session, PIN, new Date(NOW));
	const chunks: Buffer[] = [];
	for (let n = 0; n < copy.parts; n++) {
		const heads: unknown[] = [];
		const raw = Object.assign(new PassThrough(), { writeHead: (_s: number, h: unknown) => heads.push(h) });
		const done = new Promise<void>((r) => raw.on('finish', () => r()));
		raw.on('data', (c: Buffer) => chunks.push(c));
		// The console's own page (another port in development) reads the parts through the browser.
		from.controller.part({ headers: { origin: 'http://localhost:4400' } }, copy.id, String(n), {
			hijack: () => undefined,
			raw,
		} as never);
		expect(heads[0]).toMatchObject({ 'access-control-allow-origin': 'http://localhost:4400', vary: 'origin' });
		await done;
	}
	return Buffer.concat(chunks);
}
/** Uploads `bytes` with the session only, as the screen does. */
function upload(to: Console, bytes: Buffer): string {
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const started = to.controller.inStart(
		{ headers: { 'x-console-session': to.session } },
		{ bytes: bytes.length, sha256 },
	);
	for (let n = 0; n < started.parts; n++)
		to.controller.inPart(started.id, String(n), {
			data: bytes.subarray(n * MOVE_PART_BYTES, (n + 1) * MOVE_PART_BYTES).toString('base64'),
		});
	return started.id;
}
const answer = (status: number, body: unknown) =>
	new Response(body === undefined ? 'not json' : JSON.stringify(body), { status });

describe('the Console settings card’s reads', () => {
	it('says where the console runs, how big its data is, and where the last copy came from', async () => {
		const server = open('server');
		const { privateKey } = server.agents.enrol('staging', 'mac-test', NOW - 60 * 60_000);
		server.agents.accept(seal(frameAt(NOW - 60_000, 1), privateKey), NOW);
		const status = server.controller.status();
		expect(status).toMatchObject({ runsOn: 'server', lastIn: null });
		expect(status.bytes).toBeGreaterThan(4096);
		const bytes = await copyOf(server);
		const mac = open('mac');
		const id = upload(mac, bytes);
		// Read before it is brought in: who made it, where, its rows, its version, nothing newer here.
		const facts = await mac.controller.inCheck(id);
		expect(facts).toMatchObject({
			from: server.controller.state().consoleId,
			madeAt: new Date(NOW).toISOString(),
			runsOn: 'server',
			newer: [],
		});
		expect(facts.version).toBe(facts.here);
		expect(facts.tables['agents']).toBe(1);
		// The upload stays for finish, which asks for the PIN.
		const done = await mac.controller.inFinish({ headers: { 'x-console-session': mac.session } }, id, {
			pin: PIN,
		});
		expect(done.from).toBe(server.controller.state().consoleId);
		expect(mac.controller.status()).toMatchObject({
			runsOn: 'mac',
			lastIn: { fromRunsOn: 'server', before: done.before },
		});
	});

	it('names the agents this console holds newer figures for, before the copy comes in', async () => {
		const from = open('server');
		const { privateKey } = from.agents.enrol('staging', 'mac-test', NOW - 60 * 60_000);
		from.agents.accept(seal(frameAt(NOW - 60_000, 1), privateKey), NOW);
		const bytes = await copyOf(from);
		const to = open();
		await to.move.inFinish(to.session, PIN, upload(to, bytes), false);
		to.agents.accept(seal(frameAt(NOW, 2), privateKey), NOW);
		expect((await to.controller.inCheck(upload(to, bytes))).newer).toEqual([
			{
				agent: 'staging/mac-test',
				here: new Date(NOW).toISOString(),
				copy: new Date(NOW - 60_000).toISOString(),
			},
		]);
		await expect(to.move.inCheck('in-none-here')).rejects.toThrow(NotFoundException);
	});

	it('takes an upload with the session alone, and refuses one without', () => {
		const c = open();
		expect(() => c.move.inStart(undefined, undefined, 10, 'a'.repeat(64))).toThrow(UnauthorizedException);
		expect(c.move.inStart(c.session, undefined, 10, 'a'.repeat(64)).parts).toBe(1);
	});

	it('knows its public address on the Mac from CONSOLE_PUBLIC_URL, before the server console’s', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		vi.stubGlobal('fetch', fetch);
		const mac = open('mac', true);
		fetch.mockResolvedValue(answer(200, mac.controller.state()));
		process.env['CONSOLE_PUBLIC_URL'] = 'https://console.sahatextile.com/';
		expect(await mac.controller.address()).toEqual({
			url: 'https://console.sahatextile.com',
			reaches: 'here',
			other: null,
		});
		// Not the server console's address, so no service token goes with it.
		expect((fetch.mock.calls[0] as [string, RequestInit])[1].headers).toEqual({ accept: 'application/json' });
	});

	it('does not know its address on the Mac, unless it reads Fleet from the server', async () => {
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		expect(await open().controller.address()).toEqual({ url: null, reaches: null, other: null });
		process.env['CONSOLE_ORIGIN'] = 'http://localhost:4400';
		expect((await open().controller.address()).url).toBeNull();
		expect(fetch).not.toHaveBeenCalled();
	});

	it('asks its address which console answers there', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		vi.stubGlobal('fetch', fetch);
		const mac = open('mac', true);
		const brief = { ...mac.controller.state(), consoleId: 'the-server' };
		fetch.mockResolvedValueOnce(answer(200, { ...brief, state: 'moved-out', since: '2026-12-06T09:30:00.000Z' }));
		expect(await mac.controller.address()).toEqual({
			url: FLEET.url,
			reaches: 'other',
			other: { state: 'moved-out', since: '2026-12-06T09:30:00.000Z' },
		});
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
		expect(url).toBe(`${FLEET.url}/api/console/move/state`);
		expect(init).toMatchObject({
			redirect: 'manual',
			headers: { 'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': 'secret' },
		});
		// This console's own id: the address reaches here.
		fetch.mockResolvedValueOnce(answer(200, mac.controller.state()));
		expect((await mac.controller.address()).reaches).toBe('here');
		// Access asked for a sign-in; nothing answered; something else answered.
		for (const status of [302, 401, 403]) {
			fetch.mockResolvedValueOnce(answer(status, {}));
			expect((await mac.controller.address()).reaches).toBe('sign-in');
		}
		fetch.mockRejectedValueOnce(new Error('offline'));
		expect((await mac.controller.address()).reaches).toBe('nobody');
		fetch.mockResolvedValueOnce(answer(502, brief));
		expect((await mac.controller.address()).reaches).toBe('nobody');
		fetch.mockResolvedValueOnce(answer(200, undefined));
		expect((await mac.controller.address()).reaches).toBe('nobody');
		expect(ADDRESS_TIMEOUT_MS).toBe(5_000);
	});

	it('on its server, asks its own https address, without a service token', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(answer(302, {}));
		vi.stubGlobal('fetch', fetch);
		process.env['CONSOLE_ORIGIN'] = 'https://console.example.org/';
		expect(await open('server').controller.address()).toEqual({
			url: 'https://console.example.org',
			reaches: 'sign-in',
			other: null,
		});
		expect((fetch.mock.calls[0] as [string, RequestInit])[1].headers).toEqual({ accept: 'application/json' });
	});
});
