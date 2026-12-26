import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const TLS = join(ROOT, 'scripts/deploy/internal-tls.sh');
const BIN = join(ROOT, 'docker/production/bin');
const DIGEST = `@sha256:${'a'.repeat(64)}`;
const ID = '20261206-120000-0123abcd';
const tls = (...args) => spawnSync('bash', [TLS, ...args], { encoding: 'utf8' });

test('internal-tls: an authority, a link certificate for its names, and the checks', () => {
	const dir = mkdtempSync(join(tmpdir(), 'tls-'));
	const made = tls('ca', join(dir, 'ca'), 'staging');
	assert.equal(made.status, 0, made.stderr);
	assert.match(made.stdout, /store ca\.pem as CA_CERT and ca\.key as CA_KEY in Infisical \/internal-tls/);
	assert.equal(statSync(join(dir, 'ca', 'ca.key')).mode & 0o777, 0o600);
	const issued = tls('issue', join(dir, 'ca'), join(dir, 'db-1'), 'db-1.staging.internal', 'mongo.staging.internal');
	assert.equal(issued.status, 0, issued.stderr);
	assert.equal(issued.stdout, 'Issued db-1.staging.internal for 90 days (2 names).\n');
	assert.match(tls('check', join(dir, 'db-1'), 'mongo.staging.internal').stdout, /good for (89|90) more days/);
	assert.match(tls('check', join(dir, 'db-1')).stdout, /good for/);
	assert.match(
		tls('check', join(dir, 'db-1'), 'redis.staging.internal').stderr,
		/does not name redis\.staging\.internal/,
	);
	const text = spawnSync('openssl', ['x509', '-noout', '-text', '-in', join(dir, 'db-1', 'link.pem')], {
		encoding: 'utf8',
	}).stdout;
	assert.match(text, /TLS Web Server Authentication, TLS Web Client Authentication/);
	tls('ca', join(dir, 'other'), 'staging');
	cpSync(join(dir, 'other', 'ca.pem'), join(dir, 'db-1', 'ca.pem'));
	assert.match(tls('check', join(dir, 'db-1')).stderr, /was not signed by ca\.pem/);
	tls('issue', join(dir, 'ca'), join(dir, 'b'), 'b.staging.internal');
	cpSync(join(dir, 'b', 'link.key'), join(dir, 'db-1', 'link.key'));
	cpSync(join(dir, 'ca', 'ca.pem'), join(dir, 'db-1', 'ca.pem'));
	assert.match(tls('check', join(dir, 'db-1')).stderr, /do not belong together/);
	assert.match(tls('ca', join(dir, 'ca'), 'staging').stderr, /must be empty/);
	assert.match(tls('ca', join(dir, 'x'), 'qa').stderr, /development, staging, production or tools/);
	assert.match(tls('ca', '', 'staging').stderr, /Name a folder/);
	assert.match(tls('issue', join(dir, 'ca'), join(dir, 'c'), 'Not A Name').stderr, /is not a DNS name/);
	assert.match(tls('issue', join(dir, 'none'), join(dir, 'd'), 'd.internal').stderr, /needs ca\.pem and ca\.key/);
	assert.match(tls('issue', join(dir, 'ca')).stderr, /Usage/);
	assert.match(tls('check', join(dir, 'none')).stderr, /needs link\.pem/);
	assert.match(tls('other').stderr, /Usage/);
});

/** A server's folder with stand-in commands: id says root, docker answers and logs. */
function server() {
	const dir = mkdtempSync(join(tmpdir(), 'server-'));
	const root = join(dir, 'root');
	const bin = join(dir, 'bin');
	mkdirSync(join(root, 'releases'), { recursive: true });
	mkdirSync(bin);
	writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n');
	writeFileSync(
		join(bin, 'docker'),
		`#!/bin/sh\necho "docker $*" >>"${join(dir, 'docker.log')}"\ncase "$1 $*" in\n*"service=mongo"*) echo c0ffee ;;\nexec*) echo exec-ok ;;\nesac\nexit 0\n`,
	);
	for (const name of ['id', 'docker']) chmodSync(join(bin, name), 0o755);
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		SAHA_TEXTILE_ROOT: root,
		// Not a machine systemd runs, so the clock of the one these tests run on is never looked at.
		SYSTEMD_RUN: join(dir, 'no-systemd'),
	};
	const run = (script, args = [], input = '') =>
		spawnSync('bash', [script, ...args], { encoding: 'utf8', input, env });
	const log = () => (existsSync(join(dir, 'docker.log')) ? readFileSync(join(dir, 'docker.log'), 'utf8') : '');
	return { dir, root, env, run, log };
}

test('receive-release: the layout requests, each only in its own form', () => {
	const s = server();
	const receive = join(BIN, 'receive-release.sh');
	const status = s.run(receive, [], 'status\n');
	assert.equal(status.status, 0, status.stderr);
	assert.match(
		status.stdout,
		/^reachable\ncurrent none\nprevious none\ndisk-free-gb \d+\nrunning mongo\nimage mongo /,
	);
	assert.match(s.run(receive, [], 'layout\n').stderr, /records no layout/);
	assert.match(s.run(receive, [], `wave ${ID} data\n`).stderr, /no such release here/);
	assert.match(s.run(receive, [], 'wave ../x data\n').stderr, /no such release here/);
	assert.match(s.run(receive, [], `undo ${ID}\n`).stderr, /no such release here/);
	assert.match(s.run(receive, [], 'retire\n').stderr, /Nothing runs here/);
	assert.match(s.run(receive, [], 'move api stop\n').stderr, /Only the database, Redis and search move/);
	assert.match(s.run(receive, [], 'move mongo stop\n').stderr, /Nothing runs here/);
	assert.match(s.run(receive, [], `release ${ID} extra\n`).stderr, /release header is not valid/);
	assert.match(s.run(receive, [], 'status now please\n').stderr, /release header is not valid/);
	assert.match(s.run(receive, [], 'wave a b c\n').stderr, /request is not valid/);
	assert.match(s.run(receive, [], 'shell\n').stderr, /release header is not valid/);

	// A received release: its own deploy-wave.sh and move-step.sh run the waves and steps.
	const release = join(s.root, 'releases', ID);
	mkdirSync(join(release, 'bin'), { recursive: true });
	mkdirSync(join(release, 'layout'));
	writeFileSync(join(release, 'layout', 'layout.yaml'), 'version: 1\n');
	for (const name of ['deploy-wave.sh', 'move-step.sh'])
		writeFileSync(join(release, 'bin', name), 'echo "ran $0 $*"\n');
	const wave = s.run(receive, [], `wave ${ID} data\n`);
	assert.match(wave.stdout, new RegExp(`ran .*deploy-wave\\.sh data ${release}`));
	assert.match(s.run(receive, [], `undo ${ID}\n`).stdout, /deploy-wave\.sh undo/);
	spawnSync('ln', ['-s', release, join(s.root, 'current')]);
	assert.match(s.run(receive, [], 'retire\n').stdout, /deploy-wave\.sh retire/);
	assert.match(s.run(receive, [], 'move redis synced\n').stdout, /move-step\.sh redis synced/);
	assert.equal(s.run(receive, [], 'layout\n').stdout, 'version: 1\n');
	mkdirSync(join(s.root, 'moves'));
	writeFileSync(join(s.root, 'moves', 'redis'), 'stopped=0\n');
	assert.match(s.run(receive, [], 'status\n').stdout, new RegExp(`current ${ID}\\n[\\s\\S]*kept redis\\n$`));
});

/** A web server's layout release that passes its own checks: the shop, the admin and the edge. */
function webRelease(s, change = {}) {
	const release = join(s.root, 'releases', ID);
	mkdirSync(join(release, 'secrets'), { recursive: true });
	mkdirSync(join(release, 'layout'));
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	cpSync(join(ROOT, 'docker/production/required-secrets.txt'), join(release, 'required-secrets.txt'));
	const values = {
		STOREFRONT_IMAGE: `registry.test/storefront${DIGEST}`,
		ADMIN_IMAGE: `registry.test/admin${DIGEST}`,
		OPS_IMAGE: `registry.test/ops${DIGEST}`,
		DEPLOY_ENV: 'staging',
		EDGE_PORT: '443',
		STOREFRONT_HOST: 'shop.test',
		ADMIN_HOST: 'admin.test',
		API_HOST: 'api.test',
		CDN_HOST: 'cdn.test',
		SPACES_HOST: 'spaces.test',
		CCAVENUE_HOST: 'pay.test',
		SITE_URL: 'https://shop.test',
		API_URL: 'https://api.test',
		ADMIN_URL: 'https://admin.test',
		...change,
	};
	writeFileSync(
		join(release, 'release.env'),
		Object.entries(values)
			.map(([name, value]) => `${name}=${value}\n`)
			.join(''),
	);
	writeFileSync(
		join(release, 'layout', 'server.env'),
		'LAYOUT_SERVER=web-1\nLAYOUT_SERVICES=storefront admin edge link\nLAYOUT_REACHES=shop admin api\n',
	);
	mkdirSync(join(s.root, 'certs'));
	for (const name of ['origin.pem', 'origin.key', 'origin-ca.pem', 'cloudflare-client-ca.pem'])
		writeFileSync(join(s.root, 'certs', name), 'x\n');
	return release;
}

test('deploy-wave: a layout release is checked for its own parts only, and only waves it knows run', () => {
	const s = server();
	const wave = join(BIN, 'deploy-wave.sh');
	const release = webRelease(s);
	const staged = spawnSync('bash', [wave, 'stage', release], {
		encoding: 'utf8',
		env: { ...s.env, PULL_IMAGES: '0' },
	});
	assert.equal(staged.status, 0, staged.stderr);
	assert.match(staged.stdout, /Checking the release\nStaged\n/);
	assert.ok(existsSync(join(release, 'public', 'admin.config.json')));
	assert.match(s.run(wave, ['other', release]).stderr, /other is not a wave/);
	assert.match(s.run(wave, ['data', release]).stderr, /runs no data service/);
	assert.match(s.run(wave, ['steps', release]).stderr, /release steps run on the API server/);
	assert.match(s.run(wave, ['undo', release]).stdout, /Nothing had changed on this server\./);

	const s2 = server();
	const unpinned = webRelease(s2, { ADMIN_IMAGE: 'registry.test/admin:latest' });
	assert.match(
		spawnSync('bash', [wave, 'stage', unpinned], { encoding: 'utf8', env: s2.env }).stderr,
		/ADMIN_IMAGE must be pinned by digest/,
	);
	const s3 = server();
	const reached = webRelease(s3);
	writeFileSync(
		join(reached, 'layout', 'server.env'),
		'LAYOUT_SERVICES=storefront admin edge link\nPRIVATE_IP=10.0.0.11\n',
	);
	assert.match(s3.run(wave, ['stage', reached]).stderr, /reached by others but its release has no link\/nginx\.conf/);
	const s4 = server();
	const single = webRelease(s4);
	writeFileSync(join(single, 'layout', 'server.env'), '');
	spawnSync('rm', [join(single, 'layout', 'server.env')]);
	assert.match(s4.run(wave, ['stage', single]).stderr, /not a layout release: bin\/deploy\.sh deploys it/);
	const s5 = server();
	const data = webRelease(s5);
	writeFileSync(join(data, 'layout', 'server.env'), 'LAYOUT_SERVICES=mongo link\n');
	assert.match(s5.run(wave, ['stage', data]).stderr, /secrets\/mongo-keyfile is missing or empty/);
	assert.match(s5.run(wave, ['link', data]).stderr, /This release has no link\/nginx\.conf\./);
});

test('deploy.sh can be sourced for its functions without deploying anything', () => {
	const s = server();
	const release = webRelease(s);
	const sourced = spawnSync(
		'bash',
		[
			'-c',
			`source "${join(BIN, 'deploy.sh')}" "$1" && declare -F swap_apps check_release >/dev/null && echo sourced`,
			'x',
			release,
		],
		{
			encoding: 'utf8',
			env: s.env,
		},
	);
	assert.equal(sourced.stdout, 'sourced\n', sourced.stderr);
	assert.equal(s.log(), '');
});

test('move-step: values are names, each step for its own part, and the old copy kept for 7 days', () => {
	const s = server();
	const step = join(BIN, 'move-step.sh');
	assert.match(s.run(step, ['api', 'stop']).stderr, /Only the database, Redis and search move/);
	assert.match(s.run(step, ['mongo', 'add=$(reboot)']).stderr, /not a name/);
	assert.match(s.run(step, ['mongo', 'add']).stderr, /add needs a value/);
	assert.match(s.run(step, ['redis', 'handover=x']).stderr, /handover is not a step for redis/);
	assert.match(s.run(step, ['search', 'start-old']).stderr, /No old search copy is kept here/);
	const stopped = s.run(step, ['mongo', 'stop']);
	assert.equal(stopped.status, 0, stopped.stderr);
	assert.match(readFileSync(join(s.root, 'moves', 'mongo'), 'utf8'), /^stopped=\d+\ncontainer=c0ffee\n$/);
	assert.match(s.log(), /docker stop --time 30 c0ffee/);
	assert.match(s.run(step, ['mongo', 'remove-old']).stderr, /kept for 7 days; it is too early/);
	writeFileSync(join(s.root, 'moves', 'mongo'), 'stopped=0\ncontainer=c0ffee\n');
	const removed = s.run(step, ['mongo', 'remove-old']);
	assert.equal(removed.status, 0, removed.stderr);
	assert.match(
		s.log(),
		/docker volume rm saha-textile_mongo_data[\s\S]*docker volume rm saha-textile_mongo_configdb/,
	);
	assert.ok(!existsSync(join(s.root, 'moves', 'mongo')));
	assert.match(s.run(step, ['redis', 'synced']).stderr, /No redis runs here|Not in step yet/);
	assert.match(s.run(step, ['mongo', 'add=db-2.mongo.production.internal:27017']).stdout, /exec-ok/);
	// ready: the new copy's own health check (the new search server, before the switch).
	assert.match(s.run(step, ['mongo', 'ready']).stderr, /The new mongo copy is not healthy yet/);
	writeFileSync(
		join(s.dir, 'bin', 'docker'),
		`#!/bin/sh\ncase "$*" in\n*"service=mongo"*) echo c0ffee ;;\ninspect*) echo healthy ;;\nesac\n`,
	);
	const ready = s.run(step, ['mongo', 'ready']);
	assert.equal(ready.status, 0, ready.stderr);
	assert.equal(ready.stdout, 'ready\n');
});

test('move-step (review R6 A9, A2): drop stops a new copy without the kept marker; forget clears one; master says so', () => {
	const s = server();
	const step = join(BIN, 'move-step.sh');
	mkdirSync(join(s.root, 'moves'), { recursive: true });
	// A stale marker left here: dropping this server's copy stops it and takes the marker away, never writes one.
	writeFileSync(join(s.root, 'moves', 'mongo'), 'stopped=1\ncontainer=old\n');
	const dropped = s.run(step, ['mongo', 'drop']);
	assert.equal(dropped.status, 0, dropped.stderr);
	assert.equal(dropped.stdout, 'The new mongo copy is stopped and not kept.\n');
	assert.match(s.log(), /docker stop --time 30 c0ffee/);
	assert.ok(!existsSync(join(s.root, 'moves', 'mongo')));
	// forget: this server runs the part now, so a marker here is stale.
	writeFileSync(join(s.root, 'moves', 'redis'), 'stopped=1\ncontainer=old\n');
	assert.equal(s.run(step, ['redis', 'forget']).stdout, 'No old redis copy is kept here.\n');
	assert.ok(!existsSync(join(s.root, 'moves', 'redis')));
	// master: whether this Redis is the master (a put back checks it before it stops the new copy).
	writeFileSync(
		join(s.dir, 'bin', 'docker'),
		`#!/bin/sh\ncase "$*" in\n*"service=redis"*) echo beef ;;\n*"INFO replication"*) printf 'role:master\\r\\nconnected_slaves:0\\r\\n' ;;\nesac\n`,
	);
	assert.equal(s.run(step, ['redis', 'master']).stdout, 'master yes\n');
	writeFileSync(
		join(s.dir, 'bin', 'docker'),
		`#!/bin/sh\ncase "$*" in\n*"service=redis"*) echo beef ;;\n*"INFO replication"*) printf 'role:slave\\r\\n' ;;\nesac\n`,
	);
	assert.equal(s.run(step, ['redis', 'master']).stdout, 'master no\n');
});

test('the server’s lock is taken in the same lines by the release’s scripts and by receive-release.sh, outside it', () => {
	const block = (name) => {
		const text = readFileSync(join(BIN, name), 'utf8');
		return text.slice(
			text.indexOf("# ---- This server's change lock"),
			text.indexOf('# ---- end of the change lock'),
		);
	};
	assert.ok(block('lib.sh').length > 500);
	assert.equal(block('receive-release.sh'), block('lib.sh'));
	for (const [name, line] of [
		['lib.sh', 'CHANGE_LOCK="$SAHA_TEXTILE_ROOT/change.flock"'],
		['receive-release.sh', 'CHANGE_LOCK="$ROOT/change.flock"'],
		['scaler-host.sh', '/change.flock"'],
	])
		assert.ok(readFileSync(join(BIN, name), 'utf8').includes(line), name);
});

test('no password or key is a word of a command: whoever lists the processes would read it', () => {
	const scripts = [BIN, join(ROOT, 'scripts/deploy')].flatMap((folder) =>
		readdirSync(folder)
			.filter((name) => name.endsWith('.sh'))
			.map((name) => join(folder, name)),
	);
	assert.ok(scripts.length > 15);
	for (const file of scripts) {
		// A line that only says something, or that a shell's own printf writes to a file or a pipe, is no command line.
		const lines = readFileSync(file, 'utf8')
			.split('\n')
			.filter(
				(line) =>
					!/^\s*(#|printf |\{ printf |say |die |warn )/.test(line) && !/^\s*signed\(\) \{ printf /.test(line),
			);
		for (const line of lines) {
			assert.doesNotMatch(line, /(^|\s)(--password|--pass|-p|-a)[ =]"?\$\(cat/, `${file}: ${line}`);
			assert.doesNotMatch(line, /(^|\s)(--password|--pass|-a)[ =]"?\$/, `${file}: ${line}`);
			assert.doesNotMatch(line, /(-H|--header) ?"Authorization/, `${file}: ${line}`);
			assert.doesNotMatch(line, /-e (REDISCLI_AUTH|[A-Z_]*(PASSWORD|TOKEN|SECRET))=/, `${file}: ${line}`);
		}
	}
});

test('move-step: a Redis that gives no offset, keys or role fails the step, so nothing is compared with it', () => {
	const dir = mkdtempSync(join(tmpdir(), 'move-step-'));
	const bin = join(dir, 'bin');
	mkdirSync(bin);
	// Docker stands in for one running Redis container, which answers what the file `answer` holds.
	writeFileSync(
		join(bin, 'docker'),
		`#!/usr/bin/env bash\nif [[ "$1" == ps ]]; then echo c1; else cat "${dir}/answer"; fi\n`,
	);
	chmodSync(join(bin, 'docker'), 0o755);
	const step = (name, answer) => {
		writeFileSync(join(dir, 'answer'), answer);
		return spawnSync('bash', [join(BIN, 'move-step.sh'), 'redis', name], {
			encoding: 'utf8',
			env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: dir },
		});
	};
	for (const [name, answer, said] of [
		['offset', 'role:master\r\nmaster_repl_offset:121\r\n', 'offset 121\n'],
		['keys', '42\r\n', 'keys 42\n'],
		['master', 'role:master\r\n', 'master yes\n'],
		['master', 'role:slave\r\n', 'master no\n'],
	]) {
		const run = step(name, answer);
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.stdout, said);
	}
	for (const [name, answer] of [
		['offset', ''],
		['keys', 'NOAUTH Authentication required.\n'],
		['master', ''],
	]) {
		const run = step(name, answer);
		assert.equal(run.status, 1, name);
		assert.equal(run.stdout, '');
		assert.match(run.stderr, /This server's Redis gave no (offset|keys|role)\./);
	}
});
