import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentRegistry } from './agent-registry.js';
import { AgentsController } from './agents.controller.js';
import { OFFERS_WAITING, PinOffers } from './pin-offers.js';
import { ConsoleStore } from '../store/console-store.js';
import { type Press, everything, rowsOf } from '../store/whole.fixture.js';

import type { AgentEnvelope, AgentFrame } from '@saha-textile/release-console-contracts';

/** The servers' agents: a frame, a key and an offered key, each kept whole or not at all. */
const GB = 1024 ** 3;
const T0 = Date.parse('2026-12-05T10:00:00.000Z');

const frameAt = (ms: number, over: Partial<AgentFrame> = {}, host: Partial<AgentFrame['host']> = {}): AgentFrame => ({
	v: 1,
	server: 'app-1',
	environment: 'staging',
	at: new Date(ms).toISOString(),
	seq: 0,
	host: {
		cores: [10],
		cpu: 20,
		memTotal: 4 * GB,
		memUsed: 2 * GB,
		diskTotal: 100 * GB,
		diskUsed: 40 * GB,
		netRx: 5000,
		netTx: 6000,
		load1: 0.4,
		uptimeS: 100,
		...host,
	},
	containers: [],
	links: [],
	...over,
});
const FULL = { diskUsed: 96 * GB };
const seal = (frame: AgentFrame, privateKey: string): AgentEnvelope => {
	const text = JSON.stringify(frame);
	const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
	return { frame: text, sig: sign(null, Buffer.from(text), key).toString('base64') };
};

/** A console that knows app-1 of staging, which has sent one frame. */
function setUp() {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-agents-whole-'));
	const store = new ConsoleStore();
	const agents = new AgentRegistry(store);
	const { privateKey } = agents.enrol('staging', 'app-1', T0);
	agents.accept(seal(frameAt(T0), privateKey), T0);
	const send = (ms: number, over: Partial<AgentFrame> = {}, host: Partial<AgentFrame['host']> = {}) =>
		agents.accept(seal(frameAt(T0 + ms, over, host), privateKey), T0 + ms);
	const repo = { name: 'saha-textile', environments: [{ name: 'staging' }], secrets: [] };
	const offers = new PinOffers(agents, store, { repository: () => ({ repo }) } as never);
	const remote = { enabled: () => false };
	const c = new AgentsController(
		agents,
		{ confirm: vi.fn() } as never,
		store,
		{} as never,
		{} as never,
		remote as never,
	);
	return { store, agents, send, offers, c };
}
type Agents = ReturnType<typeof setUp>;
const req = { headers: {} };
const publicKey = () =>
	generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const offer = (server = 'web-1') => ({
	projectId: 'saha-textile',
	repositoryId: 'saha-textile',
	environment: 'staging',
	server,
	publicKey: publicKey(),
	madeOn: 'MacBook Pro',
	savedIn: `/servers/${server}/AGENT_KEY`,
});

afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
});

const PRESSES: [string, (t: Agents) => () => unknown][] = [
	['a frame that starts a new 30 seconds and finds the disk full', (t) => () => t.send(30_000, { seq: 1 }, FULL)],
	['a frame that starts a new hour', (t) => () => t.send(3_600_000, { seq: 1 }, FULL)],
	[
		'an agent linked, its key shown once',
		(t) => () => t.c.enrol(req, { environment: 'staging', server: 'web-1', pin: '135790', keyTo: 'show' }),
	],
	[
		'an agent revoked while its disk is full',
		(t) => {
			t.send(2000, { seq: 1 }, FULL);
			return () => t.c.revoke(req, { environment: 'staging', server: 'app-1', pin: '135790' });
		},
	],
	[
		'a key offered while as many wait as may',
		(t) => {
			for (let i = 0; i < OFFERS_WAITING; i += 1) t.offers.make(offer(`web-${i}`), T0);
			return () => t.offers.make(offer(), T0);
		},
	],
	[
		'an offered key pinned',
		(t) => {
			const { id } = t.offers.make(offer(), T0);
			return () => t.offers.pin(id, T0);
		},
	],
	[
		'two servers gone silent',
		(t) => {
			const other = t.agents.enrol('staging', 'web-1', T0);
			t.agents.accept(seal(frameAt(T0, { server: 'web-1' }), other.privateKey), T0);
			return () => t.agents.tick(T0 + 3_600_000);
		},
	],
];

describe('the servers’ agents: a console stopped in the middle', () => {
	it.each(PRESSES)('keeps all of it or nothing: %s', async (_, ready) => {
		const press = (): Press => {
			const t = setUp();
			return { store: t.store, run: ready(t) };
		};
		expect(await rowsOf(press)).toBeGreaterThan(1);
	});

	it('takes a frame it could not save when the agent sends it again, and then has the same as if it never failed', () => {
		const [failed, well] = [setUp(), setUp()];
		const db = failed.store.db();
		db.exec(
			"CREATE TEMP TRIGGER full BEFORE INSERT ON main.alerts BEGIN SELECT RAISE(ABORT, 'the disk is full'); END",
		);
		expect(() => failed.send(30_000, { seq: 1 }, FULL)).toThrow('the disk is full');
		db.exec('DROP TRIGGER temp.full');
		for (const t of [failed, well]) expect(t.send(30_000, { seq: 1 }, FULL)).toMatchObject({ seq: 1 });
		for (const t of [failed, well]) t.send(60_000, { seq: 2 });
		// Each console made its agent a key of its own; all the rest is the same.
		const kept = (t: Agents) => ({ ...everything(t.store), agents: [] });
		expect(kept(failed)).toEqual(kept(well));
		const points = (t: Agents) => t.agents.history('staging', 'app-1', undefined, ['disk_used'], 10, T0 + 60_000);
		expect(points(failed)).toEqual(points(well));
		for (const t of [failed, well]) t.store.onModuleDestroy();
	});

	it('leaves an offered key waiting when pinning it could not be saved', () => {
		const t = setUp();
		const { id } = t.offers.make(offer(), T0);
		const db = t.store.db();
		db.exec(
			"CREATE TEMP TRIGGER full BEFORE INSERT ON main.audit BEGIN SELECT RAISE(ABORT, 'the disk is full'); END",
		);
		expect(() => t.offers.pin(id, T0)).toThrow('the disk is full');
		expect(() => t.offers.refuse(id, T0)).toThrow('the disk is full');
		expect(t.offers.state(id, T0)).toBe('waiting');
		db.exec('DROP TRIGGER temp.full');
		t.offers.pin(id, T0);
		expect(t.offers.state(id, T0)).toBe('pinned');
	});
});
