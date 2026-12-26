import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const MARK = 'zzmadeup';
const DIGEST = `@sha256:${'a'.repeat(64)}`;
const ID = '20261206-120000-0123abcd';
const ADDRESSES = {
	'web-1': '10.0.0.11',
	'app-1': '10.0.0.12',
	'db-1': '10.0.0.21',
	'db-2': '10.0.0.22',
	'saha-textile-production': '10.0.0.5',
};

/**
 * A checkout with no node_modules, as the deploy job has, plus a stand-in `ssh` and `infisical` on PATH.
 * The ssh stand-in logs every request (host, first line) to calls.log, answers `status` and `layout` from
 * answers/<host>.status and answers/<host>.layout, and fails a request listed in answers/fail.
 */
function bench({ layout, layoutText, tls = true } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'deploy-layout-'));
	const repo = join(dir, 'repo');
	for (const part of [
		'scripts/deploy',
		'scripts/secrets',
		'scripts/server',
		'docker/production',
		'docker/infisical',
		'docker/release-console-agent',
	]) {
		cpSync(join(ROOT, part), join(repo, part), { recursive: true });
	}
	for (const file of ['package.json', 'scripts/india-time.mjs']) cpSync(join(ROOT, file), join(repo, file));
	if (layout)
		writeFileSync(
			join(repo, 'docker/production/layouts/production.yaml'),
			readFileSync(join(ROOT, 'docker/production/layouts/examples', `${layout}.yaml`), 'utf8'),
		);
	if (layoutText) writeFileSync(join(repo, 'docker/production/layouts/production.yaml'), layoutText);
	const bin = join(dir, 'bin');
	const answers = join(dir, 'answers');
	mkdirSync(bin);
	mkdirSync(answers);
	writeFileSync(
		join(bin, 'ssh'),
		`#!/usr/bin/env bash
host="\${@: -1}"
IFS= read -r line
printf '%s|%s\\n' "$host" "$line" >>"${answers}/../calls.log"
if [[ "$line" == release* ]]; then cat >/dev/null; fi
if [[ -f "${answers}/fail" ]] && grep -qxF "$host|$line" "${answers}/fail"; then echo "stand-in: $line failed" >&2; exit 1; fi
if [[ -f "${answers}/hang" ]] && grep -qxF "$host|$line" "${answers}/hang"; then exec sleep 30; fi
if [[ -f "${answers}/slow" ]] && grep -qxF "$host|$line" "${answers}/slow"; then sleep 2; fi
case "$line" in
status) [[ -f "${answers}/$host.status" ]] || exit 255; cat "${answers}/$host.status" ;;
layout) [[ -f "${answers}/$host.layout" ]] || exit 1; cat "${answers}/$host.layout" ;;
'move '*) [[ -f "${answers}/$host.$line" ]] && cat "${answers}/$host.$line" || echo "$line ok" ;;
*) echo "$host: $line done" ;;
esac
`,
	);
	const tlsDir = join(dir, 'tls');
	spawnSync('bash', [join(ROOT, 'scripts/deploy/internal-tls.sh'), 'ca', tlsDir, 'production']);
	const folders = {};
	for (const [server, address] of Object.entries(ADDRESSES)) {
		folders[`/servers/${server}`] = {
			SSH_HOST: `${server}.ssh.${MARK}.test`,
			SSH_KNOWN_HOSTS: `${server} ssh-ed25519 AAAA`,
			PRIVATE_IP: address,
			DEPLOY_SSH_KEY: `${MARK}key`,
		};
	}
	if (tls)
		folders['/internal-tls'] = {
			CA_CERT: readFileSync(join(tlsDir, 'ca.pem'), 'utf8'),
			CA_KEY: readFileSync(join(tlsDir, 'ca.key'), 'utf8'),
		};
	writeFileSync(join(dir, 'folders.json'), JSON.stringify(folders));
	writeFileSync(
		join(bin, 'infisical'),
		`#!/usr/bin/env node
const folders = require(${JSON.stringify(join(dir, 'folders.json'))});
const path = process.argv[process.argv.indexOf('--path') + 1];
if (!folders[path]) { console.error('Folder not found'); process.exit(1); }
console.log(JSON.stringify(Object.entries(folders[path]).map(([key, value]) => ({ key, value }))));
`,
	);
	chmodSync(join(bin, 'ssh'), 0o755);
	chmodSync(join(bin, 'infisical'), 0o755);
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(join(release, 'release.env'), `API_IMAGE=registry.test/api${DIGEST}\n`);
	writeFileSync(
		join(release, 'secrets', 'api.env'),
		'MONGODB_HOST=mongo\nMONGODB_DB_NAME=saha_textile_prod\nMONGODB_USERNAME=app\n',
	);
	writeFileSync(join(release, 'secrets', 'meilisearch.toml'), `master_key = "${MARK}-master"\n`);
	const sshDir = join(dir, 'ssh');
	mkdirSync(sshDir);
	writeFileSync(join(sshDir, 'config'), 'Host server\n  HostName example.test\n');
	const status = (host, lines) => writeFileSync(join(answers, `${host}.status`), `${lines.join('\n')}\n`);
	const run = (args, env = {}, script = 'deploy-layout.sh') =>
		spawnSync('bash', [join(repo, 'scripts/deploy', script), ...args], {
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				GHCR_USER: 'bot',
				GHCR_TOKEN: `${MARK}token`,
				WORK: join(dir, 'work'),
				...env,
			},
		});
	const calls = () =>
		existsSync(join(dir, 'calls.log')) ? readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n') : [];
	return { dir, repo, answers, release, sshDir, status, run, calls };
}

test('one server: the plan, then the release shipped once, as before', () => {
	const b = bench();
	const plan = b.run(['plan', 'production']);
	assert.equal(plan.status, 0, plan.stderr);
	assert.match(plan.stdout, /no layout file/);
	const deployed = b.run(['deploy', 'production', b.release, ID], { SSH_DIR: b.sshDir });
	assert.equal(deployed.status, 0, deployed.stderr);
	assert.deepEqual(b.calls(), [`server|release ${ID}`]);
	assert.ok(existsSync(join(b.dir, 'work/servers/saha-textile-production/compose.yaml')));
	assert.ok(!`${deployed.stdout}${deployed.stderr}`.includes(MARK));
	const back = b.run(['rollback', 'production'], { SSH_DIR: b.sshDir, WORK: join(b.dir, 'work2') });
	assert.equal(back.status, 0, back.stderr);
	assert.equal(b.calls().at(-1), 'server|rollback');
	// Without the job's one-server config, the server's own /servers folder gives the way in.
	const own = b.run(['rollback', 'production'], { WORK: join(b.dir, 'work3') });
	assert.equal(own.status, 0, own.stderr);
	assert.equal(b.calls().at(-1), 'saha-textile-production|rollback');
	const shipped = b.run(['deploy', 'production', b.release, '20261206-120001-0123abcd'], {
		WORK: join(b.dir, 'work4'),
	});
	assert.equal(shipped.status, 0, shipped.stderr);
	assert.equal(b.calls().at(-1), 'saha-textile-production|release 20261206-120001-0123abcd');
	assert.match(b.run(['deploy', 'production', b.release, 'nope']).stderr, /release id is not valid/);
	assert.match(b.run(['other', 'production']).stderr, /Usage/);
});

test('several servers: facts, a release each, the waves in order, then live', () => {
	const b = bench({ layout: 'grouped' });
	for (const host of ['web-1', 'app-1'])
		b.status(host, ['reachable', 'current none', 'previous none', 'disk-free-gb 40']);
	b.status('db-1', ['reachable', 'current none', 'previous none', 'disk-free-gb 90']);
	const plan = b.run(['plan', 'production']);
	assert.equal(plan.status, 0, plan.stderr);
	assert.match(plan.stdout, /Plan: go\./);
	const deployed = b.run(['deploy', 'production', b.release, ID], { WORK: join(b.dir, 'w1') });
	assert.equal(deployed.status, 0, deployed.stderr);
	assert.deepEqual(b.calls().slice(-12), [
		`web-1|release ${ID}`,
		`app-1|release ${ID}`,
		`db-1|release ${ID}`,
		`db-1|wave ${ID} data`,
		`app-1|wave ${ID} steps`,
		`app-1|wave ${ID} apps`,
		`web-1|wave ${ID} apps`,
		`web-1|wave ${ID} edges`,
		`app-1|wave ${ID} edges`,
		`web-1|wave ${ID} live`,
		`app-1|wave ${ID} live`,
		`db-1|wave ${ID} live`,
	]);
	assert.match(deployed.stdout, /Release is live on every server\./);
	// The wave markers the console's Live deploy reads (brief A7, P9): the waves to come, then each server's.
	assert.match(
		deployed.stdout,
		/^Waves: 1 · data servers: db-1 \| 2 · release steps: app-1 \| 3 · apps: app-1, web-1 \| 4 · edges: web-1, app-1$/m,
	);
	const marks = deployed.stdout.split('\n').filter((line) => line.startsWith('Wave '));
	assert.deepEqual(marks.slice(0, 4), [
		'Wave 1 · data servers · db-1: starting',
		'Wave 1 · data servers · db-1: done',
		'Wave 2 · release steps · app-1: starting',
		'Wave 2 · release steps · app-1: done',
	]);
	assert.equal(marks.at(-1), 'Wave 4 · edges · app-1: done');
	assert.ok(!`${deployed.stdout}${deployed.stderr}`.includes(MARK));
	assert.ok(!`${deployed.stdout}${deployed.stderr}`.includes('10.0.0.'));
});

test('in steps, as deploy.yml runs it: ship, one wave kind at a time, then live (brief A7, P9)', () => {
	const b = bench({ layout: 'grouped' });
	for (const host of ['web-1', 'app-1', 'db-1'])
		b.status(host, ['reachable', 'current none', 'previous none', 'disk-free-gb 90']);
	const work = { WORK: join(b.dir, 'steps'), GITHUB_OUTPUT: join(b.dir, 'github-output') };
	writeFileSync(work.GITHUB_OUTPUT, '');
	const shipped = b.run(['ship', 'production', b.release, ID], work);
	assert.equal(shipped.status, 0, shipped.stderr);
	assert.equal(readFileSync(work.GITHUB_OUTPUT, 'utf8'), 'waves=data,steps,apps,edges\n');
	assert.ok(!b.calls().some((call) => call.includes('wave')), 'ship runs no wave');
	for (const kind of ['data', 'steps', 'apps', 'edges']) {
		const wave = b.run(['wave', 'production', ID, kind], work);
		assert.equal(wave.status, 0, wave.stderr);
	}
	const live = b.run(['live', 'production', ID], work);
	assert.equal(live.status, 0, live.stderr);
	assert.match(live.stdout, /Release is live on every server\./);
	assert.deepEqual(b.calls().slice(-9), [
		`db-1|wave ${ID} data`,
		`app-1|wave ${ID} steps`,
		`app-1|wave ${ID} apps`,
		`web-1|wave ${ID} apps`,
		`web-1|wave ${ID} edges`,
		`app-1|wave ${ID} edges`,
		`web-1|wave ${ID} live`,
		`app-1|wave ${ID} live`,
		`db-1|wave ${ID} live`,
	]);
	// A later wave that fails puts back every server an earlier step changed, in reverse order.
	const again = { ...work, WORK: join(b.dir, 'steps-2') };
	assert.equal(b.run(['ship', 'production', b.release, ID], again).status, 0);
	for (const kind of ['data', 'steps', 'apps'])
		assert.equal(b.run(['wave', 'production', ID, kind], again).status, 0);
	writeFileSync(join(b.answers, 'fail'), `app-1|wave ${ID} edges\n`);
	const failed = b.run(['wave', 'production', ID, 'edges'], again);
	assert.equal(failed.status, 1);
	assert.match(failed.stdout, /^Wave 4 · edges · app-1: failed$/m);
	assert.deepEqual(b.calls().slice(-3), [`web-1|undo ${ID}`, `app-1|undo ${ID}`, `db-1|undo ${ID}`]);
	// deploy.yml's last step then finds nothing left to put back.
	const after = b.run(['put-back', 'production', ID], again);
	assert.equal(after.status, 0, after.stderr);
	assert.match(after.stdout, /No server had changed: nothing to put back\./);
	// Refusals: an unknown wave, a wave or live with nothing shipped, one server's ship names no waves.
	assert.match(b.run(['wave', 'production', ID, 'retire'], work).stderr, /Name the wave: data, steps, apps or edges/);
	const fresh = { WORK: join(b.dir, 'nothing') };
	assert.match(b.run(['wave', 'production', ID, 'data'], fresh).stderr, /run ship first/);
	assert.match(b.run(['live', 'production', ID], fresh).stderr, /run ship first/);
	const one = bench();
	const out = join(one.dir, 'github-output');
	writeFileSync(out, '');
	const single = one.run(['ship', 'production', one.release, ID], { SSH_DIR: one.sshDir, GITHUB_OUTPUT: out });
	assert.equal(single.status, 0, single.stderr);
	assert.equal(readFileSync(out, 'utf8'), 'waves=\n');
	assert.deepEqual(one.calls(), [`server|release ${ID}`]);
	// Without GitHub's output file (by hand), ship still writes the kinds for the steps that follow.
	const byHand = one.run(['ship', 'production', one.release, ID], {
		SSH_DIR: one.sshDir,
		GITHUB_OUTPUT: '',
		WORK: join(one.dir, 'by-hand'),
	});
	assert.equal(byHand.status, 0, byHand.stderr);
});

test('put-back: a hung, crashed or cancelled wave step puts back what changed; who could not be put back is named', () => {
	const b = bench({ layout: 'grouped' });
	for (const host of ['web-1', 'app-1', 'db-1'])
		b.status(host, ['reachable', 'current none', 'previous none', 'disk-free-gb 90']);
	const work = { WORK: join(b.dir, 'put-back'), GITHUB_OUTPUT: '' };
	assert.equal(b.run(['ship', 'production', b.release, ID], work).status, 0);
	assert.equal(b.run(['wave', 'production', ID, 'data'], work).status, 0);
	// A request that hangs ends at ASK_TIMEOUT_SECONDS, as a failed wave: the servers are put back at once.
	writeFileSync(join(b.answers, 'hang'), `app-1|wave ${ID} steps\n`);
	const hung = b.run(['wave', 'production', ID, 'steps'], { ...work, ASK_TIMEOUT_SECONDS: '1' });
	assert.equal(hung.status, 1);
	assert.match(hung.stdout, /^Wave 2 · release steps · app-1: failed$/m);
	assert.deepEqual(b.calls().slice(-2), [`app-1|undo ${ID}`, `db-1|undo ${ID}`]);
	rmSync(join(b.answers, 'hang'));
	// A step that crashed or was cancelled mid-wave leaves its servers listed: put-back takes them back.
	const crashed = { ...work, WORK: join(b.dir, 'put-back-2') };
	assert.equal(b.run(['ship', 'production', b.release, ID], crashed).status, 0);
	assert.equal(b.run(['wave', 'production', ID, 'data'], crashed).status, 0);
	writeFileSync(join(b.answers, 'fail'), `db-1|undo ${ID}\n`);
	const refused = b.run(['put-back', 'production', ID], crashed);
	assert.equal(refused.status, 1);
	// The last line names the server that was not put back, never "every server was put back".
	assert.match(refused.stderr, /^FAILED: The release did not go live, and db-1 could not be put back: use SSH\.$/m);
	assert.doesNotMatch(refused.stderr, /Every server/);
	rmSync(join(b.answers, 'fail'));
	const retried = b.run(['put-back', 'production', ID], crashed);
	assert.equal(retried.status, 0, retried.stderr);
	assert.match(retried.stdout, /Every server that changed was put back\./);
	assert.equal(b.calls().at(-1), `db-1|undo ${ID}`);
	// A failed wave whose put-back fails too names every server left, in the order they changed.
	const both = { ...work, WORK: join(b.dir, 'put-back-3') };
	assert.equal(b.run(['ship', 'production', b.release, ID], both).status, 0);
	for (const kind of ['data', 'steps']) assert.equal(b.run(['wave', 'production', ID, kind], both).status, 0);
	writeFileSync(
		join(b.answers, 'fail'),
		`app-1|wave ${ID} apps\napp-1|undo ${ID}\ndb-1|undo ${ID}\nweb-1|undo ${ID}\n`,
	);
	const worst = b.run(['wave', 'production', ID, 'apps'], both);
	assert.match(
		worst.stderr,
		/^FAILED: The release did not go live, and db-1 and app-1 could not be put back: use SSH\.$/m,
	);
	assert.equal(readFileSync(join(both.WORK, 'touched.txt'), 'utf8'), 'db-1\napp-1\n', 'kept for another try');
	rmSync(join(b.answers, 'fail'));
	// Once the servers were going live nothing is put back: some may already run the release.
	const live = { ...work, WORK: join(b.dir, 'put-back-4') };
	assert.equal(b.run(['ship', 'production', b.release, ID], live).status, 0);
	for (const kind of ['data', 'steps', 'apps', 'edges'])
		assert.equal(b.run(['wave', 'production', ID, kind], live).status, 0);
	writeFileSync(join(b.answers, 'fail'), `web-1|wave ${ID} live\n`);
	assert.equal(b.run(['live', 'production', ID], live).status, 1);
	const going = b.run(['put-back', 'production', ID], live);
	assert.match(
		going.stderr,
		/stopped while the servers were going live, so nothing was put back: check db-1, app-1 and web-1 with SSH/,
	);
});

test('several servers: a failed wave puts back every server that changed, in reverse order', () => {
	const b = bench({ layout: 'grouped' });
	for (const host of ['web-1', 'app-1', 'db-1'])
		b.status(host, ['reachable', 'current 20261201-000000-00000000', 'previous none']);
	writeFileSync(
		join(b.answers, 'db-1.layout'),
		readFileSync(join(ROOT, 'docker/production/layouts/examples/grouped.yaml'), 'utf8'),
	);
	writeFileSync(join(b.answers, 'fail'), `web-1|wave ${ID} apps\n`);
	const failed = b.run(['deploy', 'production', b.release, ID]);
	assert.equal(failed.status, 1);
	assert.match(failed.stderr, /did not go live\. Every server that changed was put back\./);
	assert.match(failed.stdout, /^Wave 3 · apps · web-1: failed$/m);
	assert.doesNotMatch(failed.stdout, /Wave 4 · edges/);
	assert.deepEqual(b.calls().slice(-4), [
		`web-1|wave ${ID} apps`,
		`web-1|undo ${ID}`,
		`app-1|undo ${ID}`,
		`db-1|undo ${ID}`,
	]);
	writeFileSync(join(b.answers, 'fail'), `app-1|undo ${ID}\nweb-1|wave ${ID} apps\n`);
	const worse = b.run(['deploy', 'production', b.release, ID], { WORK: join(b.dir, 'w2') });
	assert.match(worse.stdout, /app-1 could not be put back: use SSH\./);
	writeFileSync(join(b.answers, 'fail'), `web-1|release ${ID}\n`);
	assert.match(
		b.run(['deploy', 'production', b.release, ID], { WORK: join(b.dir, 'w3') }).stderr,
		/web-1 did not take its release\. Nothing has changed on any server\./,
	);
	writeFileSync(join(b.answers, 'fail'), `db-1|wave ${ID} live\n`);
	assert.match(
		b.run(['deploy', 'production', b.release, ID], { WORK: join(b.dir, 'w4') }).stderr,
		/did not finish going live: db-1/,
	);
});

test('several servers: a plan that stops deploys nothing; servers that left are reached and retired', () => {
	const b = bench({ layout: 'grouped' });
	b.status('web-1', ['unreachable']);
	b.status('app-1', ['reachable', 'current none']);
	b.status('db-1', ['reachable', 'current none']);
	const stopped = b.run(['deploy', 'production', b.release, ID]);
	assert.equal(stopped.status, 1);
	assert.match(stopped.stdout, /web-1 cannot be reached/);
	assert.ok(!b.calls().some((call) => call.includes('release ')));

	const c = bench({ layout: 'grouped' });
	for (const host of ['web-1', 'app-1', 'db-1'])
		c.status(host, ['reachable', 'current 20261201-000000-00000000', 'previous none']);
	c.status('saha-textile-production', ['reachable', 'current 20261130-000000-00000000']);
	writeFileSync(
		join(c.answers, 'web-1.layout'),
		readFileSync(join(ROOT, 'docker/production/layouts/examples/one-server.yaml'), 'utf8'),
	);
	const moved = c.run(['deploy', 'production', c.release, ID]);
	assert.equal(moved.status, 0, moved.stderr);
	assert.ok(c.calls().includes(`saha-textile-production|wave ${ID} edges`), 'it forwards for this release');
	assert.ok(c.calls().includes('saha-textile-production|status'));

	const d = bench({ layout: 'grouped' });
	for (const host of ['web-1', 'db-1'])
		d.status(host, ['reachable', 'current 20261201-000000-00000000', 'previous none']);
	d.status('app-1', ['reachable', 'current 20261201-000000-00000000', 'running mongo', 'data-gb mongo 3.0']);
	writeFileSync(
		join(d.answers, 'web-1.layout'),
		readFileSync(join(ROOT, 'docker/production/layouts/examples/api-with-database.yaml'), 'utf8').replace(
			'core-1',
			'app-1',
		),
	);
	writeFileSync(join(d.answers, 'fail'), 'never\n');
	const retired = d.run(['deploy', 'production', d.release, ID]);
	assert.equal(retired.status, 1, 'data moves first');
	assert.match(retired.stdout, /move it first/);
});

test('several servers: rollback takes back every server that ran the newest release, in reverse order', () => {
	const b = bench({ layout: 'grouped' });
	b.status('web-1', ['reachable', `current ${ID}`, 'previous 20261201-000000-00000000']);
	b.status('app-1', ['reachable', `current ${ID}`, 'previous none']);
	b.status('db-1', ['reachable', 'current 20261201-000000-00000000', 'previous none']);
	const back = b.run(['rollback', 'production']);
	assert.equal(back.status, 0, back.stderr);
	assert.deepEqual(b.calls().slice(-2), ['app-1|retire', 'web-1|rollback']);
	writeFileSync(join(b.answers, 'fail'), 'web-1|rollback\n');
	assert.match(b.run(['rollback', 'production'], { WORK: join(b.dir, 'w2') }).stderr, /did not roll back: web-1/);
	for (const host of ['web-1', 'app-1', 'db-1']) b.status(host, ['reachable', 'current none']);
	assert.match(b.run(['rollback', 'production'], { WORK: join(b.dir, 'w3') }).stderr, /No server has a live release/);
});

test('the deploy needs the internal authority for several servers', () => {
	const b = bench({ layout: 'grouped', tls: false });
	for (const host of ['web-1', 'app-1', 'db-1']) b.status(host, ['reachable', 'current none']);
	const refused = b.run(['deploy', 'production', b.release, ID]);
	assert.notEqual(refused.status, 0);
	assert.match(refused.stderr, /need the internal authority/);
});

/** A layout that moves mongo from db-1 (the grouped layout's database server) to a new db-2. */
const MOVED = readFileSync(join(ROOT, 'docker/production/layouts/examples/grouped.yaml'), 'utf8').replace(
	/ {2}db-1: \{[^}]*\}/,
	'  db-1: { region: blr1, size: s-4vcpu-8gb, parts: [redis, search], volume: 100 }\n  db-2: { region: blr1, size: s-4vcpu-8gb, parts: [mongo], volume: 100 }',
);
const QUICK = { MOVE_WATCH_SECONDS: '1', MOVE_POLL_SECONDS: '0', MOVE_WATCH_POLL_SECONDS: '0' };

/** A bench where the live layout is the grouped one, and this commit's layout puts <part> on db-2. */
function moveBench(part = 'mongo') {
	const text = MOVED.replace(
		'parts: [redis, search]',
		`parts: [${['mongo', 'redis', 'search'].filter((p) => p !== part).join(', ')}]`,
	).replace('parts: [mongo]', `parts: [${part}]`);
	const b = bench({ layoutText: text });
	b.status('web-1', ['reachable', 'current 20261201-000000-00000000']);
	b.status('app-1', ['reachable', 'current 20261201-000000-00000000', 'previous none']);
	b.status('db-1', [
		'reachable',
		'current 20261201-000000-00000000',
		'running mongo',
		'image mongo mongo:9.0.4',
		'data-gb mongo 3.0',
		'running redis',
		'running search',
	]);
	b.status('db-2', ['reachable', 'current none', 'disk-free-gb 90']);
	writeFileSync(
		join(b.answers, 'db-1.layout'),
		readFileSync(join(ROOT, 'docker/production/layouts/examples/grouped.yaml'), 'utf8'),
	);
	// The old copy takes over again when put back (a put back checks it before it stops the new one).
	writeFileSync(join(b.answers, 'db-1.move mongo primary'), 'primary yes\n');
	writeFileSync(join(b.answers, 'db-1.move redis master'), 'master yes\n');
	// The new Redis copy, once promoted, says so when a put back asks whether it took over.
	writeFileSync(join(b.answers, 'db-2.move redis master'), 'master yes\n');
	let runs = 0;
	const move = (args, env = {}) =>
		b.run(
			['production', part, ...args],
			{ ...QUICK, WORK: join(b.dir, `move-${(runs += 1)}`), ...env },
			'move-part.sh',
		);
	return { ...b, move };
}

test('move-part: mongo, every step in order, on the server each belongs to', () => {
	const b = moveBench('mongo');
	const moved = b.move([b.release, ID]);
	assert.equal(moved.status, 0, moved.stderr);
	// The watch asks for the API's health again and again; once is enough here.
	const steps = b
		.calls()
		.filter((call, at, all) => !call.endsWith('|status') && !call.endsWith('|layout') && all.indexOf(call) === at);
	const member = (server) => `${server}.mongo.production.internal:27017`;
	assert.deepEqual(
		steps.filter((call) => call.includes('|move ')),
		[
			'db-1|move mongo backup',
			`db-1|move mongo add=${member('db-2')}`,
			`db-1|move mongo caught-up=${member('db-2')}`,
			'db-1|move mongo counts=saha_textile_prod',
			'db-2|move mongo counts=saha_textile_prod',
			`db-1|move mongo handover=${member('db-2')}`,
			`db-2|move mongo demote=${member('db-1')}`,
			'app-1|move mongo health',
			`db-2|move mongo remove=${member('db-1')}`,
			'db-1|move mongo stop',
			// The new server runs mongo now: any stale "kept" marker there goes (review R6 A9).
			'db-2|move mongo forget',
		],
	);
	assert.deepEqual(
		steps
			.filter((call) => /\|wave \S+ (join|link)$/.test(call))
			.map((call) => call.replace(/\d{8}-\d{6}-[0-9a-f]{8} /, '')),
		['db-2|wave join', 'db-1|wave join', 'db-2|wave link', 'app-1|wave link', 'db-1|wave link'],
	);
	assert.match(moved.stdout, /Moved: mongo runs on db-2\. Now deploy this commit/);
	assert.ok(!`${moved.stdout}${moved.stderr}`.includes(MARK));
});

test('move-part: each request has the bound that fits it; a long backup or copy is not cut at the deploy’s', () => {
	const b = moveBench('mongo');
	const member = 'db-2.mongo.production.internal:27017';
	// The backup and each look at the copy take longer than the deploy's bound (here 1 s, in production 30 minutes):
	// the backup has MOVE_LONG_SECONDS and each look MOVE_LOOK_SECONDS, so the move goes on.
	writeFileSync(join(b.answers, 'slow'), `db-1|move mongo backup\ndb-1|move mongo caught-up=${member}\n`);
	const moved = b.move([b.release, ID], { ASK_TIMEOUT_SECONDS: '1' });
	assert.equal(moved.status, 0, moved.stderr);
	assert.match(moved.stdout, /Moved: mongo runs on db-2\./);
	// Each bound is the request's own: a backup longer than MOVE_LONG_SECONDS fails the move before anything moved.
	const cut = b.move([b.release, ID], { MOVE_LONG_SECONDS: '1' });
	assert.equal(cut.status, 1);
	assert.match(cut.stderr, /The backup did not finish: nothing was moved\./);
});

test('move-part: redis follows, pauses the jobs, and is promoted; search is rebuilt after the switch', () => {
	const redis = moveBench('redis');
	redis.status('db-1', [
		'reachable',
		'current 20261201-000000-00000000',
		'running mongo',
		'running redis',
		'image redis redis:8.8.4-alpine',
		'running search',
	]);
	const moved = redis.move([redis.release, ID]);
	assert.equal(moved.status, 0, moved.stderr);
	const steps = redis.calls().filter((call) => call.includes('|move '));
	assert.deepEqual(steps.slice(0, 5), [
		'db-1|move redis backup',
		'db-2|move redis follow=db-1.redis.production.internal:6379',
		'db-2|move redis synced',
		// Verify: still in step just before the switch (the keys are compared there, with writes paused).
		'db-2|move redis synced',
		'web-1|move redis workers-stop',
	]);
	assert.match(moved.stdout, /Verify: db-2 is in step with db-1; the keys are compared at the switch/);
	assert.match(moved.stdout, /Switch: the same keys on both; the apps reconnect/);
	assert.ok(steps.includes('db-2|move redis promote'));
	assert.ok(steps.includes('app-1|move redis workers-start'));
	const search = moveBench('search');
	const built = search.move([search.release, ID]);
	assert.equal(built.status, 0, built.stderr);
	assert.ok(search.calls().includes('app-1|move search rebuild'));
	// Before the switch, the new search server must answer its own health check.
	assert.ok(search.calls().includes('db-2|move search ready'));
	assert.match(built.stdout, /Verify: search answers on db-2/);
	writeFileSync(join(search.answers, 'fail'), 'db-2|move search ready\n');
	const unready = search.move([search.release, ID], { MOVE_READY_SECONDS: '0' });
	assert.equal(unready.status, 1);
	assert.match(unready.stderr, /The copy did not complete\. Nothing has moved/);
	// A new copy that is not kept stops without the 7-day marker (review R6 A9).
	assert.equal(search.calls().at(-1), 'db-2|move search drop');
});

/** One stage at a time, as deploy.yml's steps run them, all in one WORK (round-7 brief part C). */
function stages(b, part, work) {
	return (stage, env = {}) =>
		b.run(['production', part, b.release, ID, '--step', stage], { ...QUICK, WORK: work, ...env }, 'move-part.sh');
}

test('move-part --step: each stage its own run, sharing what the check found; put-back after a failure', () => {
	const b = moveBench('redis');
	b.status('db-1', [
		'reachable',
		'current 20261201-000000-00000000',
		'running mongo',
		'running redis',
		'running search',
	]);
	const work = join(b.dir, 'staged');
	const stage = stages(b, 'redis', work);
	// Nothing checked yet: a later stage refuses, put-back has nothing to do, an unknown stage is named.
	assert.match(stage('backup').stderr, /The move was not checked: its check stage runs first/);
	const never = stage('put-back');
	assert.equal(never.status, 0, never.stderr);
	assert.match(never.stdout, /the move never began, so there is nothing to put back/);
	assert.match(stage('jump').stderr, /jump is not a stage of a move/);
	assert.match(
		b.run(['production', 'redis', b.release, ID, '--step'], QUICK, 'move-part.sh').stderr,
		/Nothing is not a stage of a move/,
	);
	assert.match(
		stage('check', {}).stdout,
		/Check: db-2 answers, has room, and runs the same version\. redis moves db-1 → db-2\./,
	);
	const statusCalls = b.calls().filter((call) => call.endsWith('|status')).length;
	for (const name of ['backup', 'copy', 'verify', 'switch', 'watch', 'keep']) {
		const done = stage(name);
		assert.equal(done.status, 0, `${name}: ${done.stderr}`);
	}
	// The facts are gathered once, by the check; each later stage reads them back.
	assert.equal(b.calls().filter((call) => call.endsWith('|status')).length, statusCalls);
	assert.match(readFileSync(join(work, 'move.state'), 'utf8'), /STAGE=kept/);
	assert.ok(b.calls().includes('db-1|move redis stop'));
	const kept = stage('put-back');
	assert.match(kept.stdout, /Put back: the move was kept, so there is nothing to put back\./);
	assert.match(stage('backup', {}).stdout, /Back up: db-1/);
	assert.match(
		b.run(['production', 'redis', b.release, 'bad', '--step', 'keep'], QUICK, 'move-part.sh').stderr,
		/release id is not valid/,
	);

	// A failed switch leaves the part to the Put back step (its own step, never cut short: review R6 A8).
	const c = moveBench('mongo');
	const w2 = join(c.dir, 'staged');
	const s2 = stages(c, 'mongo', w2);
	for (const name of ['check', 'backup', 'copy', 'verify']) assert.equal(s2(name).status, 0);
	writeFileSync(join(c.answers, 'fail'), 'db-1|move mongo handover=db-2.mongo.production.internal:27017\n');
	assert.match(s2('switch').stderr, /The switch did not complete: the Put back step puts mongo back on db-1\./);
	assert.match(readFileSync(join(w2, 'move.state'), 'utf8'), /STAGE=switching/);
	assert.ok(!c.calls().includes('db-2|move mongo handover=db-1.mongo.production.internal:27017'), 'not yet');
	assert.match(s2('put-back').stdout, /Put back: mongo serves from db-1 again\./);
	assert.ok(c.calls().includes('db-2|move mongo handover=db-1.mongo.production.internal:27017'));
	assert.match(s2('put-back').stdout, /Put back: nothing to put back\./);
	// A failed watch, the same.
	writeFileSync(join(c.answers, 'fail'), 'app-1|move mongo health\n');
	for (const name of ['copy', 'verify']) assert.equal(s2(name).status, 0);
	writeFileSync(join(c.answers, 'fail'), 'none\n');
	assert.equal(s2('switch').status, 0);
	writeFileSync(join(c.answers, 'fail'), 'app-1|move mongo health\n');
	assert.match(
		s2('watch', { MOVE_WATCH_SECONDS: '5' }).stderr,
		/The watch failed: the Put back step puts mongo back on db-1\./,
	);
	assert.match(readFileSync(join(w2, 'move.state'), 'utf8'), /STAGE=switched/);
	assert.match(s2('put-back').stdout, /Put back: mongo serves from db-1 again\./);
	assert.match(readFileSync(join(w2, 'move.state'), 'utf8'), /STAGE=none/);
	// A copy that never completes removes the new copy itself.
	writeFileSync(join(c.answers, 'fail'), 'db-1|move mongo caught-up=db-2.mongo.production.internal:27017\n');
	assert.match(s2('copy', { MOVE_COPY_SECONDS: '0' }).stderr, /The copy did not complete\. Nothing has moved/);
	// A verify that fails removes it too.
	writeFileSync(join(c.answers, 'fail'), 'none\n');
	assert.equal(s2('copy').status, 0);
	writeFileSync(join(c.answers, 'db-2.move mongo counts=saha_textile_prod'), 'orders 1 3\n');
	assert.match(s2('verify').stderr, /The copy did not complete\. Nothing has moved/);
	assert.match(readFileSync(join(w2, 'move.state'), 'utf8'), /STAGE=none/);
});

/**
 * Starts one stage in the background, stops it (SIGTERM, as a cancelled run) once it has made a request it had not made
 * before, and waits. With `held` (the request as the stand-in logs it), the stand-in keeps that request open for two
 * seconds, so the stop arrives while the request is still on its way.
 */
async function stopStage(b, part, work, stage, request, env, held = '') {
	const made = () => b.calls().filter((call) => call.includes(request)).length;
	const before = made();
	if (held) writeFileSync(join(b.answers, 'slow'), `${held}\n`);
	const child = spawn(
		'bash',
		[join(b.repo, 'scripts/deploy/move-part.sh'), 'production', part, b.release, ID, '--step', stage],
		{
			env: {
				...process.env,
				PATH: `${join(b.dir, 'bin')}:${process.env.PATH}`,
				GHCR_USER: 'bot',
				GHCR_TOKEN: `${MARK}token`,
				WORK: work,
				...QUICK,
				...env,
			},
		},
	);
	let stdout = '';
	let stderr = '';
	child.stdout.on('data', (chunk) => (stdout += chunk));
	child.stderr.on('data', (chunk) => (stderr += chunk));
	const closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
	const deadline = Date.now() + 60_000;
	while (made() === before && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
	child.kill('SIGTERM');
	const status = await closed;
	if (held) rmSync(join(b.answers, 'slow'));
	return { status, stdout, stderr };
}

/** A stopped stage ended with 1 and said so; when it did not, the failure shows everything the stage printed. */
function saidOnStop(stopped, pattern) {
	const printed = `The stage ended with ${stopped.status}.\nIts stdout:\n${stopped.stdout}\nIts stderr:\n${stopped.stderr}`;
	assert.equal(stopped.status, 1, printed);
	assert.match(stopped.stderr, pattern, `${pattern} is not in the stage's stderr. ${printed}`);
}

test('move-part --step: a stopped stage exits at once, and put-back finishes what it left', async () => {
	// The console's Undo move while the watch runs: the run is cancelled in its watch stage.
	const b = moveBench('redis');
	b.status('db-1', [
		'reachable',
		'current 20261201-000000-00000000',
		'running mongo',
		'running redis',
		'running search',
	]);
	const work = join(b.dir, 'staged');
	const stage = stages(b, 'redis', work);
	for (const name of ['check', 'backup', 'copy', 'verify', 'switch']) assert.equal(stage(name).status, 0, name);
	const watching = await stopStage(b, 'redis', work, 'watch', 'move redis health', {
		MOVE_WATCH_SECONDS: '600',
		MOVE_WATCH_POLL_SECONDS: '1',
	});
	saidOnStop(watching, /Stopped during the watch stage; the put-back step leaves nothing half-moved\./);
	// The same when the stop arrives while a look at the API is still on its way. Bash handles a stop between two
	// commands, so here inside the request, whose own output the watch throws away: what the stop says is not.
	const looking = await stopStage(
		b,
		'redis',
		work,
		'watch',
		'move redis health',
		{ MOVE_WATCH_SECONDS: '600', MOVE_WATCH_POLL_SECONDS: '1' },
		'app-1|move redis health',
	);
	saidOnStop(looking, /Stopped during the watch stage; the put-back step leaves nothing half-moved\./);
	assert.ok(!b.calls().includes('db-1|move redis follow=db-2.redis.production.internal:6379'), 'not yet');
	const back = stage('put-back');
	assert.equal(back.status, 0, back.stderr);
	assert.match(back.stdout, /Putting redis back on db-1/);
	assert.match(back.stdout, /Put back: redis serves from db-1 again\./);
	assert.ok(b.calls().includes('db-1|move redis follow=db-2.redis.production.internal:6379'));
	assert.equal(b.calls().at(-1), 'db-2|move redis drop');
	assert.match(stage('put-back').stdout, /nothing to put back/);

	// Stop and put back before the switch: the copy stage is stopped, put-back removes the new copy.
	const c = moveBench('mongo');
	const w2 = join(c.dir, 'staged');
	const s2 = stages(c, 'mongo', w2);
	for (const name of ['check', 'backup']) assert.equal(s2(name).status, 0, name);
	writeFileSync(join(c.answers, 'fail'), 'db-1|move mongo caught-up=db-2.mongo.production.internal:27017\n');
	const copying = await stopStage(c, 'mongo', w2, 'copy', 'caught-up=', {
		MOVE_COPY_SECONDS: '600',
		MOVE_POLL_SECONDS: '1',
	});
	saidOnStop(copying, /Stopped during the copy stage/);
	const dropped = s2('put-back');
	assert.match(
		dropped.stdout,
		/stopped before the switch, so the new copy on db-2 is removed and mongo serves from db-1/,
	);
	assert.ok(c.calls().includes('db-1|move mongo remove=db-2.mongo.production.internal:27017'));
	assert.ok(!c.calls().some((call) => call.includes('handover')), 'nothing switched');
});

test('move-part: refusals before anything moves, and putting back when a step fails', () => {
	const b = moveBench('mongo');
	b.status('db-1', ['reachable', 'current 20261201-000000-00000000', 'running mongo', 'image mongo mongo:9.0.3']);
	assert.match(b.move([b.release, ID]).stderr, /db-1 runs mongo mongo:9\.0\.3, this commit mongo:9\.0\.4/);
	b.status('db-1', ['reachable', 'current 20261201-000000-00000000', 'running mongo', 'data-gb mongo 80']);
	assert.match(b.move([b.release, ID]).stderr, /db-2 has 90 GB free; mongo needs 1\.5 × 80 GB/);
	b.status('db-2', ['unreachable']);
	assert.match(b.move([b.release, ID]).stderr, /db-2 does not answer/);
	b.status('db-1', ['reachable', 'current 20261201-000000-00000000']);
	assert.match(b.move([b.release, ID]).stderr, /No server runs mongo now/);
	writeFileSync(
		join(b.answers, 'db-1.layout'),
		readFileSync(join(ROOT, 'docker/production/layouts/examples/one-server.yaml'), 'utf8'),
	);
	assert.match(b.move([b.release, ID]).stderr, /Everything still runs on one server/);
	assert.match(b.move(['/no/release', 'bad']).stderr, /release id is not valid/);

	const c = moveBench('mongo');
	writeFileSync(join(c.answers, 'fail'), 'db-1|move mongo backup\n');
	assert.match(c.move([c.release, ID]).stderr, /backup did not finish: nothing was moved/);
	writeFileSync(join(c.answers, 'fail'), `db-1|move mongo caught-up=db-2.mongo.production.internal:27017\n`);
	const copy = c.move([c.release, ID], { MOVE_COPY_SECONDS: '0' });
	assert.match(copy.stderr, /The copy did not complete\. Nothing has moved/);
	writeFileSync(join(c.answers, 'db-2.move mongo counts=saha_textile_prod'), 'orders 1 3\n');
	writeFileSync(join(c.answers, 'fail'), 'none\n');
	assert.match(c.move([c.release, ID]).stderr, /The copy did not complete/);
	rmSync(join(c.answers, 'db-2.move mongo counts=saha_textile_prod'));
	writeFileSync(join(c.answers, 'fail'), 'app-1|move mongo health\n');
	const watched = c.move([c.release, ID], { MOVE_WATCH_SECONDS: '5' });
	assert.match(watched.stderr, /The watch failed, so mongo was put back on db-1/);
	assert.ok(c.calls().includes('db-2|move mongo handover=db-1.mongo.production.internal:27017'));
	writeFileSync(join(c.answers, 'fail'), 'db-1|move mongo handover=db-2.mongo.production.internal:27017\n');
	assert.match(c.move([c.release, ID]).stderr, /The switch did not complete, so mongo was put back on db-1/);
});

test('move-part: undo starts the kept old copy; remove-old after 7 days', () => {
	const b = moveBench('mongo');
	b.status('db-1', ['reachable', 'current 20261201-000000-00000000', 'kept mongo']);
	b.status('db-2', ['reachable', 'current none', 'running mongo']);
	const undone = b.move(['--undo', b.release, ID]);
	assert.equal(undone.status, 0, undone.stderr);
	assert.ok(b.calls().includes('db-1|move mongo start-old=db-1.mongo.production.internal:27017'));
	// Undo never leaves a marker on the copy it stops that a later Undo could start (review R6 A9).
	assert.ok(b.calls().includes('db-2|move mongo drop'));
	assert.ok(!b.calls().includes('db-2|move mongo stop'));
	const removed = b.move(['--remove-old']);
	assert.equal(removed.status, 0, removed.stderr);
	assert.equal(b.calls().at(-1), 'db-1|move mongo remove-old');
	b.status('db-1', ['reachable', 'current 20261201-000000-00000000']);
	assert.match(b.move(['--remove-old']).stderr, /No old mongo copy is kept/);
	assert.match(b.move(['--undo', b.release, ID]).stderr, /No old mongo copy is kept/);
	assert.match(
		b.run(['production', 'api', b.release, ID], QUICK, 'move-part.sh').stderr,
		/Only the database, Redis and search move/,
	);
});

/** Runs move-part.sh in the background, stops it (SIGTERM, as a cancelled run) once a request was made, and waits. */
async function stopWhen(b, part, request, env) {
	const child = spawn('bash', [join(b.repo, 'scripts/deploy/move-part.sh'), 'production', part, b.release, ID], {
		env: {
			...process.env,
			PATH: `${join(b.dir, 'bin')}:${process.env.PATH}`,
			GHCR_USER: 'bot',
			GHCR_TOKEN: `${MARK}token`,
			WORK: join(b.dir, `stop-${Date.now()}`),
			...QUICK,
			...env,
		},
	});
	let stderr = '';
	child.stderr.on('data', (chunk) => (stderr += chunk));
	const closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
	const deadline = Date.now() + 60_000;
	while (!b.calls().some((call) => call.includes(request)) && Date.now() < deadline)
		await new Promise((r) => setTimeout(r, 50));
	child.kill('SIGTERM');
	return { status: await closed, stderr };
}

test('move-part: a stop before the switch removes the new copy; after it, puts the part back', async () => {
	const b = moveBench('mongo');
	const member = (server) => `${server}.mongo.production.internal:27017`;
	// The new member never catches up: the move waits in the copy step until it is stopped.
	writeFileSync(join(b.answers, 'fail'), `db-1|move mongo caught-up=${member('db-2')}\n`);
	const early = await stopWhen(b, 'mongo', 'caught-up=', { MOVE_COPY_SECONDS: '600', MOVE_POLL_SECONDS: '1' });
	assert.equal(early.status, 1);
	assert.match(early.stderr, /Stopped before the switch: the new copy on db-2 is removed and mongo serves from db-1/);
	const after = b.calls();
	assert.ok(after.includes(`db-1|move mongo remove=${member('db-2')}`), 'the new member leaves the set');
	assert.equal(after.at(-1), 'db-2|move mongo drop');
	assert.ok(!after.some((call) => call.includes('handover')), 'nothing switched');

	// Stopped while it watches after the switch: put back as a failed watch would.
	const c = moveBench('mongo');
	const late = await stopWhen(c, 'mongo', 'move mongo health', {
		MOVE_WATCH_SECONDS: '600',
		MOVE_WATCH_POLL_SECONDS: '1',
	});
	assert.equal(late.status, 1);
	assert.match(late.stderr, /Stopped after the switch began, so mongo was put back on db-1/);
	assert.ok(c.calls().includes(`db-2|move mongo handover=${member('db-1')}`));
	assert.ok(c.calls().includes(`db-1|move mongo remove=${member('db-2')}`));
});

test('move-part: a stop before the move begins, or after it was kept, changes nothing', () => {
	const script = join(ROOT, 'scripts/deploy/move-part.sh');
	const stop = (stage) =>
		spawnSync(
			'bash',
			[
				'-c',
				`STAGE=${stage}; eval "$(sed -n '/^stopped() {/,/^}/p' "$0")"; die() { echo "$*"; }; PART=redis TO=db-2 stopped`,
				script,
			],
			{ encoding: 'utf8' },
		).stdout;
	assert.match(stop('none'), /^Stopped before anything moved: redis serves from its server as before\./);
	assert.match(
		stop('kept'),
		/^Stopped after the move was kept: redis runs on db-2; undo it with the undo-move action\./,
	);
});

/** A staged move run up to and including <last>, in one WORK. */
function staged(part, last) {
	const b = moveBench(part);
	b.status('db-1', [
		'reachable',
		'current 20261201-000000-00000000',
		'running mongo',
		'running redis',
		'running search',
	]);
	const work = join(b.dir, 'staged');
	const stage = stages(b, part, work);
	const order = ['check', 'backup', 'copy', 'verify', 'switch', 'watch', 'keep'];
	for (const name of order.slice(0, order.indexOf(last) + 1)) assert.equal(stage(name).status, 0, name);
	const state = () => readFileSync(join(work, 'move.state'), 'utf8');
	const count = (call) => b.calls().filter((c) => c === call).length;
	return { ...b, stage, state, count };
}
const MEMBER = (server) => `${server}.mongo.production.internal:27017`;

test('move-part (review R6 A1): a failure during Keep is finished, never put back; the live copy is never stopped', () => {
	// The old copy is already out of the set when its stop fails: putting back would stop db-2, the only primary.
	const s = staged('mongo', 'watch');
	writeFileSync(join(s.answers, 'fail'), 'db-1|move mongo stop\n');
	assert.notEqual(s.stage('keep').status, 0);
	assert.match(s.state(), /STAGE=keeping-stop/);
	const left = s.stage('put-back');
	assert.equal(left.status, 1);
	assert.match(
		left.stderr,
		/Put back: the move was being kept, so nothing is put back: mongo serves from db-2\. Left to finish over SSH: stop the old mongo copy on db-1 \(move mongo stop\)\./,
	);
	for (const call of ['db-2|move mongo drop', 'db-2|move mongo stop', `db-2|move mongo handover=${MEMBER('db-1')}`])
		assert.equal(s.count(call), 0, call);
	// Once db-1 answers again, the Put back step finishes Keep instead.
	writeFileSync(join(s.answers, 'fail'), 'none\n');
	const finished = s.stage('put-back');
	assert.equal(finished.status, 0, finished.stderr);
	assert.match(
		finished.stdout,
		/Keep is finished instead: mongo runs on db-2; the old copy on db-1 is stopped and kept/,
	);
	assert.match(s.state(), /STAGE=kept/);
	assert.ok(s.calls().includes('db-2|move mongo forget'));
	assert.equal(s.count('db-2|move mongo drop'), 0);
	// Already stopped there (its own status says so): Keep is finished without asking again.
	const t = staged('mongo', 'watch');
	writeFileSync(join(t.answers, 'fail'), `db-2|move mongo remove=${MEMBER('db-1')}\n`);
	assert.notEqual(t.stage('keep').status, 0);
	assert.match(t.state(), /STAGE=keeping\n/);
	assert.match(
		t.stage('put-back').stderr,
		/Left to finish over SSH: take db-1\.mongo\.production\.internal:27017 out of the replica set from db-2\./,
	);
	writeFileSync(join(t.answers, 'fail'), 'none\n');
	t.status('db-1', ['reachable', 'current 20261201-000000-00000000', 'kept mongo']);
	assert.match(t.stage('put-back').stdout, /Keep is finished instead/);
	assert.equal(t.count('db-1|move mongo stop'), 0);
	// Keep, the Put back that found it still failing, and the one that finished it.
	assert.equal(t.count(`db-2|move mongo remove=${MEMBER('db-1')}`), 3);
});

test('move-part (review R6 A2): a put back stops the new copy only once the old one has taken over', () => {
	// db-1 answers but never becomes the primary again: db-2 keeps serving, and the put back fails saying so.
	const m = staged('mongo', 'switch');
	writeFileSync(join(m.answers, 'db-1.move mongo primary'), 'primary no\n');
	const kept = m.stage('put-back');
	assert.equal(kept.status, 1);
	assert.match(
		kept.stdout,
		/Put back stopped: db-1 has not taken mongo over, or its name could not be pointed back, so mongo still runs on db-2, which is left running\./,
	);
	assert.match(kept.stderr, /Put back did not complete: mongo still runs on db-2\./);
	assert.equal(m.count('db-2|move mongo drop'), 0);
	assert.match(m.state(), /STAGE=putting-back/);
	// db-1 does not answer at all: nothing is handed over to it.
	const gone = staged('mongo', 'switch');
	writeFileSync(join(gone.answers, 'fail'), 'db-1|move mongo primary\n');
	assert.equal(gone.stage('put-back').status, 1);
	assert.equal(gone.count(`db-2|move mongo handover=${MEMBER('db-1')}`), 0);
	assert.equal(gone.count('db-2|move mongo drop'), 0);
	// Redis: db-1 is not the master after all; jobs run again against db-2, which keeps running.
	const r = staged('redis', 'switch');
	writeFileSync(join(r.answers, 'db-1.move redis master'), 'master no\n');
	assert.equal(r.stage('put-back').status, 1);
	assert.equal(r.count('db-2|move redis drop'), 0);
	assert.equal(r.calls().filter((c) => c.endsWith('|move redis workers-start')).length >= 2, true);
	// Redis's old server does not answer: nothing is paused or followed.
	const rg = staged('redis', 'switch');
	writeFileSync(join(rg.answers, 'fail'), 'db-1|move redis offset\n');
	const before = rg.calls().length;
	assert.equal(rg.stage('put-back').status, 1);
	assert.ok(
		!rg
			.calls()
			.slice(before)
			.some((c) => c.includes('follow=') || c.includes('workers-stop')),
	);
	// Search: the old server does not answer its health check.
	const se = staged('search', 'switch');
	writeFileSync(join(se.answers, 'fail'), 'db-1|move search ready\n');
	assert.equal(se.stage('put-back').status, 1);
	assert.equal(se.count('db-2|move search drop'), 0);
	// A new copy that cannot be stopped is named, and the put back still counts as done.
	const d = staged('search', 'switch');
	writeFileSync(join(d.answers, 'fail'), 'db-2|move search drop\n');
	const dropped = d.stage('put-back');
	assert.equal(dropped.status, 0, dropped.stderr);
	assert.match(
		dropped.stdout,
		/The new search copy on db-2 could not be stopped: stop it over SSH \(move search drop\)\./,
	);
});

test('move-part (review R6 A8): a put back stopped half-way resumes, and Redis never follows again', () => {
	const r = staged('redis', 'switch');
	const follow = `db-1|move redis follow=db-2.redis.production.internal:6379`;
	writeFileSync(join(r.answers, 'fail'), 'db-1|move redis promote\n');
	assert.equal(r.stage('put-back').status, 1);
	assert.match(r.state(), /BACK=reached\\ paused\\ followed\\ synced\n/);
	assert.equal(r.count(follow), 1);
	writeFileSync(join(r.answers, 'fail'), 'none\n');
	const done = r.stage('put-back');
	assert.equal(done.status, 0, done.stderr);
	assert.equal(r.count(follow), 1, 'never follows again once it may have taken writes');
	assert.equal(r.count('db-1|move redis promote'), 2);
	assert.equal(r.calls().at(-1), 'db-2|move redis drop');
	assert.match(r.state(), /STAGE=none/);
	// By hand, a whole move's stop during the put back resumes it the same way.
	const w = staged('mongo', 'switch');
	writeFileSync(join(w.answers, 'fail'), `db-1|move mongo demote=${MEMBER('db-2')}\n`);
	assert.equal(w.stage('put-back').status, 1);
	writeFileSync(join(w.answers, 'fail'), 'none\n');
	assert.equal(w.stage('put-back').status, 0);
	assert.equal(w.count(`db-2|move mongo handover=${MEMBER('db-1')}`), 1);
	assert.equal(w.count(`db-1|move mongo demote=${MEMBER('db-2')}`), 2);
});

test('move-part: two servers that both fail to answer, or answer nothing, never count as the same', () => {
	// The database: neither gives its counts, then both give an empty answer. The new copy goes; nothing has moved.
	const m = moveBench('mongo');
	const counts = 'move mongo counts=saha_textile_prod';
	writeFileSync(join(m.answers, 'fail'), `db-1|${counts}\ndb-2|${counts}\n`);
	const silent = m.move([m.release, ID]);
	writeFileSync(join(m.answers, 'fail'), 'none\n');
	for (const host of ['db-1', 'db-2']) writeFileSync(join(m.answers, `${host}.${counts}`), '');
	const empty = m.move([m.release, ID]);
	for (const run of [silent, empty]) {
		assert.equal(run.status, 1);
		assert.match(run.stdout, /the counts still differ, or one of the two servers did not give them\./);
		assert.doesNotMatch(run.stdout, /the same documents/);
		assert.match(run.stderr, /The copy did not complete\. Nothing has moved/);
	}
	assert.ok(!m.calls().some((call) => call.includes('handover')));
	assert.equal(m.calls().at(-1), 'db-2|move mongo drop');

	// Redis: the last write is not shown to be on the new copy, because both fail or because it stays behind.
	for (const say of [
		(r) => writeFileSync(join(r.answers, 'fail'), 'db-1|move redis offset\ndb-2|move redis offset\n'),
		(r) => writeFileSync(join(r.answers, 'db-2.move redis offset'), 'offset 80\n'),
	]) {
		const r = staged('redis', 'verify');
		writeFileSync(join(r.answers, 'db-1.move redis offset'), 'offset 121\n');
		// The new copy still follows the old one, and says so.
		writeFileSync(join(r.answers, 'db-2.move redis master'), 'master no\n');
		say(r);
		const run = r.stage('switch', { MOVE_STEP_SECONDS: '0' });
		assert.equal(run.status, 1);
		assert.match(
			run.stdout,
			/Switch: db-2 has not shown that it holds the last write of db-1, so it does not take over\./,
		);
		assert.equal(r.count('db-2|move redis promote'), 0);
		// Put back: the old one still leads and holds every write, so it follows nobody; writes and jobs go on.
		const back = r.stage('put-back');
		assert.equal(back.status, 0, back.stderr);
		assert.match(back.stdout, /Put back: redis serves from db-1 again\./);
		assert.ok(!r.calls().some((call) => call.startsWith('db-1|move redis follow=')));
		assert.equal(r.count('db-1|move redis unpause'), 1);
		assert.ok(r.count('app-1|move redis workers-start') >= 1);
		assert.equal(r.calls().at(-1), 'db-2|move redis drop');
	}

	// After the promote the key counts must be given, and be the same.
	const k = staged('redis', 'verify');
	writeFileSync(join(k.answers, 'fail'), 'db-1|move redis keys\ndb-2|move redis keys\n');
	const keys = k.stage('switch');
	assert.equal(keys.status, 1);
	assert.match(keys.stdout, /Switch: the key counts differ, or one of the two servers did not give them\./);
	// Whether the new one took over is not known: nobody follows anybody, and nothing is stopped.
	writeFileSync(join(k.answers, 'fail'), 'db-2|move redis master\n');
	assert.equal(k.stage('put-back').status, 1);
	assert.ok(!k.calls().some((call) => call.startsWith('db-1|move redis follow=')));
	assert.equal(k.count('db-2|move redis drop'), 0);
});
