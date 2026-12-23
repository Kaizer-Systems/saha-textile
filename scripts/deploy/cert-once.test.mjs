/**
 * One public certificate renewal per environment (F-CERT-ONCE): bin/renew-certs.sh takes the environment's copy from
 * the API while it has more than 30 days left, and only when it has not renews under the `certificate` lock and hands
 * the new one to the API; an edge that finds the lock held leaves it. Docker is a stand-in that plays lego, the edge
 * and the API's /ops/certificates and /ops/locks; the certificates are real ones made here with openssl.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const KEY = 'ops-key-for-tests-only';

/** A certificate and its key, valid for <days>, in <dir>/<name>.pem and .key. */
function certificate(dir, name, days) {
	const made = spawnSync(
		'openssl',
		[
			'req',
			'-x509',
			'-newkey',
			'ec',
			'-pkeyopt',
			'ec_paramgen_curve:prime256v1',
			'-nodes',
			'-days',
			String(days),
			'-subj',
			'/CN=shop.test',
			'-keyout',
			join(dir, `${name}.key`),
			'-out',
			join(dir, `${name}.pem`),
		],
		{ encoding: 'utf8' },
	);
	assert.equal(made.status, 0, made.stderr);
	return { pem: readFileSync(join(dir, `${name}.pem`), 'utf8'), key: readFileSync(join(dir, `${name}.key`), 'utf8') };
}
const b64 = (text) => Buffer.from(text).toString('base64');

/** docker: lego writes <dir>/fresh.* into its store; the edge reloads; the API answers from api.json. */
const DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = process.env.STAND_IN;
const args = process.argv.slice(2);
const log = (line) => fs.appendFileSync(path.join(dir, 'docker.log'), line + '\\n');
const file = path.join(dir, 'api.json');
const api = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => fs.writeFileSync(file, JSON.stringify(api));
if (args[0] === 'run' && args.some((arg) => arg.startsWith('goacme/lego'))) {
	log('lego');
	const store = args[args.indexOf('-v') + 1].split(':')[0];
	fs.mkdirSync(path.join(store, 'certificates'), { recursive: true });
	fs.copyFileSync(path.join(dir, 'fresh.pem'), path.join(store, 'certificates', 'shop.test.crt'));
	fs.copyFileSync(path.join(dir, 'fresh.key'), path.join(store, 'certificates', 'shop.test.key'));
	process.exit(0);
}
if (args[0] === 'exec') { log('reload'); process.exit(0); }
const tail = args.slice(args.indexOf('--file') + 2);
if (tail[0] === 'ps') { console.log('edge0001'); process.exit(0); }
const url = tail.find((arg) => arg.startsWith('http://'));
if (!url) process.exit(0);
const method = tail[tail.indexOf('--request') + 1];
const config = fs.readFileSync(0, 'utf8');
const data = /data = "(.*)"/.exec(config);
const body = data ? JSON.parse(data[1].replace(/\\\\"/g, '"')) : null;
const answer = (code, value) => { process.stdout.write((value ? JSON.stringify(value) : '') + '\\n' + code); process.exit(0); };
log(method + ' ' + url.replace('http://api:4000', ''));
if (url.endsWith('/ops/certificates/public')) {
	if (method === 'GET') answer(api.shared ? 200 : 404, api.shared || { message: 'Not Found' });
	if (api.refusePut) answer(500, null);
	api.shared = body; save(); answer(204, null);
}
const action = url.split('/').at(-1);
if (action === 'take') {
	if (api.held) answer(409, api.held);
	api.taken = body; save(); answer(200, { token: 'tk', until: 'later' });
}
answer(action === 'release' ? 204 : 200, { until: 'later' });
`;

function edge({ key = KEY, shared = null, held = null, refusePut = false, tls = 'public', local = null } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'cert-once-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	mkdirSync(join(release, 'layout'));
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(
		join(release, 'release.env'),
		`DEPLOY_ENV=production\nEDGE_TLS=${tls}\nACME_EMAIL=owner@shop.test\nSTOREFRONT_HOST=shop.test\nADMIN_HOST=admin.shop.test\nAPI_HOST=api.shop.test\n`,
	);
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(join(release, 'layout', 'server.env'), 'LAYOUT_SERVER=web-2\n');
	writeFileSync(join(release, 'secrets', 'do-dns-token'), 'do-token\n');
	writeFileSync(join(release, 'secrets', 'ops-lock.env'), `OPS_TOKEN=${key}\n`);
	certificate(dir, 'fresh', 90);
	if (local) {
		mkdirSync(join(root, 'certs'), { recursive: true });
		writeFileSync(join(root, 'certs', 'origin.pem'), local.pem);
		writeFileSync(join(root, 'certs', 'origin.key'), local.key);
	}
	writeFileSync(join(dir, 'api.json'), JSON.stringify({ shared, held, refusePut }));
	writeFileSync(join(bin, 'docker'), DOCKER);
	writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
	for (const name of ['docker', 'sleep']) chmodSync(join(bin, name), 0o755);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root, STAND_IN: dir };
	const renew = () => spawnSync('bash', [join(release, 'bin', 'renew-certs.sh'), release], { encoding: 'utf8', env });
	// The lock's renewals (the stand-in sleep ends at once) are left out: they come and go with timing.
	const calls = () =>
		(existsSync(join(dir, 'docker.log')) ? readFileSync(join(dir, 'docker.log'), 'utf8') : '').replace(
			/POST \/ops\/locks\/certificate\/renew\n/g,
			'',
		);
	const api = () => JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8'));
	const installed = () => readFileSync(join(root, 'certs', 'origin.pem'), 'utf8');
	return { dir, root, renew, calls, api, installed, fresh: readFileSync(join(dir, 'fresh.pem'), 'utf8') };
}

test('the environment’s copy with more than 30 days left: taken as it is, no order at Let’s Encrypt', () => {
	const scratch = mkdtempSync(join(tmpdir(), 'cert-made-'));
	const copy = certificate(scratch, 'copy', 60);
	const e = edge({ shared: { pem: b64(copy.pem), key: b64(copy.key) } });
	const run = e.renew();
	assert.equal(run.status, 0, run.stderr);
	assert.equal(run.stdout, "certs/origin.pem renewed from the environment's copy\n");
	assert.equal(e.installed(), copy.pem);
	assert.equal(readFileSync(join(e.root, 'certs', 'origin.key'), 'utf8'), copy.key);
	assert.equal(e.calls(), 'GET /ops/certificates/public\nreload\n');
	// The next day it is already in place.
	const again = e.renew();
	assert.equal(again.stdout, 'The public certificate is current.\n');
	assert.doesNotMatch(e.calls(), /lego/);
});

test('a copy that ends within 30 days, or none: one edge renews under the lock and hands it to the API', () => {
	const scratch = mkdtempSync(join(tmpdir(), 'cert-made-'));
	const ending = certificate(scratch, 'ending', 10);
	const e = edge({ shared: { pem: b64(ending.pem), key: b64(ending.key) }, local: ending });
	const run = e.renew();
	assert.equal(run.status, 0, run.stderr);
	assert.match(
		run.stdout,
		/The certificate lock is held for this change\nAsking Let's Encrypt[^\n]*\ncerts\/origin\.pem renewed\n$/,
	);
	assert.equal(e.installed(), e.fresh);
	const api = e.api();
	assert.equal(api.taken.kind, 'certificate');
	assert.match(api.taken.holder, /^web-2:certificate:\d+$/);
	assert.equal(Buffer.from(api.shared.pem, 'base64').toString(), e.fresh);
	assert.match(
		e.calls(),
		/GET \/ops\/certificates\/public\nPOST \/ops\/locks\/certificate\/take\nlego\nPUT \/ops\/certificates\/public\nreload\nPOST \/ops\/locks\/certificate\/release\n/,
	);
	// None at the API yet: the same.
	const none = edge();
	assert.equal(none.renew().status, 0);
	assert.match(none.calls(), /GET \/ops\/certificates\/public\nPOST \/ops\/locks\/certificate\/take\nlego\nPUT/);
	// The API does not keep it: a warning, and this edge's own certificate stays renewed.
	const refused = edge({ refusePut: true });
	const kept = refused.renew();
	assert.equal(kept.status, 0, kept.stderr);
	assert.match(kept.stderr, /WARNING: The API did not keep the certificate for the other edges/);
	assert.equal(refused.installed(), refused.fresh);
});

test('another edge renewing: this one leaves it; no key: each edge renews its own as before; behind Cloudflare: nothing', () => {
	const busy = edge({
		held: { holder: 'web-1:certificate:9', kind: 'certificate', until: '2026-12-19T03:32:00.000Z' },
	});
	const run = busy.renew();
	assert.equal(run.status, 0, run.stderr);
	assert.equal(
		run.stdout,
		'Another edge is renewing the certificate: web-1:certificate:9 (certificate) until 2026-12-19T03:32:00.000Z. This one takes its copy next time.\n',
	);
	assert.doesNotMatch(busy.calls(), /lego/);
	const alone = edge({ key: '' });
	assert.equal(alone.renew().status, 0);
	assert.equal(alone.calls(), 'lego\nreload\n');
	assert.equal(alone.installed(), alone.fresh);
	const hidden = edge({ tls: 'cloudflare' });
	assert.equal(hidden.renew().stdout, 'Behind Cloudflare: no public certificate to keep.\n');
	assert.equal(hidden.calls(), '');
});
