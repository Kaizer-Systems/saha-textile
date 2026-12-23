import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// The portal image's start step (docker/developer-portal/40-portal-sandbox.sh), run here with a stand-in `getent`
// that knows one name, so each way it can go is seen without Docker.
const script = join(
	dirname(fileURLToPath(import.meta.url)),
	'..',
	'..',
	'docker',
	'developer-portal',
	'40-portal-sandbox.sh',
);
const off = join(dirname(script), 'nginx', 'sandbox-off.conf');

function start(target, { ca = false, offFile = off } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'portal-sandbox-sh-'));
	try {
		writeFileSync(
			join(dir, 'getent'),
			'#!/bin/sh\n[ "$1" = hosts ] && [ "$2" = sandbox-api.staging.internal ] && { echo "10.0.0.5 $2"; exit 0; }\nexit 2\n',
		);
		chmodSync(join(dir, 'getent'), 0o755);
		const targetFile = join(dir, 'sandbox-target');
		if (target !== null) writeFileSync(targetFile, `${target}\n`);
		const caFile = join(dir, 'internal-ca.pem');
		if (ca) writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\n');
		const out = join(dir, 'portal-sandbox.conf');
		const result = spawnSync('sh', [script, targetFile, caFile, out, offFile], {
			encoding: 'utf8',
			env: { PATH: `${dir}:/usr/bin:/bin` },
		});
		return { ...result, conf: existsSync(out) ? readFileSync(out, 'utf8') : null, caFile };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const offConf = readFileSync(off, 'utf8');

test('the shell script parses', () => {
	assert.equal(spawnSync('sh', ['-n', script]).status, 0);
});

test('no sandbox in the build, or no target file: the 503 block', () => {
	for (const target of ['', null]) {
		const result = start(target);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.conf, offConf);
		assert.match(result.stdout, /no sandbox in this build; \/sandbox\/api\/ answers 503\./);
	}
});

test("anything but a staging name never reaches Nginx's configuration", () => {
	for (const target of [
		'https://api.sahatextile.com',
		'http://sandbox-api.staging.internal:4000/x;evil',
		'http://sandbox-api.staging.internal:4000; include /etc/passwd',
	]) {
		const result = start(target);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.conf, offConf);
		assert.match(result.stdout, /not staging's/);
	}
});

test('a name this server cannot resolve: the 503 block, and the portal still starts', () => {
	const result = start('http://other.staging.internal:4000');
	assert.equal(result.status, 0);
	assert.equal(result.conf, offConf);
	assert.match(result.stdout, /other\.staging\.internal does not resolve on this server/);
});

test('http: a plain pass to the sandbox', () => {
	const result = start('http://sandbox-api.staging.internal:4000');
	assert.equal(result.status, 0, result.stderr);
	assert.equal(
		result.conf,
		'location /sandbox/api/ {\n\tinclude /etc/nginx/portal/headers.conf;\n\tproxy_pass http://sandbox-api.staging.internal:4000/;\n\tinclude /etc/nginx/portal/sandbox-proxy.conf;\n}\n',
	);
	assert.match(result.stdout, /goes to sandbox-api\.staging\.internal\./);
});

test("https: verified against staging's internal certificate authority, or not at all", () => {
	const verified = start('https://sandbox-api.staging.internal', { ca: true });
	assert.equal(verified.status, 0, verified.stderr);
	assert.match(verified.conf, /proxy_pass https:\/\/sandbox-api\.staging\.internal\/;/);
	assert.match(verified.conf, /proxy_ssl_verify on;/);
	assert.match(verified.conf, /proxy_ssl_name sandbox-api\.staging\.internal;/);
	assert.ok(verified.conf.includes(`proxy_ssl_trusted_certificate ${verified.caFile};`));
	assert.match(verified.conf, /\n}\n$/);

	const unverified = start('https://sandbox-api.staging.internal');
	assert.equal(unverified.conf, offConf);
	assert.match(unverified.stdout, /https needs staging's internal certificate authority/);
});

test('a start that cannot write its block fails, so the container does not start half-made', () => {
	const result = start('', { offFile: '/nonexistent/sandbox-off.conf' });
	assert.notEqual(result.status, 0);
});
