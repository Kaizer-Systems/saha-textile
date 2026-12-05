import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	argsOf,
	checkSandboxTarget,
	main,
	PRODUCTION_HOSTS,
	productionHostsIn,
	productionHostsInSite,
} from './sandbox-target.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'sandbox-target.mjs');

function siteOf(files) {
	const site = mkdtempSync(join(tmpdir(), 'portal-sandbox-'));
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(site, path)), { recursive: true });
		writeFileSync(join(site, path), text);
	}
	return site;
}

const CLEAN = {
	'api/reference/index.html': '<script src="./assets/index.js"></script>',
	'api/reference/assets/index.js':
		'const sandbox = new URL("/sandbox/api", location.origin); "https://localhost:4000"',
	'api/reference/assets/logo.png': 'https://api.sahatextile.com inside an image is not text',
	'api/openapi.json': JSON.stringify({
		servers: [{ url: 'https://localhost:4000' }],
		info: { description: 'The shop at https://sahatextile.com is not a server.' },
	}),
};

test("only staging's private names, or nothing, may be the sandbox", () => {
	assert.equal(checkSandboxTarget(''), '');
	assert.equal(checkSandboxTarget('  '), '');
	assert.equal(checkSandboxTarget(undefined), '');
	assert.equal(
		checkSandboxTarget('http://sandbox-api.staging.internal:4000'),
		'http://sandbox-api.staging.internal:4000',
	);
	assert.equal(checkSandboxTarget('https://sandbox-api.staging.internal/'), 'https://sandbox-api.staging.internal');
	for (const [value, why] of [
		['sandbox-api.staging.internal', /not an address/],
		['ftp://sandbox-api.staging.internal', /http\(s\)/],
		['http://me:pw@sandbox-api.staging.internal', /user or password/],
		['http://sandbox-api.staging.internal/api', /no path or query/],
		['http://sandbox-api.staging.internal/?a=1', /no path or query/],
		['http://sandbox-api.staging.internal/#x', /no path or query/],
		['https://api.sahatextile.com', /staging's/],
		['https://api-staging.sahatextile.com', /staging's/],
		['http://sandbox-api.production.internal:4000', /staging's/],
		['http://prod.staging.internal:4000', /staging's/],
		['http://staging.internal', /staging's/],
		['http://10.0.0.21:4000', /staging's/],
	]) {
		assert.throws(() => checkSandboxTarget(value), why, value);
	}
});

test('finds the production hosts in text, but not staging, the portal or an e-mail address', () => {
	assert.deepEqual(PRODUCTION_HOSTS.length, 5);
	assert.deepEqual(
		productionHostsIn('https://API.sahatextile.com/v1 and https://sahatextile.com/ and www.sahatextile.com.'),
		['api.sahatextile.com', 'sahatextile.com', 'www.sahatextile.com'],
	);
	assert.deepEqual(
		productionHostsIn(
			'https://api-staging.sahatextile.com https://staging.sahatextile.com https://portal.sahatextile.com wecare@sahatextile.com sahatextile.community',
		),
		[],
	);
});

test('reads the Scalar child and the OpenAPI servers of a built site', async () => {
	const clean = siteOf(CLEAN);
	const leaky = siteOf({
		...CLEAN,
		'api/reference/assets/deep/chunk.js': 'fetch("https://api.sahatextile.com/products")',
		'api/openapi.json': JSON.stringify({ servers: [{ url: 'https://admin.sahatextile.com' }, {}] }),
	});
	const noServers = siteOf({ ...CLEAN, 'api/openapi.json': '{}' });
	try {
		assert.deepEqual(await productionHostsInSite(clean), []);
		assert.deepEqual(await productionHostsInSite(noServers), []);
		assert.deepEqual(await productionHostsInSite(leaky), [
			{ file: 'api/reference/assets/deep/chunk.js', hosts: ['api.sahatextile.com'] },
			{ file: 'api/openapi.json (servers)', hosts: ['admin.sahatextile.com'] },
		]);
	} finally {
		for (const site of [clean, leaky, noServers]) rmSync(site, { recursive: true, force: true });
	}
});

test('arguments: --target is required and may be empty', () => {
	assert.throws(() => argsOf([]), /Usage/);
	assert.deepEqual(argsOf(['--target']), { target: '', site: undefined, write: undefined });
	assert.deepEqual(argsOf(['--target', 'x', '--site', 's', '--write', 'w']), { target: 'x', site: 's', write: 'w' });
});

test('checks, then writes the address for the image', async () => {
	const site = siteOf(CLEAN);
	const printed = [];
	try {
		const out = join(site, 'target');
		const target = await main(
			['--target', 'http://sandbox-api.staging.internal:4000', '--site', site, '--write', out],
			{ print: (line) => printed.push(line) },
		);
		assert.equal(target, 'http://sandbox-api.staging.internal:4000');
		assert.equal(readFileSync(out, 'utf8'), 'http://sandbox-api.staging.internal:4000\n');
		assert.match(printed[0], /sends to staging's sandbox/);
		await main(['--target', '', '--write', out], { print: (line) => printed.push(line) });
		assert.equal(readFileSync(out, 'utf8'), '\n');
		assert.match(printed[1], /No sandbox in this build/);
	} finally {
		rmSync(site, { recursive: true, force: true });
	}
});

test('a production host in the reference fails the build, naming the file', async () => {
	const site = siteOf({ ...CLEAN, 'api/reference/assets/index.js': '"https://api.sahatextile.com"' });
	try {
		await assert.rejects(
			main(['--target', '', '--site', site], { print: () => {} }),
			/index\.js: api\.sahatextile\.com/,
		);
	} finally {
		rmSync(site, { recursive: true, force: true });
	}
});

test('run as a script: passes quietly for a good build, exits 1 for a production address', () => {
	const site = siteOf(CLEAN);
	try {
		const good = spawnSync(process.execPath, [script, '--target', '', '--site', site], { encoding: 'utf8' });
		assert.equal(good.status, 0, good.stderr);
		assert.match(good.stdout, /\[portal:sandbox\]/);
		const bad = spawnSync(process.execPath, [script, '--target', 'https://api.sahatextile.com'], {
			encoding: 'utf8',
		});
		assert.equal(bad.status, 1);
		assert.match(bad.stderr, /\[portal:sandbox\] The sandbox must be staging's/);
	} finally {
		rmSync(site, { recursive: true, force: true });
	}
});
