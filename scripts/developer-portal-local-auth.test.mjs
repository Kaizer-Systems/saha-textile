import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	assertLoopbackHost,
	clearSessionCookie,
	createDeveloperPortalLocalAuth,
	createSessionCookie,
	developerPortalLoginAssets,
	developerPortalPasswordVariable,
	developerPortalSessionCookie,
	developerPortalUsernameVariable,
	environmentWithoutDeveloperPortalCredentials,
	formatPortalOrigin,
	hasExpectedPortalOrigin,
	parseRequestCookies,
	readDeveloperPortalCredentials,
	readUrlEncodedBody,
	sanitizePortalReturnPath,
} from './developer-portal-local-auth.mjs';

test('the portal server accepts loopback hosts and rejects network bindings', () => {
	for (const host of ['127.0.0.1', 'localhost', '::1']) {
		assert.doesNotThrow(() => assertLoopbackHost(host));
	}
	assert.throws(() => assertLoopbackHost('0.0.0.0'), /local-only/u);
	assert.throws(() => assertLoopbackHost('192.168.1.20'), /local-only/u);
	assert.equal(formatPortalOrigin('::1', 3457), 'http://[::1]:3457');
});

test('credentials load from the server environment without introducing defaults', async () => {
	const credentials = await readDeveloperPortalCredentials({
		environment: {
			[developerPortalUsernameVariable]: 'portal-owner',
			[developerPortalPasswordVariable]: 'correct-horse-battery-staple',
		},
		filePath: '/path/that/does/not/exist',
	});
	assert.deepEqual(credentials, {
		username: 'portal-owner',
		password: 'correct-horse-battery-staple',
	});

	await assert.rejects(
		readDeveloperPortalCredentials({ environment: {}, filePath: '/path/that/does/not/exist' }),
		/missing/u,
	);
});

test('credential variables are removed from child build environments', () => {
	assert.deepEqual(
		environmentWithoutDeveloperPortalCredentials({
			PATH: '/usr/bin',
			[developerPortalUsernameVariable]: 'portal-owner',
			[developerPortalPasswordVariable]: 'secret',
		}),
		{ PATH: '/usr/bin' },
	);
});

test('return paths preserve safe deep links and reject external or internal destinations', () => {
	assert.equal(sanitizePortalReturnPath('/tools/storybook?panel=docs#intro'), '/tools/storybook?panel=docs#intro');
	assert.equal(sanitizePortalReturnPath('https://example.com/private'), '/');
	assert.equal(sanitizePortalReturnPath('//example.com/private'), '/');
	assert.equal(sanitizePortalReturnPath('/__portal/events'), '/');
	assert.equal(sanitizePortalReturnPath(undefined), '/');
});

test('credential validation and sessions stay process-local', () => {
	const auth = createDeveloperPortalLocalAuth({ username: 'portal-owner', password: 'secret' });
	assert.equal(auth.authenticate('portal-owner', 'secret'), true);
	assert.equal(auth.authenticate('portal-owner', 'incorrect'), false);
	assert.equal(auth.authenticate('incorrect', 'secret'), false);

	const token = auth.createSession();
	const cookie = `${developerPortalSessionCookie}=${token}; another=value`;
	assert.equal(auth.hasSession(cookie), true);
	assert.equal(auth.destroySession(cookie), true);
	assert.equal(auth.hasSession(cookie), false);
	assert.match(createSessionCookie(token), /HttpOnly; SameSite=Strict; Path=\//u);
	assert.match(clearSessionCookie(), /Max-Age=0/u);
});

test('state-changing requests require a matching loopback origin and host on the configured port', () => {
	for (const localOrigin of ['http://127.0.0.1:3457', 'http://localhost:3457', 'http://[::1]:3457']) {
		assert.equal(
			hasExpectedPortalOrigin(
				{ headers: { origin: localOrigin, host: new URL(localOrigin).host } },
				'http://127.0.0.1:3457',
			),
			true,
		);
	}
	assert.equal(
		hasExpectedPortalOrigin(
			{ headers: { origin: 'http://localhost:3457', host: '127.0.0.1:3457' } },
			'http://127.0.0.1:3457',
		),
		false,
	);
	assert.equal(
		hasExpectedPortalOrigin(
			{ headers: { origin: 'http://127.0.0.1:3460', host: '127.0.0.1:3460' } },
			'http://127.0.0.1:3457',
		),
		false,
	);
	assert.equal(
		hasExpectedPortalOrigin(
			{ headers: { origin: 'https://elsewhere.example', host: '127.0.0.1:3457' } },
			'http://127.0.0.1:3457',
		),
		false,
	);
	assert.equal(
		hasExpectedPortalOrigin(
			{ headers: { origin: 'http://192.168.1.20:3457', host: '192.168.1.20:3457' } },
			'http://127.0.0.1:3457',
		),
		false,
	);
});

test('URL-encoded bodies are parsed and bounded', async () => {
	const request = Readable.from(['username=portal-owner&password=secret&next=%2Ftypedoc%2F']);
	const body = await readUrlEncodedBody(request);
	assert.equal(body.get('username'), 'portal-owner');
	assert.equal(body.get('next'), '/typedoc/');

	const oversizedRequest = Readable.from(['password=123456789']);
	await assert.rejects(readUrlEncodedBody(oversizedRequest, 8), (error) => error.statusCode === 413);
});

test('every file the sign-in page asks for is served, and the seal is the Saha Textile PNG', () => {
	const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
	const portalRequire = createRequire(join(repositoryRoot, 'apps', 'developer-portal', 'package.json'));
	const assets = developerPortalLoginAssets({ repositoryRoot, resolveModule: portalRequire.resolve });
	const localAuthDirectory = join(repositoryRoot, 'apps', 'developer-portal', 'local-auth');
	const requested = new Set(
		['index.html', 'identity-loom.css', 'identity-loom.js'].flatMap((file) =>
			[...readFileSync(join(localAuthDirectory, file), 'utf8').matchAll(/\/__portal\/login\/[\w.-]+/gu)].map(
				([path]) => path,
			),
		),
	);

	assert.ok(requested.has('/__portal/login/seal.png'));
	assert.equal(requested.has('/__portal/login/logo.svg'), false);
	for (const path of requested) {
		assert.ok(assets.has(path), `${path} is not served`);
	}
	for (const [path, file] of assets) {
		assert.ok(statSync(file).size > 0, `${path} points at an empty file`);
	}
	const seal = readFileSync(assets.get('/__portal/login/seal.png'));
	assert.deepEqual([...seal.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	assert.equal(
		assets.get('/__portal/login/seal.png'),
		join(repositoryRoot, 'apps', 'developer-portal', 'static', 'img', 'saha-textile-seal.png'),
	);
});

test('credentials come from the local env file, and an unreadable file is reported', async () => {
	const directory = mkdtempSync(join(tmpdir(), 'portal-local-auth-'));
	try {
		const filePath = join(directory, '.env.local');
		writeFileSync(
			filePath,
			`${developerPortalUsernameVariable}=file-owner\n${developerPortalPasswordVariable}=file-secret\n`,
		);
		assert.deepEqual(await readDeveloperPortalCredentials({ environment: {}, filePath }), {
			username: 'file-owner',
			password: 'file-secret',
		});
		// A folder where the file should be cannot be read, and that is not the same as "no file".
		await assert.rejects(readDeveloperPortalCredentials({ environment: {}, filePath: directory }), {
			code: 'EISDIR',
		});
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test('return paths that cannot be parsed fall back to the home page', () => {
	assert.equal(sanitizePortalReturnPath('/\\[unclosed'), '/');
});

test('cookie headers are read pair by pair, and a missing header reads as none', () => {
	assert.equal(parseRequestCookies(undefined).size, 0);
	const cookies = parseRequestCookies('flag; name=value=with=equals; ;');
	assert.equal(cookies.get('flag'), '');
	assert.equal(cookies.get('name'), 'value=with=equals');
	assert.equal(cookies.size, 2);
	const auth = createDeveloperPortalLocalAuth({ username: 'portal-owner', password: 'secret' });
	assert.equal(auth.destroySession('another=value'), false);
	assert.equal(auth.hasSession(undefined), false);
	// A form without the fields gives null, which never matches.
	assert.equal(auth.authenticate(null, null), false);
	assert.equal(formatPortalOrigin('127.0.0.1', 3481), 'http://127.0.0.1:3481');
});

test('requests without an origin or with unreadable origins are refused', () => {
	const portalOrigin = 'http://127.0.0.1:3457';
	assert.equal(hasExpectedPortalOrigin({ headers: { host: '127.0.0.1:3457' } }, portalOrigin), false);
	assert.equal(hasExpectedPortalOrigin({ headers: { origin: portalOrigin } }, portalOrigin), false);
	assert.equal(
		hasExpectedPortalOrigin({ headers: { origin: 'not a url', host: '127.0.0.1:3457' } }, portalOrigin),
		false,
	);
});

test('a body stops being read once it is too large, and stream errors are passed on once', async () => {
	const oversized = new EventEmitter();
	const refused = readUrlEncodedBody(oversized, 4);
	oversized.emit('data', 'password=1');
	oversized.emit('data', 'more');
	oversized.emit('end');
	oversized.emit('error', new Error('after the refusal'));
	await assert.rejects(refused, (error) => error.statusCode === 413);

	const broken = new EventEmitter();
	const failed = readUrlEncodedBody(broken);
	broken.emit('data', Buffer.from('name=value'));
	broken.emit('error', new Error('connection reset'));
	broken.emit('error', new Error('second error'));
	await assert.rejects(failed, /connection reset/u);
});
