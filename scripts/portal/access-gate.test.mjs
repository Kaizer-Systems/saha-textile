import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { loadAccessConfig } from './access-config.mjs';
import {
	argsOf,
	checkProbes,
	connect,
	describe,
	fingerprintOf,
	fromPortal,
	isAccessSignIn,
	isPortalSignIn,
	main,
	ORIGIN_HEADER,
	read,
	runGate,
} from './access-gate.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'access-gate.mjs');
const ID = 'link-check.access';
const SECRET = 'link-check-secret';
const SESSION = '__Host-st_portal_session=ten-minutes';
const TOKEN_ENV = { PORTAL_LINK_CHECK_CLIENT_ID: ID, PORTAL_LINK_CHECK_CLIENT_SECRET: SECRET };
const LOGIN = 'https://saha-textile.cloudflareaccess.com/cdn-cgi/access/login/docs.sahatextile.com?kid=aud';

const PAGE =
	'<html><head><meta name="robots" content="noindex, nofollow"></head><body>The Saha Textile developer portal home, with a long enough body to fingerprint.</body></html>';
const FILES = {
	'/': PAGE,
	'/docs/deep': PAGE.replace('home', 'deep page'),
	'/assets/js/main.js': 'window.globalData={"portal-search-plugin":{"index":[{"title":"Release Console"}]}};',
	'/api/openapi.json': '{"openapi":"3.1.0","info":{"title":"Saha Textile API — the whole contract"}}',
};
const PROBES = [
	{ name: 'home page', path: '/', page: true },
	{ name: 'deep page', path: '/docs/deep', page: true },
	{ name: 'search index', path: '/assets/js/main.js' },
	{ name: 'OpenAPI document', path: '/api/openapi.json' },
	{ name: 'guides index', path: '/guides/index.json', optional: true },
];

/** Starts an HTTP server; resolves to its origin and a closer. */
async function serve(handler) {
	const server = createServer(handler);
	await new Promise((done) => server.listen(0, '127.0.0.1', done));
	const { port } = server.address();
	return { origin: `http://127.0.0.1:${port}`, port, close: () => new Promise((done) => server.close(done)) };
}

/**
 * The portal's own server: every answer marked, noindex everywhere, and its own sign-in in front of every file (as
 * docker/developer-portal/nginx). `open`: this request carries the ten minutes /__portal/machine gave.
 */
function portalAnswer(path, { robots = true, files = FILES, open = true } = {}) {
	const headers = { [ORIGIN_HEADER]: 'origin' };
	if (robots) headers['x-robots-tag'] = 'noindex, nofollow, noarchive';
	if (path === '/__portal/machine')
		return { status: 200, headers: { ...headers, 'set-cookie': `${SESSION}; Path=/; HttpOnly` }, body: '{}' };
	// The program behind it: this check is no person.
	if (path === '/live/state') return { status: 401, headers, body: '{"error":"signed_out"}' };
	if (!open)
		return path.endsWith('.js')
			? { status: 401, headers, body: 'Sign in to the portal first.' }
			: { status: 303, headers: { ...headers, location: `/__portal/login?next=${path}` }, body: '' };
	if (path === '/portal-probes.json') return { status: 200, headers, body: JSON.stringify(PROBES) };
	if (path in files) return { status: 200, headers, body: files[path] };
	return { status: 404, headers, body: 'Not found' };
}

/**
 * A stand-in for Cloudflare in front of the portal. `rules(request)` may answer first (to model a broken setup);
 * otherwise: the right service token reaches the portal, another token gets 403, nobody else gets the sign-in.
 */
function edge(rules = () => null, portal = portalAnswer) {
	return (request, response) => {
		const path = new URL(request.url, 'http://x').pathname;
		const id = request.headers['cf-access-client-id'];
		const answer =
			rules(request, path) ??
			(id === ID && request.headers['cf-access-client-secret'] === SECRET
				? portal(path, { open: request.headers.cookie === SESSION })
				: id
					? { status: 403, headers: {}, body: 'Forbidden' }
					: { status: 302, headers: { location: LOGIN }, body: '' });
		response.writeHead(answer.status, answer.headers);
		response.end(answer.body);
	};
}

function configWith(change = () => {}) {
	const config = loadAccessConfig();
	config.releaseGate = { otherHosts: ['console.example.test'], originPorts: [22, 8081] };
	change(config);
	return config;
}

/** fetch, with the other hosts sent to `consoleOrigin`; nothing in these tests reaches the internet. */
function routed(consoleOrigin) {
	return async (url, init) => {
		const local = url.replace(/^https:\/\/console\.(example\.test|sahatextile\.com)/, consoleOrigin);
		if (local.startsWith('https://')) throw new TypeError('fetch failed');
		return fetch(local, init);
	};
}

const closed = async () => 'refused';

test('the whole gate passes against a portal behind Access done right', async () => {
	const portal = await serve(edge());
	const consoleEdge = await serve(edge(() => ({ status: 302, headers: { location: LOGIN }, body: '' })));
	try {
		const { results, passed } = await runGate({
			config: configWith(),
			env: { ...TOKEN_ENV, PORTAL_ORIGIN_ADDRESS: '203.0.113.9' },
			team: 'saha-textile',
			base: portal.origin,
			fetchImpl: routed(consoleEdge.origin),
			connectImpl: async (address, port) => (port === 22 ? 'timeout' : 'refused'),
		});
		assert.ok(passed, JSON.stringify(results.filter((result) => !result.pass)));
		assert.deepEqual(
			results.map((result) => `${result.check} · ${result.name}: ${result.detail}`),
			[
				'token · home page: read (200)',
				'token · deep page: read (200)',
				'token · search index: read (200)',
				'token · OpenAPI document: read (200)',
				'token · guides index: read (404)',
				"sign-in · home page: the portal's own sign-in",
				"sign-in · deep page: the portal's own sign-in",
				"sign-in · search index: the portal's own sign-in",
				"sign-in · OpenAPI document: the portal's own sign-in",
				"sign-in · guides index: the portal's own sign-in",
				'anonymous · home page: Cloudflare Access sign-in',
				'anonymous · deep page: Cloudflare Access sign-in',
				'anonymous · search index: Cloudflare Access sign-in',
				'anonymous · OpenAPI document: Cloudflare Access sign-in',
				'anonymous · guides index: Cloudflare Access sign-in',
				'made-up token · home page: 403',
				'answers · anonymous: Cloudflare Access sign-in',
				'answers · this check: refused (401)',
				'token scope · console.example.test: Cloudflare Access sign-in',
				'origin · port 22: timeout',
				'origin · port 8081: refused',
			],
		);
		assert.ok(!JSON.stringify(results).includes('203.0.113.9'), 'never prints the address');
	} finally {
		await portal.close();
		await consoleEdge.close();
	}
});

test('fails every way a portal can leak', async () => {
	const leakyPaths = new Set(['/assets/js/main.js']);
	const portal = await serve(
		edge((request, path) => {
			const anonymous = !request.headers['cf-access-client-id'];
			if (anonymous && leakyPaths.has(path)) return portalAnswer(path); // reaches the portal past Access
			if (anonymous && path === '/api/openapi.json') {
				return { status: 403, headers: {}, body: FILES['/api/openapi.json'] }; // content without the mark
			}
			if (anonymous && path === '/docs/deep')
				return { status: 302, headers: { location: 'https://x.test/login' }, body: '' };
			if (anonymous && path === '/live/state') return portalAnswer(path); // the answers reached past Access
			if (!anonymous && path === '/live/state')
				return { status: 200, headers: { [ORIGIN_HEADER]: 'origin' }, body: '{"answers":{}}' }; // a token reads them
			if (request.headers['cf-access-client-id'] && request.headers['cf-access-client-id'] !== ID) {
				return portalAnswer(path); // any token at all gets in
			}
			// The portal's own sign-in does not stand in front of a file and of a page.
			if (request.headers.cookie !== SESSION && path === '/assets/js/main.js') return portalAnswer(path);
			if (request.headers.cookie !== SESSION && path === '/docs/deep')
				return { status: 200, headers: {}, body: 'something else' };
			if (!anonymous && path === '/docs/deep')
				return portalAnswer(path, { files: { '/docs/deep': '<p>no tag</p>' } });
			if (request.headers.cookie && path === '/api/openapi.json') return portalAnswer(path, { robots: false });
			if (!anonymous && path === '/guides/index.json') return { status: 404, headers: {}, body: '' };
			return null;
		}),
	);
	const consoleEdge = await serve((request, response) => response.end('the console, opened by the portal token'));
	try {
		const config = configWith((c) => (c.releaseGate.otherHosts = ['console.example.test', 'down.example.test']));
		const { results, passed } = await runGate({
			config,
			env: { ...TOKEN_ENV, PORTAL_ORIGIN_ADDRESS: '203.0.113.9' },
			base: portal.origin,
			fetchImpl: routed(consoleEdge.origin),
			connectImpl: async (address, port) => (port === 8081 ? 'open' : 'unreachable'),
		});
		assert.equal(passed, false);
		const failed = Object.fromEntries(
			results
				.filter((result) => !result.pass)
				.map((result) => [`${result.check} · ${result.name}`, result.detail]),
		);
		assert.deepEqual(failed, {
			'token · deep page': 'no robots noindex tag in the page',
			'token · OpenAPI document': 'no X-Robots-Tag noindex',
			'token · guides index': 'not read from the portal: 404; no X-Robots-Tag noindex',
			'sign-in · deep page': '200',
			'sign-in · search index': 'content returned (200 from the portal itself)',
			'sign-in · guides index': '404',
			'anonymous · deep page': '302 redirect, not to the Access sign-in',
			'anonymous · search index': 'content returned (200 from the portal itself)',
			'anonymous · OpenAPI document': 'content returned (403)',
			'made-up token · home page': '200 from the portal itself',
			'answers · anonymous': "the portal's own sign-in",
			'answers · this check': '200 from the portal itself',
			'token scope · console.example.test': '200',
			'origin · port 8081': 'open to anyone',
		});
		assert.ok(
			results.some((r) => r.name === 'down.example.test' && r.pass && r.detail === 'not reachable with it'),
		);
		assert.ok(results.some((r) => r.name === 'port 22' && r.pass && r.detail === 'unreachable'));
	} finally {
		await portal.close();
		await consoleEdge.close();
	}
});

test('a token read that gets no answer, or a 404 where content belongs, fails', async () => {
	const portal = await serve(edge());
	try {
		const { results } = await runGate({
			config: configWith((c) => (c.releaseGate.otherHosts = [])),
			env: { ...TOKEN_ENV, PORTAL_ORIGIN_ADDRESS: '203.0.113.9' },
			base: portal.origin,
			fetchImpl: async (url, init) => {
				if (url.endsWith('/docs/deep') && init.headers.Cookie) throw new Error('reset');
				return fetch(url.replace('/api/openapi.json', '/api/missing.json'), init);
			},
			connectImpl: closed,
		});
		const detail = (name) => results.find((r) => r.check === 'token' && r.name === name).detail;
		assert.equal(detail('deep page'), 'not read from the portal: no answer (Error)');
		assert.equal(detail('OpenAPI document'), 'answered 404');
	} finally {
		await portal.close();
	}
});

test('reads the probes from a built site when there is no token, and spots its text in an answer', async () => {
	const site = mkdtempSync(join(tmpdir(), 'portal-gate-'));
	const write = (path, text) => {
		mkdirSync(dirname(join(site, path)), { recursive: true });
		writeFileSync(join(site, path), text);
	};
	write('portal-probes.json', JSON.stringify([...PROBES, { name: 'API reference', path: '/api/reference/' }]));
	write('index.html', FILES['/']);
	write('docs/deep.html', FILES['/docs/deep']);
	write('assets/js/main.js', FILES['/assets/js/main.js']);
	write('api/openapi.json', FILES['/api/openapi.json']);
	write('api/reference/index.html', '<html>The Scalar reference page, long enough to fingerprint it.</html>');
	const portal = await serve(
		edge((request, path) =>
			path === '/docs/deep' ? { status: 302, headers: { location: LOGIN }, body: FILES['/docs/deep'] } : null,
		),
	);
	try {
		const { results, passed } = await runGate({
			config: configWith((c) => (c.releaseGate.otherHosts = [])),
			env: { PORTAL_ORIGIN_ADDRESS: '203.0.113.9' },
			site,
			base: portal.origin,
			connectImpl: closed,
		});
		assert.equal(passed, false);
		assert.ok(!results.some((r) => r.check === 'token' || r.check === 'token scope'));
		assert.deepEqual(
			results.filter((r) => !r.pass).map((r) => `${r.name}: ${r.detail}`),
			['deep page: content returned (Cloudflare Access sign-in)'],
		);
		assert.equal(results.filter((r) => r.check === 'anonymous').length, 6);
	} finally {
		await portal.close();
		rmSync(site, { recursive: true, force: true });
	}
});

test('stops early without a probe list, or when the token cannot read it', async () => {
	const none = await runGate({ config: configWith(), env: {}, fetchImpl: async () => assert.fail('no reads') });
	assert.equal(none.passed, false);
	assert.match(none.results[0].detail, /needs the link checker's token \(PORTAL_LINK_CHECK_CLIENT_ID/);

	const portal = await serve(edge());
	try {
		const refused = await runGate({
			config: configWith(),
			env: { PORTAL_LINK_CHECK_CLIENT_ID: 'wrong', PORTAL_LINK_CHECK_CLIENT_SECRET: 'wrong' },
			base: portal.origin,
		});
		assert.deepEqual(refused.results, [
			{
				check: 'sign-in',
				name: 'ten minutes for this check',
				pass: false,
				detail: 'the portal did not open them: 403',
			},
		]);
		const right = { config: configWith(), env: TOKEN_ENV, base: portal.origin };
		const firstOf = async (fetchImpl) => (await runGate({ ...right, fetchImpl })).results[0];
		assert.equal(
			(await firstOf(async () => Promise.reject(new TypeError('x')))).detail,
			'the portal did not open them: no answer (TypeError)',
		);
		const marked = { [ORIGIN_HEADER]: 'origin' };
		assert.equal(
			(await firstOf(async () => new Response('{}', { headers: marked }))).detail,
			'the portal did not open them: 200 from the portal itself',
		);
		const unread = await firstOf(async (url, init) =>
			url.endsWith('/portal-probes.json') ? new Response('', { status: 404, headers: marked }) : fetch(url, init),
		);
		assert.deepEqual(unread, {
			check: 'probes',
			name: 'probe list',
			pass: false,
			detail: 'the token could not read /portal-probes.json: 404 from the portal itself',
		});
	} finally {
		await portal.close();
	}
});

test("without the server's address the origin check fails", async () => {
	const portal = await serve(edge());
	try {
		const { results } = await runGate({
			config: configWith((c) => (c.releaseGate.otherHosts = [])),
			env: TOKEN_ENV,
			base: portal.origin,
		});
		assert.deepEqual(results.at(-1), {
			check: 'origin',
			name: "server's address",
			pass: false,
			detail: 'not checked: PORTAL_ORIGIN_ADDRESS is not set',
		});
	} finally {
		await portal.close();
	}
});

test('the team comes from the environment when not given, and the host is the default address', async () => {
	const asked = [];
	const fetchImpl = async (url) => {
		asked.push(url);
		return new Response('', { status: 302, headers: { location: LOGIN } });
	};
	const site = mkdtempSync(join(tmpdir(), 'portal-gate-'));
	writeFileSync(join(site, 'portal-probes.json'), JSON.stringify([{ name: 'home page', path: '/' }]));
	try {
		const wrongTeam = await runGate({
			config: configWith(),
			env: { PORTAL_ACCESS_TEAM: 'someone-else' },
			site,
			fetchImpl,
		});
		assert.equal(wrongTeam.results[0].pass, false);
		assert.equal(asked[0], 'https://docs.sahatextile.com/');
		const anyTeam = await runGate({ config: configWith(), env: {}, site, fetchImpl });
		assert.equal(anyTeam.results[0].pass, true);
	} finally {
		rmSync(site, { recursive: true, force: true });
	}
});

test('the defaults read the real process environment', async () => {
	const saved = { ...process.env };
	for (const name of ['PORTAL_LINK_CHECK_CLIENT_ID', 'PORTAL_LINK_CHECK_CLIENT_SECRET', 'PORTAL_ORIGIN_ADDRESS']) {
		delete process.env[name];
	}
	try {
		const { results } = await runGate({ config: configWith() });
		assert.equal(results[0].check, 'probes');
	} finally {
		Object.assign(process.env, saved);
	}
});

test('a read that throws is no answer; redirects are never followed', async () => {
	assert.deepEqual(await read('x', {}, { fetchImpl: async () => Promise.reject('down') }), { error: 'Error' });
	assert.deepEqual(await read('x', {}, { fetchImpl: async () => Promise.reject(new TypeError('x')) }), {
		error: 'TypeError',
	});
	const portal = await serve(edge());
	try {
		const answer = await read(`${portal.origin}/`);
		assert.equal(answer.status, 302);
		assert.equal(answer.headers.get('location'), LOGIN);
	} finally {
		await portal.close();
	}
});

test('what counts as the Access sign-in', () => {
	const answer = (status, location) => ({ status, headers: new Headers(location ? { location } : {}), body: '' });
	assert.equal(isAccessSignIn(answer(302, LOGIN)), true);
	assert.equal(isAccessSignIn(answer(303, LOGIN), 'saha-textile'), true);
	assert.equal(isAccessSignIn(answer(302, LOGIN), 'other-team'), false);
	assert.equal(isAccessSignIn(answer(302, LOGIN.replace('https:', 'http:'))), false);
	assert.equal(isAccessSignIn(answer(302, 'https://saha-textile.cloudflareaccess.com/elsewhere')), false);
	assert.equal(isAccessSignIn(answer(302, 'https://evil.test/cdn-cgi/access/login')), false);
	assert.equal(isAccessSignIn(answer(302)), false);
	assert.equal(isAccessSignIn(answer(302, '/relative')), false);
	assert.equal(isAccessSignIn(answer(200, LOGIN)), false);
	assert.equal(isAccessSignIn({ error: 'TypeError' }), false);
});

test('answers described for a public log', () => {
	const marked = { status: 200, headers: new Headers({ [ORIGIN_HEADER]: 'origin' }), body: '' };
	assert.equal(fromPortal(marked), true);
	assert.equal(fromPortal({ error: 'x' }), false);
	assert.equal(describe({ error: 'TimeoutError' }), 'no answer (TimeoutError)');
	assert.equal(describe({ status: 302, headers: new Headers({ location: LOGIN }) }), 'Cloudflare Access sign-in');
	assert.equal(describe(marked), '200 from the portal itself');
	assert.equal(
		describe({ status: 307, headers: new Headers({ location: 'https://x.test/' }) }),
		'307 redirect, not to the Access sign-in',
	);
	assert.equal(describe({ status: 401, headers: new Headers() }), '401');
	const portal = (status, location) => ({
		status,
		headers: new Headers({ [ORIGIN_HEADER]: 'origin', ...(location ? { location } : {}) }),
	});
	assert.equal(describe(portal(303, '/__portal/login?next=/x')), "the portal's own sign-in");
	assert.equal(isPortalSignIn(portal(401)), true);
	assert.equal(isPortalSignIn(portal(303, '/engineering-live-context/questions-for-our-ca')), false);
	assert.equal(isPortalSignIn(portal(303)), false);
	assert.equal(isPortalSignIn({ status: 401, headers: new Headers() }), false);
});

test('fingerprints only text long enough to be its own', () => {
	assert.equal(fingerprintOf(undefined), null);
	assert.equal(fingerprintOf('short'), null);
	assert.equal(fingerprintOf('x'.repeat(30)), 'x'.repeat(30));
	const text = `${'a'.repeat(100)}${'b'.repeat(64)}${'c'.repeat(100)}`;
	assert.equal(fingerprintOf(text), 'b'.repeat(64));
	// A file larger than a read keeps: the slice comes from the part a read keeps.
	const large = `${'d'.repeat(256 * 1024 - 32)}${'e'.repeat(64)}${'d'.repeat(256 * 1024 - 32)}${'f'.repeat(2 * 1024 * 1024)}`;
	assert.equal(fingerprintOf(large), 'e'.repeat(64));
});

test('a probe list names paths on the portal only', () => {
	assert.deepEqual(checkProbes(PROBES), PROBES);
	assert.throws(() => checkProbes([]), /empty/);
	assert.throws(() => checkProbes({}), /empty/);
	for (const bad of [
		[null],
		[{ path: '/' }],
		[{ name: 'x', path: 7 }],
		[{ name: 'x', path: 'x' }],
		[{ name: 'x', path: '//evil.test/' }],
	]) {
		assert.throws(() => checkProbes(bad), /other than a path/);
	}
});

/** A socket that does what it is told after connect() returns it. */
function socketThat(act) {
	return () => {
		const socket = new EventEmitter();
		socket.destroyed = false;
		socket.destroy = () => (socket.destroyed = true);
		socket.setTimeout = (ms, onTimeout) => (socket.onTimeout = onTimeout);
		setImmediate(() => act(socket));
		return socket;
	};
}

test('a port is open, refused, unreachable or silent', async () => {
	assert.equal(
		await connect(
			'h',
			1,
			10,
			socketThat((s) => s.emit('connect')),
		),
		'open',
	);
	assert.equal(
		await connect(
			'h',
			1,
			10,
			socketThat((s) => s.emit('error', Object.assign(new Error(), { code: 'ECONNREFUSED' }))),
		),
		'refused',
	);
	assert.equal(
		await connect(
			'h',
			1,
			10,
			socketThat((s) => s.emit('error', Object.assign(new Error(), { code: 'EHOSTUNREACH' }))),
		),
		'unreachable',
	);
	assert.equal(
		await connect(
			'h',
			1,
			undefined,
			socketThat((s) => s.onTimeout()),
		),
		'timeout',
	);

	const listening = await serve((request, response) => response.end());
	try {
		assert.equal(await connect('127.0.0.1', listening.port), 'open');
	} finally {
		await listening.close();
	}
	assert.equal(await connect('127.0.0.1', listening.port), 'refused');
});

test('arguments', () => {
	assert.deepEqual(argsOf(['--', '--site', 's', '--team', 't', '--base', 'http://127.0.0.1:9/', '--file', 'f']), {
		site: 's',
		team: 't',
		base: 'http://127.0.0.1:9/',
		file: 'f',
	});
	assert.match(argsOf([]).file, /docker\/developer-portal\/cloudflare\/access\.json$/);
	assert.throws(() => argsOf(['--base', 'https://x.test/path']), /origin only/);
});

test('prints one line per check and the verdict', async () => {
	const portal = await serve(edge());
	const consoleEdge = await serve(edge(() => ({ status: 403, headers: {}, body: '' })));
	try {
		const printed = [];
		const passed = await main(['--base', portal.origin, '--team', 'saha-textile'], {
			env: { ...TOKEN_ENV, PORTAL_ORIGIN_ADDRESS: '203.0.113.9' },
			print: (line) => printed.push(line),
			fetchImpl: routed(consoleEdge.origin),
			connectImpl: closed,
		});
		assert.equal(passed, true);
		assert.equal(printed[0], 'Developer portal release gate for docs.sahatextile.com:');
		assert.ok(printed.includes('PASS  anonymous · home page: Cloudflare Access sign-in'));
		assert.ok(printed.includes('PASS  token scope · console.sahatextile.com: 403'));
		assert.match(printed.at(-1), /^Passed: \d+ checks\.$/);

		const failing = [];
		assert.equal(
			await main([], { env: { PORTAL_ACCESS_TEAM: 'saha-textile' }, print: (line) => failing.push(line) }),
			false,
		);
		assert.match(failing[1], /^FAIL {2}probes · probe list/);
		assert.equal(failing.at(-1), 'Failed: 1 of 1 checks.');
	} finally {
		await portal.close();
		await consoleEdge.close();
	}
});

const run = promisify(execFile);

test('run as a script: exit 0 when everything passes, 1 otherwise', async (t) => {
	if ((await connect('127.0.0.1', 8081)) === 'open') {
		t.skip('something on this computer listens on 8081, which the gate checks is closed');
		return;
	}
	const dir = mkdtempSync(join(tmpdir(), 'portal-gate-'));
	const portal = await serve(edge());
	try {
		const file = join(dir, 'access.json');
		const config = configWith((c) => (c.releaseGate = { otherHosts: [], originPorts: [8081] }));
		writeFileSync(file, JSON.stringify(config));
		const env = { PATH: process.env.PATH, ...TOKEN_ENV, PORTAL_ORIGIN_ADDRESS: '127.0.0.1' };
		const good = await run(process.execPath, [script, '--file', file, '--base', portal.origin], { env });
		assert.match(good.stdout, /Passed:/);
		const bad = await run(process.execPath, [script, '--file', file], { env: { PATH: process.env.PATH } }).catch(
			(error) => error,
		);
		assert.equal(bad.code, 1);
		assert.match(bad.stdout, /Failed:/);
		const broken = await run(process.execPath, [script, '--base', 'nope'], {
			env: { PATH: process.env.PATH },
		}).catch((error) => error);
		assert.equal(broken.code, 1);
		assert.match(broken.stderr, /--base takes an origin only/);
	} finally {
		await portal.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
