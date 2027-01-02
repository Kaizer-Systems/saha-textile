import { createHash, createPrivateKey, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	NotFoundException,
	ServiceUnavailableException,
	UnauthorizedException,
} from '@nestjs/common';
import { MOVE_PART_BYTES } from '@saha-textile/release-console-contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { ConsoleMoveController } from './console-move.controller.js';
import { ConsoleMove, movedOutReason } from './console-move.service.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { LockService } from '../lock/lock.service.js';
import type { PublicAddress } from '../server-mode/public-address.js';
import { ServerSettings } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';
import { everything } from '../store/whole.fixture.js';

import type { AgentEnvelope, AgentFrame } from '@saha-textile/release-console-contracts';

const PIN = '135790';
/** A console that knows no public address (these tests never ask it). */
const NO_ADDRESS = { url: () => null } as unknown as PublicAddress;
const NOW = Date.parse('2026-12-06T10:00:00.000Z');
const frameAt = (ms: number, seq: number): AgentFrame => ({
	v: 1,
	server: 'saha-textile-staging',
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
const settings = (fleet = false) =>
	new ServerSettings({
		mode: 'mac',
		access: null,
		infisical: null,
		fleet: fleet ? { url: 'https://console.example.com', accessId: 'id', accessSecret: 's' } : null,
	});

/** One console with its own data folder, unlocked with `pin`. */
function consoleWith(pin = PIN, fleet = false) {
	const dir = mkdtempSync(join(tmpdir(), 'release-console-move-'));
	process.env['CONSOLE_DATA_DIR'] = dir;
	const store = new ConsoleStore();
	const lock = new LockService(store);
	const session = lock.setup(pin);
	const agents = new AgentRegistry(store);
	const move = new ConsoleMove(store, lock, agents, settings(fleet), NO_ADDRESS);
	move.onModuleInit();
	return { dir, store, lock, session, agents, move, controller: new ConsoleMoveController(move) };
}
type Console = ReturnType<typeof consoleWith>;
const opened: Console[] = [];
function open(pin?: string, fleet?: boolean): Console {
	const c = consoleWith(pin, fleet);
	opened.push(c);
	return c;
}
afterEach(() => {
	for (const c of opened.splice(0)) c.store.onModuleDestroy();
	delete process.env['CONSOLE_DATA_DIR'];
});

/** Every part of `from`'s copy, read through its controller, joined. */
async function fetchCopy(from: Console, id: string, parts: number): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for (let n = 0; n < parts; n++) {
		const raw = Object.assign(new PassThrough(), { writeHead: () => undefined });
		const done = new Promise<void>((r) => raw.on('finish', () => r()));
		raw.on('data', (c: Buffer) => chunks.push(c));
		from.controller.part({ headers: {} }, id, String(n), { hijack: () => undefined, raw } as never);
		await done;
	}
	return Buffer.concat(chunks);
}

/** Sends `bytes` to `to` in parts, as the CLI does. */
async function sendCopy(to: Console, bytes: Buffer, force = false, pin = PIN) {
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const started = to.controller.inStart(
		{ headers: { 'x-console-session': to.session } },
		{ pin, bytes: bytes.length, sha256 },
	);
	for (let n = 0; n < started.parts; n++)
		to.controller.inPart(started.id, String(n), {
			data: bytes.subarray(n * MOVE_PART_BYTES, (n + 1) * MOVE_PART_BYTES).toString('base64'),
		});
	return to.controller.inFinish({ headers: { 'x-console-session': to.session } }, started.id, { pin, force });
}
const req = (c: Console) => ({ headers: { 'x-console-session': c.session } });

describe('moving the console between its server and the Mac', () => {
	it('hands everything over but the PIN, and the other console takes the agents from there', async () => {
		const from = open('246810');
		const { privateKey } = from.agents.enrol('staging', 'saha-textile-staging', NOW - 60 * 60_000);
		for (let i = 0; i < 4; i++) from.agents.accept(seal(frameAt(NOW - 120_000 + i * 30_000, i), privateKey), NOW);
		from.store.update((f) => ({ ...f, workspaces: ['/Users/owner/saha-textile'] }));
		expect(from.controller.state()).toMatchObject({ state: 'active', since: null, readsFleetFromServer: false });
		const consoleId = from.controller.state().consoleId;

		const copy = await from.controller.out(req(from), { pin: '246810' });
		expect(copy).toMatchObject({ parts: 1, partBytes: MOVE_PART_BYTES });
		expect(copy.tables['agents']).toBe(1);
		expect(copy.tables['fleet_samples']).toBeGreaterThan(0);
		expect(copy.agents).toEqual({ 'staging/saha-textile-staging': new Date(NOW - 30_000).toISOString() });
		// Handed over: it takes no frame now ("not now", so the agent keeps it), and says so.
		expect(from.controller.state()).toMatchObject({ state: 'moved-out', consoleId });
		expect(() => from.agents.accept(seal(frameAt(NOW, 9), privateKey), NOW)).toThrow(ServiceUnavailableException);
		expect(from.controller.status().copy?.id).toBe(copy.id);
		const bytes = await fetchCopy(from, copy.id, copy.parts);
		expect(bytes.length).toBe(copy.bytes);
		expect(createHash('sha256').update(bytes).digest('hex')).toBe(copy.sha256);

		const to = open();
		const done = await sendCopy(to, bytes);
		expect(done).toMatchObject({ from: consoleId, tables: { agents: 1 } });
		expect(done.before).toMatch(/^before-\d{8}-\d{6}-[0-9a-f]{6}\.db$/);
		// Everything but its own PIN came: the projects' settings, the agents, their history, the audit trail.
		expect(to.store.read().workspaces).toEqual(['/Users/owner/saha-textile']);
		expect(() => to.lock.confirm(to.session, PIN, 'check')).not.toThrow();
		expect(() => to.lock.confirm(to.session, '246810', 'check')).toThrow(ForbiddenException);
		const status = to.controller.status();
		expect(status).toMatchObject({ state: 'active', copy: null, lastIn: { from: consoleId, before: done.before } });
		expect(status.agents).toEqual([
			{ environment: 'staging', server: 'saha-textile-staging', lastAt: new Date(NOW - 30_000).toISOString() },
		]);
		expect(to.controller.state().consoleId).not.toBe(consoleId);
		// The agent's kept frames go on where the copy ends, with the same key.
		expect(to.agents.accept(seal(frameAt(NOW, 4), privateKey), NOW).seq).toBe(4);
		expect(() => to.agents.accept(seal(frameAt(NOW - 30_000, 5), privateKey), NOW)).toThrow('not newer');
		// No agent is called silent while they catch up (10 minutes from bringing the copy in), then as before.
		to.agents.tick(Date.now() + 5 * 60_000);
		const silent = () =>
			(
				to.store.db().prepare("SELECT COUNT(*) AS n FROM alerts WHERE rule = 'agent-silent'").get() as {
					n: number;
				}
			).n;
		expect(silent()).toBe(0);
		const later = Math.max(Date.now(), NOW);
		to.agents.tick(later + 11 * 60_000);
		expect(silent()).toBe(1);
		// The old console notes nothing as silent while it is moved out.
		from.agents.tick(later + 60 * 60_000);
		expect(
			(
				from.store.db().prepare("SELECT COUNT(*) AS n FROM alerts WHERE rule = 'agent-silent'").get() as {
					n: number;
				}
			).n,
		).toBe(0);
		const audit = to.store.auditEntries(null).map((e) => e.action);
		expect(audit).toContain('console-moved-in');
		expect(audit).toContain('console-moved-out');
		// And back again, months later: the first console, moved out all along, takes the second one's copy.
		const back = await to.move.out(to.session, PIN, new Date(NOW + 60_000));
		const returned = await sendCopy(from, await fetchCopy(to, back.id, back.parts), false, '246810');
		expect(returned.from).toBe(to.controller.state().consoleId);
		expect(from.controller.state()).toMatchObject({ state: 'active', consoleId });
		expect(from.agents.held()).toBeNull();
		expect(from.agents.accept(seal(frameAt(NOW + 30_000, 6), privateKey), NOW).seq).toBe(6);
	});

	it('refuses a copy older than what it holds unless told, and undoes the last copy brought in', async () => {
		const from = open();
		const { privateKey } = from.agents.enrol('staging', 'saha-textile-staging', NOW - 60 * 60_000);
		from.agents.accept(seal(frameAt(NOW - 60_000, 1), privateKey), NOW);
		const copy = await from.move.out(from.session, PIN, new Date(NOW));
		const bytes = await fetchCopy(from, copy.id, copy.parts);
		const to = open();
		await sendCopy(to, bytes);
		to.agents.accept(seal(frameAt(NOW, 2), privateKey), NOW);
		// The same copy again would lose the newer frame: refused, then taken when told.
		await expect(sendCopy(to, bytes)).rejects.toThrow(
			'This console holds newer figures than the copy for staging/saha-textile-staging (here 2026-12-06 15:30 India time, in the copy 2026-12-06 15:29 India time)',
		);
		const forced = await sendCopy(to, bytes, true);
		expect(to.controller.status().agents[0]?.lastAt).toBe(new Date(NOW - 60_000).toISOString());
		// Undo puts back what was there before (the newer frame), keeping one saved state.
		const undone = to.controller.undo(req(to), { pin: PIN });
		expect(undone.from).toBeNull();
		expect(to.controller.status().agents[0]?.lastAt).toBe(new Date(NOW).toISOString());
		expect(to.controller.status().lastIn?.before).toBe(forced.before);
		expect(readdirSync(join(to.dir, 'move')).filter((n) => n.startsWith('before-'))).toEqual([undone.before]);
	});

	it('calls a move off: the console takes the agents again and its copy goes', async () => {
		const from = open();
		expect(() => from.controller.takeBack(req(from), { pin: PIN })).toThrow(ConflictException);
		const first = await from.move.out(from.session, PIN, new Date(NOW));
		// A second copy replaces the first and keeps the time it moved out.
		const second = await from.move.out(from.session, PIN, new Date(NOW + 60_000));
		expect(existsSync(join(from.dir, 'move', `${first.id}.db.gz`))).toBe(false);
		expect(from.controller.state().since).toBe(new Date(NOW).toISOString());
		expect(() => from.move.part(first.id, 0)).toThrow(NotFoundException);
		expect(() => from.move.part(second.id, 1)).toThrow('The copy has 1 parts.');
		expect(from.agents.held()).toBe(movedOutReason(new Date(NOW).toISOString()));
		// A restart keeps it moved out, and clears any half-sent upload.
		writeFileSync(join(from.dir, 'move', 'in-left-over.db.gz'), 'x');
		const again = new ConsoleMove(from.store, from.lock, new AgentRegistry(from.store), settings(true), NO_ADDRESS);
		again.onModuleInit();
		expect(existsSync(join(from.dir, 'move', 'in-left-over.db.gz'))).toBe(false);
		expect(again.brief()).toMatchObject({ state: 'moved-out', readsFleetFromServer: true });
		const back = from.controller.takeBack(req(from), { pin: PIN });
		expect(back.state).toBe('active');
		expect(from.agents.held()).toBeNull();
		expect(existsSync(join(from.dir, 'move', `${second.id}.db.gz`))).toBe(false);
		expect(from.store.auditEntries(null)[0]?.action).toBe('console-taken-back');
	});

	it('takes the agents again when a copy cannot be made, as it was before', async () => {
		const c = open();
		chmodSync(join(c.dir, 'move'), 0o500);
		try {
			await expect(c.move.out(c.session, PIN)).rejects.toThrow();
			expect(c.controller.state().state).toBe('active');
			expect(c.agents.held()).toBeNull();
			chmodSync(join(c.dir, 'move'), 0o700);
			await c.move.out(c.session, PIN, new Date(NOW));
			chmodSync(join(c.dir, 'move'), 0o500);
			await expect(c.move.out(c.session, PIN)).rejects.toThrow();
			// Moved out before, moved out after, with the copy made before still there to fetch.
			expect(c.controller.state()).toMatchObject({ state: 'moved-out', since: new Date(NOW).toISOString() });
			expect(c.controller.status().copy).not.toBeNull();
			expect(c.agents.held()).not.toBeNull();
		} finally {
			chmodSync(join(c.dir, 'move'), 0o700);
		}
	});

	it('brings a copy in whole with its record, or leaves this console and its Undo as they were', async () => {
		const from = open();
		const bytesOf = async (word: string, at: number) => {
			from.store.update((f) => ({ ...f, workspaces: [word] }));
			const copy = await from.move.out(from.session, PIN, new Date(at));
			return fetchCopy(from, copy.id, copy.parts);
		};
		const first = await bytesOf('/first', NOW);
		const second = await bytesOf('/second', NOW + 60_000);
		const to = open();
		to.store.update((f) => ({ ...f, workspaces: ['/mine'] }));
		await sendCopy(to, first);
		const saved = () => readdirSync(join(to.dir, 'move'));
		const [was, files] = [everything(to.store), saved()];
		expect(files).toHaveLength(1);
		// Its very last row fails, the audit line: nothing of the copy has come in, and nothing is saved over.
		const db = to.store.db();
		db.exec(`CREATE TEMP TRIGGER full BEFORE INSERT ON main.audit WHEN NEW.action IN ('console-moved-in', 'console-move-undone')
			BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`);
		await expect(sendCopy(to, second)).rejects.toThrow('the disk is full');
		expect(everything(to.store)).toEqual(was);
		expect(saved()).toEqual(files);
		expect(to.store.read().workspaces).toEqual(['/first']);
		// Undo that fails keeps what it would have put back; then it puts back what was here before the first copy.
		expect(() => to.move.undo(to.session, PIN)).toThrow('the disk is full');
		expect(saved()).toEqual(files);
		db.exec('DROP TRIGGER temp.full');
		to.move.undo(to.session, PIN);
		expect(to.store.read().workspaces).toEqual(['/mine']);
	});

	it('moves out and takes back in one step each, and clears a copy that was never handed over', async () => {
		const c = open();
		const db = c.store.db();
		const full = (action: string) =>
			db.exec(`DROP TRIGGER IF EXISTS temp.full; CREATE TEMP TRIGGER full BEFORE INSERT ON main.audit
				WHEN NEW.action = '${action}' BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`);
		full('console-moved-out');
		await expect(c.move.out(c.session, PIN)).rejects.toThrow('the disk is full');
		expect(c.controller.state().state).toBe('active');
		expect(c.agents.held()).toBeNull();
		full('console-taken-back');
		const copy = await c.move.out(c.session, PIN);
		expect(() => c.move.takeBack(c.session, PIN)).toThrow('the disk is full');
		expect(c.controller.state().state).toBe('moved-out');
		expect(c.agents.held()).not.toBeNull();
		const own = `${copy.id}.db.gz`;
		writeFileSync(join(c.dir, 'move', 'copy-20261206-100000-abc123.db.gz'), 'x');
		new ConsoleMove(c.store, c.lock, new AgentRegistry(c.store), settings(), NO_ADDRESS).onModuleInit();
		expect(readdirSync(join(c.dir, 'move'))).toEqual([own]);
	});

	it('brings in only a whole copy, sent in order, of the right size and hash', async () => {
		const from = open();
		const copy = await from.move.out(from.session, PIN);
		const bytes = await fetchCopy(from, copy.id, copy.parts);
		const to = open();
		const sha = createHash('sha256').update(bytes).digest('hex');
		expect(() => to.move.inPart('in-none-here', 0, bytes)).toThrow(NotFoundException);
		await expect(to.move.inFinish(to.session, PIN, 'in-none-here', false)).rejects.toThrow(NotFoundException);
		const big = to.move.inStart(to.session, PIN, MOVE_PART_BYTES + 10, sha);
		expect(big.parts).toBe(2);
		expect(() => to.move.inPart(big.id, 1, Buffer.alloc(10))).toThrow('Part 0 comes next.');
		expect(() => to.move.inPart(big.id, 0, Buffer.alloc(10))).toThrow(`Part 0 must be ${MOVE_PART_BYTES} bytes.`);
		await expect(to.move.inFinish(to.session, PIN, big.id, false)).rejects.toThrow('Part 0 has not come yet.');
		// A new upload drops the one before.
		const wrong = to.move.inStart(to.session, PIN, bytes.length, 'f'.repeat(64));
		expect(() => to.move.inPart(big.id, 0, bytes)).toThrow(NotFoundException);
		to.move.inPart(wrong.id, 0, bytes);
		await expect(to.move.inFinish(to.session, PIN, wrong.id, false)).rejects.toThrow('did not arrive whole');
		// The upload is gone once finished, whatever the outcome.
		expect(() => to.move.inPart(wrong.id, 1, bytes)).toThrow(NotFoundException);
		const notGzip = Buffer.from('not a copy');
		await expect(sendCopy(to, notGzip)).rejects.toThrow('The copy is not a compressed console copy.');
		await expect(sendCopy(to, gzipSync(Buffer.from('not a database')))).rejects.toThrow(BadRequestException);
		expect(() => to.move.undo(to.session, PIN)).toThrow(NotFoundException);
		expect(readdirSync(join(to.dir, 'move'))).toEqual([]);
	});

	it('brings in a copy of a console never set up: this console keeps its own settings', async () => {
		const from = open();
		from.store.db().prepare('DELETE FROM state').run();
		const copy = await from.move.out(from.session, PIN);
		const to = open();
		to.store.update((f) => ({ ...f, workspaces: ['/mine'] }));
		await sendCopy(to, await fetchCopy(from, copy.id, copy.parts));
		expect(to.store.read().workspaces).toEqual(['/mine']);
	});

	it('cuts a part short when its file cannot be read', async () => {
		const raw = Object.assign(new PassThrough(), { writeHead: () => undefined });
		const closed = new Promise<void>((r) => raw.on('close', () => r()));
		const controller = new ConsoleMoveController({
			part: () => ({ path: join(tmpdir(), 'no-such-copy.db.gz'), start: 0, end: 9 }),
		} as never);
		controller.part({ headers: {} }, 'copy-12345678', '0', { hijack: () => undefined, raw } as never);
		await closed;
		expect(raw.destroyed).toBe(true);
		expect(() => controller.part({ headers: {} }, '../x', '0', { hijack: () => undefined, raw } as never)).toThrow(
			BadRequestException,
		);
	});

	it('asks for the PIN at every step', async () => {
		const c = open();
		await expect(c.move.out(c.session, '000000')).rejects.toThrow(ForbiddenException);
		expect(() => c.move.inStart(undefined, PIN, 1, 'a'.repeat(64))).toThrow(UnauthorizedException);
		expect(readFileSync(join(c.dir, 'console.db')).length).toBeGreaterThan(0);
	});
});
