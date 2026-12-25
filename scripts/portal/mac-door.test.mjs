import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { builtModule } from '../../apps/portal-answers/build.mjs';
import {
	PROGRAM,
	askDoor,
	assertLoopbackHost,
	formatPortalOrigin,
	isPage,
	passOn,
	programKeeper,
} from './mac-door.mjs';

const listen = (server) =>
	new Promise((done) =>
		server.listen(0, '127.0.0.1', () => done(new URL(`http://127.0.0.1:${server.address().port}`))),
	);
const close = (server) => new Promise((done) => (server.closeAllConnections(), server.close(done)));

test('this Mac only', () => {
	for (const host of ['127.0.0.1', 'localhost', '::1']) assertLoopbackHost(host);
	for (const host of ['0.0.0.0', '192.168.1.4', 'docs.sahatextile.com'])
		assert.throws(() => assertLoopbackHost(host), /Refusing non-loopback host/);
	assert.equal(formatPortalOrigin('127.0.0.1', 3457), 'http://127.0.0.1:3457');
	assert.equal(formatPortalOrigin('::1', 3457), 'http://[::1]:3457');
	assert.throws(() => formatPortalOrigin('0.0.0.0', 1), /local-only/);
});

test('a page is told from a file', () => {
	assert.equal(isPage({ 'sec-fetch-dest': 'document', accept: '*/*' }), true);
	assert.equal(isPage({ 'sec-fetch-dest': 'iframe' }), true);
	assert.equal(isPage({ 'sec-fetch-dest': 'script', accept: 'text/html' }), false);
	assert.equal(isPage({ accept: 'text/html,application/xhtml+xml' }), true);
	assert.equal(isPage({ accept: '*/*' }), false);
	assert.equal(isPage({}), false);
});

test('the addresses the program answers itself, and no others', () => {
	for (const name of ['who', 'find', 'enter', 'alive', 'lock', 'machine']) assert.match(`/__portal/${name}`, PROGRAM);
	for (const path of ['/__portal/check', '/__portal/login', '/__portal/events', '/__portal/who/x', '/who'])
		assert.doesNotMatch(path, PROGRAM);
});

test('a person signs in through the Mac’s portal, and the real program answers for each request', async () => {
	const { start } = await builtModule('main.js');
	const { hashPin, packLogins } = await builtModule('logins.js');
	const { readSettings } = await builtModule('settings.js');
	const folder = mkdtempSync(join(tmpdir(), 'mac-door-'));
	const login = (id, role) => ({ id, email: `${id}@example.test`, name: id, role, pin: hashPin('204816') });
	const settings = readSettings({
		PORTAL_ANSWERS_DATA_DIR: folder,
		PORTAL_ANSWERS_QUESTIONS: join(folder, 'none.json'),
		PORTAL_ANSWERS_ALLOW_LOCAL: '1',
		PORTAL_LOGINS: packLogins([login('dev', 'developer'), login('ca', 'ca')]),
	});
	const running = await start({ ...settings, port: 0 }, { log: () => {} });
	const program = new URL(`http://127.0.0.1:${running.server.address().port}`);
	const portal = createServer((request, response) => {
		if (PROGRAM.test(request.url)) return passOn(program, request, response);
		return void askDoor(program, request).then((verdict) => response.writeHead(verdict || 503).end());
	});
	const { origin } = await listen(portal);
	try {
		const statusOf = async (path, cookie) =>
			(await fetch(origin + path, { headers: cookie ? { cookie } : {} })).status;
		const enter = async (id, headers = {}) =>
			fetch(`${origin}/__portal/enter`, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-portal-request': 'identity-loom',
					origin,
					...headers,
				},
				body: JSON.stringify({ id, pin: '204816' }),
			});
		assert.equal(await statusOf('/docs'), 401);
		assert.equal((await enter('dev', { origin: 'http://elsewhere.test' })).status, 403);
		// A header only Cloudflare may send does not pass.
		const entered = await enter('dev', { 'cf-connecting-ip': '203.0.113.9' });
		assert.equal(entered.status, 200);
		const cookie = entered.headers.getSetCookie()[0].split(';', 1)[0];
		assert.equal(await statusOf('/docs?a=1', cookie), 204);
		const ca = (await enter('ca')).headers.getSetCookie()[0].split(';', 1)[0];
		assert.equal(await statusOf('/docs', ca), 403);
		assert.equal(await statusOf('/engineering-live-context/questions-for-our-ca', ca), 204);
	} finally {
		await close(portal);
		await running.stop();
		rmSync(folder, { recursive: true, force: true });
	}
});

test('a program that does not answer keeps the portal closed', async () => {
	const gone = createServer();
	const program = await listen(gone);
	await close(gone);
	assert.equal(await askDoor(program, { headers: { host: 'x' }, url: '/' }), 0);
	const portal = createServer((request, response) => passOn(program, request, response));
	const { origin } = await listen(portal);
	try {
		const answer = await fetch(`${origin}/__portal/who`);
		assert.equal(answer.status, 502);
		assert.equal((await answer.json()).error, 'answers_unreachable');
	} finally {
		await close(portal);
	}
	// It ends in the middle of an answer: the answer ends too.
	const breaking = createServer((request, response) => {
		response.writeHead(200, { 'content-length': '10' });
		response.write('half', () => response.destroy());
	});
	const half = await listen(breaking);
	const cut = createServer((request, response) => passOn(half, request, response));
	const where = await listen(cut);
	try {
		await assert.rejects(fetch(where.origin).then((answer) => answer.text()));
	} finally {
		await close(cut);
		await close(breaking);
	}
});

test('starts the program when nobody else runs it, and again when it ended', async (t) => {
	const gone = createServer();
	const program = await listen(gone);
	t.after(() => gone.close());
	const heard = [];
	const started = [];
	let clock = 0;
	const keeper = programKeeper({
		root: '/repo',
		program,
		log: (line) => heard.push(line),
		now: () => clock,
		start: (command, args, options) => {
			const child = Object.assign(new EventEmitter(), { kill: (signal) => started.push(signal) });
			started.push(child);
			assert.deepEqual(
				[command, args, options.cwd],
				[process.execPath, ['/repo/apps/portal-answers/mac.mjs'], '/repo'],
			);
			assert.equal(options.env.PORTAL_ANSWERS_PORT, program.port);
			return child;
		},
	});
	gone.on('request', (request, response) => response.writeHead(401).end());
	await keeper.ensure();
	assert.equal(started.length, 0, 'pnpm portal:answers runs it already');
	keeper.stop();
	await close(gone);
	await keeper.ensure();
	assert.equal(started.length, 0, 'asked a moment ago');
	clock += 10_000;
	await keeper.ensure();
	assert.equal(started.length, 1);
	clock += 10_000;
	await keeper.ensure();
	assert.equal(started.length, 1, 'it runs');
	started[0].emit('error', new Error('ENOENT'));
	started[0].emit('exit', 1);
	await keeper.ensure();
	assert.equal(started.length, 2);
	keeper.stop();
	assert.equal(started[2], 'SIGTERM');
	assert.deepEqual(heard, [
		"starting the portal's own program (apps/portal-answers)",
		"the portal's own program did not start: ENOENT",
		"the portal's own program ended; the portal is closed until it runs again",
		"starting the portal's own program (apps/portal-answers)",
	]);
});
