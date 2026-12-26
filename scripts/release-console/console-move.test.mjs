import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

import { MoveError, askId, askPin, consoleAt, main, moveIn, moveOut, parseArgs, tunnelHint } from './console-move.mjs';

const SERVER = 'https://console.example.com';
const MAC = 'http://127.0.0.1:4407';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** Two consoles in memory, answering as the console API does (parts of 4 bytes). */
function consoles({ copy = Buffer.from('the console database, compressed'), named = true } = {}) {
	const seen = [];
	const got = { bytes: Buffer.alloc(0), finished: null };
	const sha = createHash('sha256').update(copy).digest('hex');
	const state = { [SERVER]: 'active', [MAC]: 'moved-out' };
	const fetchImpl = async (url, init) => {
		const { origin, pathname } = new URL(url);
		const body = init.body ? JSON.parse(init.body) : undefined;
		seen.push({ origin, path: pathname, method: init.method, headers: init.headers, body });
		if (pathname === '/api/lock/status') return json({ pinSet: true, named });
		if (pathname === '/api/lock/find')
			return body.id === 'asha'
				? json({ account: { id: `asha-${origin}`, name: 'Asha Roy' } })
				: json({ message: 'No account uses that email or login ID. Check it and try again.' }, 404);
		if (pathname === '/api/lock/unlock')
			return body.pin === '135790' && body.account === (named ? `asha-${origin}` : undefined)
				? json({ session: `s-${origin}` })
				: json({ message: 'Wrong PIN or password.' }, 401);
		if (pathname === '/api/console/move/state')
			return json({ consoleId: origin, state: state[origin], since: '2026-12-06T09:30:00.000Z' });
		if (init.headers['x-console-session'] !== `s-${origin}`)
			return json({ message: 'The console is locked.' }, 401);
		if (pathname === '/api/console/move/out') {
			state[origin] = 'moved-out';
			return json({
				id: 'copy-1',
				bytes: copy.length,
				sha256: sha,
				parts: Math.ceil(copy.length / 4),
				partBytes: 4,
			});
		}
		const part = /^\/api\/console\/move\/out\/copy-1\/(\d+)$/.exec(pathname);
		if (part) return new Response(copy.subarray(Number(part[1]) * 4, Number(part[1]) * 4 + 4));
		if (pathname === '/api/console/move/in')
			return json({ id: 'in-1', parts: Math.ceil(body.bytes / 4), partBytes: 4 });
		if (/^\/api\/console\/move\/in\/in-1\/\d+$/.test(pathname)) {
			got.bytes = Buffer.concat([got.bytes, Buffer.from(body.data, 'base64')]);
			return json({ received: 1 });
		}
		if (pathname === '/api/console/move/in/in-1/finish') {
			got.finished = body;
			state[origin] = 'active';
			return json({ from: 'server', tables: { agents: 2, fleet_samples: 40 }, before: 'before-1.db' });
		}
		if (pathname === '/api/console/move/take-back') return json({ consoleId: origin, state: 'active' });
		if (pathname === '/api/console/move/undo') return json({ from: null, tables: {}, before: 'before-2.db' });
		return json({ message: 'Not found' }, 404);
	};
	return { fetchImpl, seen, got, copy, sha };
}
const home = () => mkdtempSync(join(tmpdir(), 'console-move-home-'));

test('reaches a console only at an https address or this Mac, through Access when a token is set', async () => {
	assert.throws(() => consoleAt('http://console.example.com'), MoveError);
	assert.throws(() => consoleAt('ftp://x'), /not a console address/);
	const c = consoles();
	const env = { CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: 'secret' };
	await consoleAt(`${SERVER}/`, { fetchImpl: c.fetchImpl, env }).call('/api/console/move/state');
	await consoleAt('http://localhost:4400', { fetchImpl: c.fetchImpl, env }).call('/api/console/move/state');
	assert.equal(c.seen[0].headers['CF-Access-Client-Id'], 'id');
	assert.equal(c.seen[1].headers['CF-Access-Client-Id'], undefined);
	const answers = (res) =>
		consoleAt(SERVER, {
			fetchImpl: async () => {
				if (res instanceof Error) throw res;
				return res;
			},
		});
	await assert.rejects(answers(new Error('offline')).call('/x'), /not answering/);
	await assert.rejects(answers(new Response('', { status: 302 })).call('/x'), /Access asked for a sign-in/);
	await assert.rejects(answers(json({ message: 'Locked.' }, 403)).call('/x'), /answered 403: Locked\.$/);
	await assert.rejects(answers(new Response('oops', { status: 502 })).call('/x'), /answered 502\.$/);
	await assert.rejects(answers(json({ nope: 1 })).unlock({ pin: '135790' }), /gave no session/);
});

test('moves the data across: the copy fetched in parts, saved 0600, checked, sent in parts and brought in', async () => {
	const c = consoles();
	const lines = [];
	const dir = home();
	try {
		await main(['--from', SERVER, '--to', MAC, '--force'], {
			fetchImpl: c.fetchImpl,
			home: dir,
			id: async () => 'asha',
			pin: async () => '135790',
			say: (l) => lines.push(l),
		});
		const saved = join(dir, '.release-console', 'moves', 'copy-1.db.gz');
		assert.deepEqual(readFileSync(saved), c.copy);
		assert.equal(statSync(saved).mode & 0o777, 0o600);
		assert.deepEqual(c.got.bytes, c.copy);
		assert.deepEqual(c.got.finished, { pin: '135790', force: true });
		assert.match(lines[0], /handed its data over: copy copy-1/);
		assert.match(lines.at(-2), /brought the copy in \(42 rows\)/);
		assert.match(lines.at(-1), /pnpm console:tunnel start/);
		// The PIN only ever travels in the body, never in an address.
		assert.ok(c.seen.every((s) => !s.path.includes('135790')));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('out, in, take-back, undo and status, one console at a time', async () => {
	const c = consoles();
	const lines = [];
	const dir = home();
	const deps = {
		fetchImpl: c.fetchImpl,
		home: dir,
		id: async () => 'asha',
		pin: async () => '135790',
		say: (l) => lines.push(l),
	};
	try {
		const file = join(dir, 'copy.db.gz');
		await main(['out', '--console', SERVER, '--file', file], deps);
		assert.deepEqual(readFileSync(file), c.copy);
		await main(['in', '--file', file, '--console', SERVER], deps);
		assert.deepEqual(c.got.finished, { pin: '135790', force: false });
		assert.match(lines.at(-1), /Deploy tools workflow \(action start\)/);
		await main(['take-back', '--console', SERVER], deps);
		assert.match(lines.at(-1), /takes the agents' frames again/);
		await main(['undo', '--console', SERVER], deps);
		assert.match(lines.at(-1), /before-2\.db/);
		await main(['status', '--console', MAC], deps);
		assert.match(lines.at(-1), /handed its data over \(2026-12-06T09:30:00\.000Z\)/);
		await main(['--console', SERVER], deps);
		assert.match(lines.at(-1), /takes the agents’ frames/);
		await assert.rejects(main(['in'], deps), /--file <path>/);
		await assert.rejects(main(['--from', SERVER], deps), /--from <url> --to <url>/);
		await assert.rejects(main(['open'], deps), /Use: pnpm console:move/);
		await assert.rejects(main(['out', '--console', SERVER], { ...deps, pin: async () => '000000' }), /Wrong PIN/);
		await assert.rejects(
			main(['out', '--console', SERVER], { ...deps, id: async () => 'asah' }),
			/No account uses/,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('asks only for the PIN on a console without named accounts', async () => {
	const c = consoles({ named: false });
	const lines = [];
	await main(['take-back', '--console', MAC], {
		fetchImpl: c.fetchImpl,
		id: async () => assert.fail('no ID is asked'),
		pin: async () => '135790',
		say: (l) => lines.push(l),
	});
	assert.match(lines.at(-1), /takes the agents' frames again/);
	assert.ok(c.seen.every((s) => s.path !== '/api/lock/find'));
});

test('refuses a copy that did not arrive whole', async () => {
	const c = consoles();
	const dir = home();
	try {
		const broken = {
			url: SERVER,
			unlock: async () => undefined,
			call: async (path) =>
				path.endsWith('/out') ? { id: 'copy-1', bytes: 10, sha256: 'x', parts: 1 } : Buffer.from('short'),
		};
		await assert.rejects(
			moveOut(broken, { pin: '135790' }, { home: dir, say: () => undefined }),
			/did not arrive whole \(5 of 10/,
		);
		writeFileSync(join(dir, 'empty.db.gz'), '');
		const to = consoleAt(MAC, { fetchImpl: c.fetchImpl });
		const done = await moveIn(to, { id: 'asha', pin: '135790' }, join(dir, 'empty.db.gz'), {
			say: () => undefined,
		});
		assert.equal(done.before, 'before-1.db');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('reads flags, and asks for the login ID, and the PIN without showing it', async () => {
	assert.deepEqual(parseArgs(['in', '--file', 'a', '--force']), { flags: { file: 'a', force: true }, words: ['in'] });
	assert.throws(() => parseArgs(['--file']), /--file needs a value/);
	assert.throws(() => parseArgs(['--file', '--force']), /--file needs a value/);
	assert.match(tunnelHint(SERVER), /action start/);
	assert.match(tunnelHint(MAC), /console:tunnel start/);
	const input = new PassThrough();
	const output = new PassThrough();
	let shown = '';
	output.on('data', (d) => (shown += String(d)));
	const who = askId(MAC, { input, output });
	input.write(' asha \n');
	assert.equal(await who, 'asha');
	assert.match(shown, /Email or login ID for the console at http:\/\/127\.0\.0\.1:4407: /);
	const asked = askPin(MAC, { input, output });
	input.write('135790\n');
	assert.equal(await asked, '135790');
	assert.match(shown, /PIN for the console at http:\/\/127\.0\.0\.1:4407: /);
	assert.doesNotMatch(shown, /135790/);
});
