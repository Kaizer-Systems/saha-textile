/**
 * The environment's change lock (F-GLOBAL-LOCK): every entry point of receive-release.sh takes it through the API's
 * operations address before this server's own lock, renews it while it runs and gives it back when it ends; a change
 * held elsewhere is refused with its holder's name, a deploy waits for it. The API is a stand-in that keeps its locks in
 * a file and answers as POST /ops/locks/:name/take|renew|release does; docker is a stand-in that runs it for the tools
 * container's curl and keeps every call.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildPlan } from './layout/plan.mjs';
import { loadLayout } from './layout/layout.mjs';
import { envLines, writeServerRelease } from './layout/split.mjs';
import { ROOT } from './plan-layout.mjs';
import { serverLock } from './stand-in-docker.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const ID = '20261216-120000-0123abcd';
const KEY = 'ops-key-for-tests-only';

/**
 * docker: `compose … run … ops curl … --request POST <url>` answers as the API would, from api.json ({ locks, mode,
 * freeAfter }); mode `down` answers nothing (000), `missing` 404, `busy` 429, `broken` 500. Every call is logged, with
 * the curl config it was handed on standard input in its own file.
 */
const DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = process.env.STAND_IN;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'docker.log'), 'docker ' + args.join(' ') + '\\n');
const url = args.find((arg) => arg.startsWith('http://'));
if (!url) process.exit(0);
const config = fs.readFileSync(0, 'utf8');
fs.appendFileSync(path.join(dir, 'configs.log'), config + '--\\n');
const file = path.join(dir, 'api.json');
const api = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => fs.writeFileSync(file, JSON.stringify(api));
const answer = (code, body) => { process.stdout.write((body ? JSON.stringify(body) : '') + '\\n' + code); process.exit(0); };
if (api.mode === 'down') { process.stdout.write('\\n000'); process.exit(7); }
if (api.mode === 'missing') answer(404, { message: 'Not Found' });
if (api.mode === 'busy') answer(429, { message: 'Too many requests.' });
if (api.mode === 'broken') answer(500, null);
if (!config.includes('Authorization: Bearer ${KEY}')) answer(401, null);
const [, name, action] = /\\/ops\\/locks\\/([a-z]+)\\/([a-z]+)$/.exec(url);
const body = JSON.parse(/data = "(.*)"/.exec(config)[1].replace(/\\\\"/g, '"'));
api.calls = (api.calls || 0) + 1;
if (api.freeAfter && api.calls > api.freeAfter) delete api.locks[name];
const held = api.locks[name];
if (action === 'take') {
	api.takes = [...(api.takes || []), body];
	if (held && held.holder !== body.holder) { save(); answer(409, { holder: held.holder, kind: held.kind, until: held.until }); }
	const token = 'token-' + api.calls;
	api.locks[name] = { holder: body.holder, kind: body.kind, token, until: '2026-12-16T12:02:00.000Z' };
	save();
	answer(200, { token, until: '2026-12-16T12:02:00.000Z' });
}
if (action === 'renew') {
	api.renewals = (api.renewals || 0) + 1;
	if (api.renewFails && api.renewals === api.renewFails) { save(); answer(500, null); }
	if (!held || held.token !== body.token || api.lapse === api.renewals) { save(); answer(409, { holder: null, kind: null, until: null }); }
	save();
	answer(200, { until: '2026-12-16T12:04:00.000Z' });
}
if (held && held.token === body.token) delete api.locks[name];
api.released = [...(api.released || []), body.token];
save();
answer(204, null);
`;

/** A server whose live release has the lock (its key set unless `key` is ''), and stand-in scripts for each change. */
function server({ key = KEY, locks = {}, mode = 'up', freeAfter = 0 } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'env-lock-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', ID);
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'layout'), { recursive: true });
	mkdirSync(join(release, 'secrets'));
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	for (const name of ['deploy-wave.sh', 'restart.sh', 'scale.sh', 'traffic.sh', 'move-step.sh', 'rollback.sh']) {
		writeFileSync(join(release, 'bin', name), `echo "${name} ran: $*"\n`);
	}
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(join(release, 'layout', 'server.env'), 'LAYOUT_SERVER=web-1\n');
	writeFileSync(join(release, 'secrets', 'ops-lock.env'), `OPS_TOKEN=${key}\n`);
	spawnSync('ln', ['-s', release, join(root, 'current')]);
	spawnSync('ln', ['-s', release, join(root, 'previous')]);
	writeFileSync(join(dir, 'api.json'), JSON.stringify({ locks, mode, freeAfter }));
	writeFileSync(join(bin, 'docker'), DOCKER);
	writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n');
	// The renewer's long waits are short here; every other wait is none.
	writeFileSync(join(bin, 'sleep'), '#!/bin/sh\n[ "$1" -ge 30 ] && exec /bin/sleep 1\nexit 0\n');
	for (const name of ['docker', 'id', 'sleep']) chmodSync(join(bin, name), 0o755);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root, STAND_IN: dir };
	const receive = (lines) =>
		spawnSync('bash', [join(BIN, 'receive-release.sh')], { encoding: 'utf8', input: `${lines.join('\n')}\n`, env });
	const api = () => JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8'));
	const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
	return { dir, root, release, env, receive, api, read };
}

const HELD = {
	environment: { holder: 'web-2:deploy:77', kind: 'deploy', token: 'theirs', until: '2026-12-16T12:09:00.000Z' },
};

test('a restart takes the environment lock first, then the server’s, and gives it back when it ends', () => {
	const s = server();
	const run = s.receive(['restart api']);
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, /^The environment lock is held for this change\nrestart\.sh ran: api /);
	const api = s.api();
	assert.equal(api.takes.length, 1);
	assert.match(api.takes[0].holder, /^web-1:restart:\d+$/);
	assert.deepEqual({ kind: api.takes[0].kind, ttl: api.takes[0].ttlSeconds }, { kind: 'restart', ttl: 120 });
	assert.deepEqual(api.locks, {}, 'given back');
	assert.deepEqual(api.released, ['token-1']);
	assert.equal(serverLock(s.root), '', 'the server lock too');
	// The key and the token go on standard input only, never on a command line.
	assert.doesNotMatch(s.read('docker.log'), new RegExp(`${KEY}|token-1`));
	assert.match(
		s.read('docker.log'),
		/--profile ops run --rm --no-deps -T ops curl .*http:\/\/api:4000\/ops\/locks\/environment\/take/,
	);
	assert.match(s.read('configs.log'), new RegExp(`header = "Authorization: Bearer ${KEY}"`));
	// Every call names its server, under the name the API and the scaler use: each server's calls are counted apart.
	assert.match(s.read('configs.log'), /^header = "X-Ops-Server: web-1"$/m);
	for (const file of ['apps/api/src/ops/ops-key.ts', 'apps/server-scaler/src/own-server.ts'])
		assert.match(readFileSync(join(BIN, '../../..', file), 'utf8'), /_HEADER = 'x-ops-server'/, file);
});

test('a change held elsewhere: a restart, a scale and a traffic change are refused at once with the holder’s name', () => {
	const s = server({ locks: structuredClone(HELD) });
	const words =
		'Another change holds the environment: web-2:deploy:77 (deploy) until 2026-12-16T12:09:00.000Z. Try again once it has finished.';
	const restart = s.receive(['restart api']);
	assert.equal(restart.status, 1);
	assert.match(restart.stderr, new RegExp(words.replace(/[().]/g, '\\$&')));
	assert.doesNotMatch(restart.stdout, /ran/);
	for (const lines of [
		['scale api 3', 'scaler', 'p95 over 700 ms', ''],
		['traffic saha-textile-api-2 out', 'some-login[bot]', 'failing its health check'],
	]) {
		const run = s.receive(lines);
		assert.equal(run.status, 1, lines[0]);
		assert.match(run.stderr, /Another change holds the environment: web-2:deploy:77/);
	}
	assert.match(s.api().takes[1].holder, /^web-1:scale:scaler:\d+$/);
	assert.match(s.api().takes[2].holder, /^web-1:traffic:some-login-bot-:\d+$/);
	assert.equal(s.api().locks.environment.holder, 'web-2:deploy:77', 'theirs is untouched');
	assert.equal(serverLock(s.root), '');
	// A busy operations address refuses too.
	const busy = server({ mode: 'busy' });
	assert.match(busy.receive(['restart api']).stderr, /the API's operations address is busy/);
});

test('a deploy step waits for the lock, and takes it once the other change ends', () => {
	const s = server({ locks: structuredClone(HELD), freeAfter: 3 });
	for (const lines of [[`wave ${ID} apps`], [`undo ${ID}`], ['retire'], ['move redis copy'], ['rollback']]) {
		s.receive(lines);
	}
	const api = s.api();
	assert.deepEqual(
		api.takes.map((take) => take.kind),
		['deploy', 'deploy', 'deploy', 'deploy', 'deploy', 'deploy', 'move', 'deploy'],
	);
	assert.match(s.read('docker.log'), /locks\/environment\/take/);
	// Held for longer than a deploy waits: it gives up after 600 seconds of asking (ENV_LOCK_POLL apart).
	const stuck = server({ locks: structuredClone(HELD) });
	const run = spawnSync('bash', [join(BIN, 'receive-release.sh')], {
		encoding: 'utf8',
		input: `wave ${ID} apps\n`,
		env: { ...stuck.env, ENV_LOCK_POLL: '300' },
	});
	assert.equal(run.status, 1);
	assert.match(run.stderr, /Another change holds the environment: web-2:deploy:77/);
	assert.equal(stuck.api().takes.length, 3, 'asked at 0, 300 and 600 seconds');
});

test('no lock to take: no key, an API without the address, an API that does not answer; a release before the lock', () => {
	const none = server({ key: '' });
	const quiet = none.receive(['restart api']);
	assert.equal(quiet.status, 0, quiet.stderr);
	assert.equal(quiet.stdout.split('\n')[0], `restart.sh ran: api ${none.release}`);
	assert.equal(none.read('docker.log'), '');
	const missing = server({ mode: 'missing' });
	assert.match(
		missing.receive(['restart api']).stdout,
		/^The environment lock is not set up in the API: this server's own lock only\.\nrestart\.sh ran/,
	);
	for (const mode of ['down', 'broken']) {
		const away = server({ mode });
		const run = away.receive(['restart api']);
		assert.equal(run.status, 0, run.stderr);
		assert.match(
			run.stderr,
			new RegExp(
				`WARNING: The environment lock could not be reached \\(answer ${mode === 'down' ? '000' : '500'}\\): this server's own lock only\\.`,
			),
		);
	}
	const old = server();
	spawnSync('rm', [join(old.release, 'bin', 'env-lock.sh')]);
	assert.equal(old.receive(['restart api']).status, 0);
	assert.equal(old.read('docker.log'), '');
	// A server with no live release yet has nothing to ask.
	const fresh = server();
	spawnSync('rm', [join(fresh.root, 'current')]);
	assert.match(fresh.receive(['restart api']).stderr, /Nothing runs here/);
	assert.equal(fresh.read('docker.log'), '');
});

test('the renewer keeps the lock while the change runs, warns when it cannot, and stops when it is lost or the run ends', () => {
	const s = server();
	const renew = (setup, script) =>
		spawnSync('bash', ['-c', `source "${join(s.release, 'bin', 'env-lock.sh')}"\n${script}`], {
			encoding: 'utf8',
			env: { ...s.env, ENV_LOCK_TTL: '3' },
		});
	const api = s.api();
	writeFileSync(
		join(s.dir, 'api.json'),
		JSON.stringify({ ...api, locks: { environment: { token: 't1', holder: 'x' } }, renewFails: 2, lapse: 3 }),
	);
	const run = renew(null, `env_lock_renewer "${s.release}" environment t1 $$`);
	assert.equal(run.status, 0, run.stderr);
	assert.equal(s.api().renewals, 3);
	assert.match(
		run.stderr,
		/WARNING: The environment lock could not be renewed this time\.\nWARNING: The environment lock lapsed while this change ran: another change may start before it ends\.\n$/,
	);
	// The run it renews for is gone: it stops without asking.
	const gone = renew(null, `env_lock_renewer "${s.release}" environment t1 999999`);
	assert.equal(gone.status, 0);
	assert.equal(s.api().renewals, 3);
	// Giving back with nothing held asks nothing; a held lock's renewer is stopped first.
	const back = renew(
		null,
		`env_lock_release; env_lock_take "${s.release}" backup backup b:1 0; env_lock_release; echo "renewer \${ENV_LOCK_RENEWER:-stopped}"`,
	);
	assert.match(back.stdout, /The backup lock is held for this change\nrenewer stopped\n/);
	assert.deepEqual(s.api().released.at(-1).length > 0, true);
	// The holder's name: this server, the change, who asked, this run; a server with no layout uses its host name.
	assert.match(renew(null, `env_lock_holder "${s.release}" scale 'ann[bot]'`).stdout, /^web-1:scale:ann-bot-:\d+$/);
	// A long name is cut at the 160 characters the API takes, and ends there: no line break after it on any system.
	assert.equal(
		renew(null, `env_lock_holder "${s.release}" scale "${'x'.repeat(300)}"`).stdout,
		`web-1:scale:${'x'.repeat(148)}`,
	);
	spawnSync('rm', [join(s.release, 'layout', 'server.env')]);
	assert.match(renew(null, `env_lock_holder "${s.release}" deploy`).stdout, /^[A-Za-z0-9._-]+:deploy:\d+$/);
});

test('every server of a shop environment gets the API’s operations key for the lock, and reaches the API', () => {
	const dir = mkdtempSync(join(tmpdir(), 'env-lock-split-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(
		join(release, 'secrets', 'api.env'),
		`OPS_TOKEN=${KEY}\nMONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\n`,
	);
	writeFileSync(join(release, 'secrets', 'meilisearch.toml'), 'master_key = "0123456789abcdef0123"\n');
	const layout = /** @type {import('./layout/layout.mjs').Layout} */ (
		loadLayout({
			root: ROOT,
			environment: 'production',
			file: join(ROOT, 'docker/production/layouts/examples/apart.yaml'),
		}).layout
	);
	const plan = buildPlan(layout);
	const cache = /** @type {import('./layout/plan.mjs').ServerPlan} */ (
		plan.servers.find((one) => one.name === 'cache-1')
	);
	assert.deepEqual(
		cache.outbound.map((out) => `${out.part}@${out.server}`),
		['api@app-1'],
	);
	const out = join(dir, 'cache-1');
	writeServerRelease({
		release,
		plan,
		server: cache,
		copies: layout.copies,
		layoutText: 'x\n',
		out,
		addresses: Object.fromEntries(plan.servers.map((one, index) => [one.name, `10.0.0.${index + 1}`])),
		certificate: { ca: 'CA\n', cert: 'CERT\n', key: 'KEY\n' },
		root: ROOT,
	});
	assert.equal(envLines(readFileSync(join(out, 'secrets', 'ops-lock.env'), 'utf8')).get('OPS_TOKEN'), KEY);
	// The tools environment has no API, so no key and no lock.
	const tools = /** @type {import('./layout/layout.mjs').Layout} */ (
		loadLayout({
			root: ROOT,
			environment: 'tools',
			file: join(ROOT, 'docker/production/layouts/examples/tools.yaml'),
		}).layout
	);
	const toolsPlan = buildPlan(tools);
	const toolsOut = join(dir, 'tools');
	writeServerRelease({
		release,
		plan: toolsPlan,
		server: toolsPlan.servers[0],
		copies: tools.copies,
		layoutText: 'x\n',
		out: toolsOut,
		root: ROOT,
	});
	assert.ok(!existsSync(join(toolsOut, 'secrets', 'ops-lock.env')));
});
