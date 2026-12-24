/**
 * What happens after any start of a server (bin/boot.sh, run by saha-textile-boot.service): every part its live release
 * runs here is back, at that release and with its recorded number of copies, and healthy, whatever had stopped it; one
 * that is not is reported. Docker is the stand-in that keeps a container stopped by hand stopped when the daemon starts
 * again (stand-in-docker.mjs), as Docker does.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';
import { holdServer, installDocker, installSystem, serverLock } from './stand-in-docker.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const FIRST_BOOT = readFileSync(join(ROOT, 'docker/production/first-boot.yaml'), 'utf8');
const LIVE = '20261216-120000-0123abcd';
const NEXT = '20261217-120000-4567cdef';
const SERVICES = ['mongo', 'redis', 'meilisearch', 'api', 'worker', 'storefront', 'admin', 'edge'];

/** A release folder: its scripts, the edge's settings, the layout's own counts, its secrets. */
function writeRelease(root, id) {
	const release = join(root, 'releases', id);
	for (const name of ['layout', 'public', 'secrets']) mkdirSync(join(release, name), { recursive: true });
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	cpSync(join(ROOT, 'docker/production/nginx'), join(release, 'nginx'), { recursive: true });
	writeFileSync(
		join(release, 'release.env'),
		'DEPLOY_ENV=production\nEDGE_PORT=443\nAPI_URL=https://api.example.test\nSITE_URL=https://shop.example.test\nADMIN_URL=https://admin.example.test\n',
	);
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(join(release, 'public', 'storefront.config.json'), '{}\n');
	writeFileSync(join(release, 'layout', 'scaling.env'), 'STANDING_STOREFRONT=2\nSTANDING_API=2\nSTANDING_WORKER=1\n');
	writeFileSync(join(release, 'secrets', 'api.env'), 'MONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\n');
	return release;
}

/** A server with a live release and its containers running: two copies of the shop and of the API, one of the rest. */
function server({ services = SERVICES, units = ['saha-textile-boot.service'] } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'boot-'));
	const root = join(dir, 'root');
	const bin = join(dir, 'bin');
	mkdirSync(bin);
	const release = writeRelease(root, LIVE);
	spawnSync('ln', ['-s', release, join(root, 'current')]);
	const docker = installDocker({ dir, bin, services, copies: { api: 2, storefront: 2 }, folder: release });
	installSystem({ dir, bin, units });
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		STAND_IN: dir,
		SAHA_TEXTILE_ROOT: root,
		BOOT_SCRIPT: join(dir, 'boot'),
		BOOT_UNIT: join(dir, 'boot.service'),
		BOOT_STARTED: join(dir, 'boot.started'),
		REBOOT_CHECK: join(dir, 'reboot-check'),
		REBOOT_TIMER: join(dir, 'reboot-check.timer'),
		BOOT_TIMEOUT: '1',
	};
	const boot = (...args) => spawnSync('bash', [join(release, 'bin', 'boot.sh'), ...args], { encoding: 'utf8', env });
	/** The server starts: what Docker does by itself, a new /run, then the unit. */
	const start = () => {
		docker.reboot();
		rmSync(env.BOOT_STARTED, { force: true });
		return boot();
	};
	const status = (name) => join(root, 'status', name);
	const text = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
	return {
		dir,
		root,
		release,
		env,
		docker,
		boot,
		start,
		status,
		text,
		report: () => text(status('last-boot-failed')),
	};
}

const ALL = [
	'admin-1',
	'api-1',
	'api-2',
	'edge-1',
	'meilisearch-1',
	'mongo-1',
	'redis-1',
	'storefront-1',
	'storefront-2',
];

test('app copies stopped by hand before the restart are back: the same containers, healthy, the lists by name', () => {
	const s = server();
	s.docker.run('stop', 'api-1-first', 'api-2-first', 'worker-1-first', 'storefront-1-first', 'storefront-2-first');
	// The deploy or restart that was running had taken a copy out of the edge's list.
	mkdirSync(join(s.root, 'edge', 'snippets', 'upstreams'), { recursive: true });
	writeFileSync(
		join(s.root, 'edge', 'snippets', 'upstreams', 'api.conf'),
		'server saha-textile-api-1:4000 resolve down;\n',
	);
	s.docker.reboot();
	assert.deepEqual(s.docker.running(), ['admin-1', 'edge-1', 'meilisearch-1', 'mongo-1', 'redis-1'], 'Docker alone');
	const run = s.start();
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, /Every part of this server is back and healthy\.\n$/);
	assert.deepEqual(s.docker.running(), [...ALL, 'worker-1'].sort());
	assert.equal(s.docker.containers().length, 10, 'no container was made again');
	assert.match(
		readFileSync(join(s.root, 'edge', 'snippets', 'upstreams', 'api.conf'), 'utf8'),
		/server api:4000 resolve max_fails=3/,
	);
	assert.equal(s.report(), null);
	assert.equal(serverLock(s.root), '', 'its lock given back');
});

test('the recorded number of copies, a copy that is gone made again, one beyond the count removed', () => {
	const s = server();
	mkdirSync(join(s.root, 'status'), { recursive: true });
	writeFileSync(
		s.status('scale.json'),
		JSON.stringify({ services: { storefront: { copies: 3 }, api: { copies: 1 } } }),
	);
	// A scale up that was cut off had started a second worker; the shop's second copy is gone.
	s.docker.change((state) => state.containers.push(s.docker.container('worker', 2, { folder: s.release })));
	s.docker.run('rm', '--force', 'storefront-2-first');
	const run = s.start();
	assert.equal(run.status, 0, run.stderr);
	// The API was recorded at 1, below the layout's own 2: never fewer than the layout's.
	assert.equal(s.docker.running('api').length, 2);
	assert.equal(s.docker.running('storefront').length, 3);
	assert.deepEqual(s.docker.running('worker'), ['worker-1']);
});

test('a deploy cut off half-way: its copies go once the live release’s are ready, and what it had replaced goes back', () => {
	const s = server();
	const next = writeRelease(s.root, NEXT);
	mkdirSync(join(s.root, 'data-secrets'));
	mkdirSync(join(s.root, 'certs'));
	for (const [folder, value] of [
		[join(s.root, 'data-secrets'), 'new'],
		[join(next, 'secrets'), 'new'],
		[join(next, 'data-secrets-before'), 'old'],
	]) {
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, 'mongo-root-password'), value);
	}
	mkdirSync(join(next, 'certs-before'));
	writeFileSync(join(s.root, 'certs', 'origin.pem'), 'new');
	writeFileSync(join(next, 'certs-before', 'origin.pem'), 'old');
	// It had swapped the API (the old copies stopped and removed) and was stopping the shop's old copies.
	s.docker.change((state) => {
		state.containers = state.containers.filter((c) => c.service !== 'api');
		for (const number of [3, 4]) {
			state.containers.push(s.docker.container('api', number, { folder: next }));
			state.containers.push(s.docker.container('storefront', number, { folder: next }));
		}
	});
	s.docker.run('stop', 'storefront-1-first');
	const run = s.start();
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, new RegExp(`The deploy of ${NEXT} had not finished: putting back what it had replaced`));
	assert.equal(readFileSync(join(s.root, 'data-secrets', 'mongo-root-password'), 'utf8'), 'old');
	assert.equal(readFileSync(join(s.root, 'certs', 'origin.pem'), 'utf8'), 'old');
	assert.ok(!existsSync(join(next, 'data-secrets-before')) && !existsSync(join(next, 'certs-before')));
	const apps = s.docker.containers().filter((c) => c.service === 'api' || c.service === 'storefront');
	assert.equal(apps.length, 4);
	assert.ok(
		apps.every((c) => c.folder === s.release && c.state === 'running'),
		'the live release’s only',
	);
	// The old copies were ready before the other release's stopped.
	const log = s.docker.log();
	assert.ok(
		log.indexOf('--scale api=4 api') > 0 &&
			log.indexOf('--scale api=4 api') < log.indexOf('docker stop api-3-other'),
	);
	// No password on a command line, only on standard input.
	assert.doesNotMatch(log, /-p |--password/);
});

test('a release that did go live before the start keeps what it brought; only the copies it had kept are cleared', () => {
	const s = server();
	mkdirSync(join(s.root, 'data-secrets'));
	writeFileSync(join(s.root, 'data-secrets', 'redis-password'), 'new');
	mkdirSync(join(s.release, 'data-secrets-before'));
	writeFileSync(join(s.release, 'data-secrets-before', 'redis-password'), 'old');
	const run = s.start();
	assert.equal(run.status, 0, run.stderr);
	assert.equal(readFileSync(join(s.root, 'data-secrets', 'redis-password'), 'utf8'), 'new');
	assert.ok(!existsSync(join(s.release, 'data-secrets-before')));
});

test('while a release is deployed in waves its copies stay, and only a part with none running is started', () => {
	const s = server();
	const next = writeRelease(s.root, NEXT);
	writeFileSync(join(s.root, 'deploying'), `${NEXT}\n`);
	mkdirSync(join(next, 'data-secrets-before'));
	s.docker.change((state) => {
		state.containers = state.containers.filter((c) => c.service !== 'api');
		state.containers.push(s.docker.container('api', 3, { folder: next }));
	});
	s.docker.run('stop', 'storefront-1-first', 'storefront-2-first', 'worker-1-first');
	const run = s.start();
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(s.docker.running('api'), ['api-3']);
	assert.deepEqual(s.docker.running('storefront'), ['storefront-1', 'storefront-2']);
	assert.deepEqual(s.docker.running('worker'), ['worker-1']);
	assert.ok(existsSync(join(next, 'data-secrets-before')), 'the deploy puts back what it replaced itself');
});

test('stopped on purpose stays stopped: a part that moved, workers a move paused, a server that left the layout', () => {
	const s = server();
	mkdirSync(join(s.root, 'moves'));
	writeFileSync(join(s.root, 'moves', 'redis'), 'stopped=1\ncontainer=redis-1-first\n');
	writeFileSync(join(s.root, 'moves', 'workers'), '1\n');
	s.docker.run('stop', 'redis-1-first', 'worker-1-first', 'api-1-first');
	assert.equal(s.start().status, 0);
	assert.deepEqual(
		s.docker.running(),
		ALL.filter((name) => name !== 'redis-1'),
	);
	// A mark no move has cleared for six hours holds nothing any more.
	spawnSync('touch', ['-t', '202001010000', join(s.root, 'moves', 'workers')]);
	assert.equal(s.start().status, 0);
	assert.deepEqual(s.docker.running('worker'), ['worker-1']);
	const gone = server();
	writeFileSync(join(gone.release, '.retired'), '');
	gone.docker.run('stop', 'api-1-first', 'api-2-first', 'worker-1-first');
	const run = gone.start();
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual([...gone.docker.running('api'), ...gone.docker.running('worker')], []);
});

test('a copy held out of traffic stays out after the restart, and a held worker is told so again', () => {
	const s = server();
	mkdirSync(join(s.root, 'status'), { recursive: true });
	const held = (service) => ({ service, by: 'owner', kind: 'held', reason: 'looking at it', since: 'x' });
	writeFileSync(
		s.status('traffic.json'),
		JSON.stringify({ copies: { 'saha-textile-api-2': held('api'), 'saha-textile-worker-1': held('worker') } }),
	);
	assert.equal(s.start().status, 0);
	const list = readFileSync(join(s.root, 'edge', 'snippets', 'upstreams', 'api.conf'), 'utf8');
	assert.match(list, /server saha-textile-api-1:4000 resolve max_fails=3/);
	assert.match(list, /server saha-textile-api-2:4000 resolve down;/);
	assert.match(s.docker.log(), /docker exec saha-textile-worker-1 wget .*\/control\/hold/);
});

test('a part that does not come back is reported once, looked at again, and the report ends when it is back', () => {
	const s = server();
	writeFileSync(join(s.dir, 'sick-storefront'), '');
	writeFileSync(join(s.dir, 'refuse-worker'), '');
	s.docker.run('stop', 'worker-1-first');
	const run = s.start();
	assert.equal(run.status, 1);
	const words = 'After a restart of this server these parts did not come back: worker, shop.';
	assert.match(run.stderr, new RegExp(`FAILED: ${words}`));
	const first = s.report();
	assert.match(first, new RegExp(`^\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}Z ${words}\\n$`));
	assert.equal(statSync(s.status('last-boot-failed')).mode & 0o777, 0o644, 'the agent reads it as its own user');
	// The unit's next look finds the same: the first report stands, so it is told once.
	writeFileSync(s.status('last-boot-failed'), `2026-01-01T00-00-00Z ${words}\n`);
	assert.equal(s.boot().status, 1);
	assert.equal(s.report(), `2026-01-01T00-00-00Z ${words}\n`);
	// The ten-minute look keeps it while a part is away, and ends it once all are back.
	assert.equal(s.boot('--check').status, 1);
	assert.ok(s.report());
	for (const name of ['sick-storefront', 'refuse-worker']) rmSync(join(s.dir, name));
	s.docker.run('start', 'worker-1-first');
	const back = s.boot('--check');
	assert.equal(back.status, 0, back.stderr);
	assert.equal(s.report(), null);
	assert.equal(s.boot('--check').stdout, '', 'nothing to look at');
});

test('the shop not answering through the edge, or Docker not starting, is reported too', () => {
	const s = server();
	writeFileSync(join(s.dir, 'edge-fails'), '');
	assert.equal(s.start().status, 1);
	assert.match(s.report(), /these parts did not come back: edge\./);
	const off = server();
	writeFileSync(join(off.dir, 'docker-off'), '');
	assert.equal(off.boot().status, 1);
	assert.match(off.report(), /Docker did not start, so none of its parts run\./);
});

test('beside no other change: the server’s lock is waited for, and a lock on another server for its own life only', async () => {
	const s = server();
	const holder = await holdServer(join(BIN, 'lib.sh'), s.root);
	s.docker.reboot();
	const refused = spawnSync('bash', [join(s.release, 'bin', 'boot.sh')], {
		encoding: 'utf8',
		env: { ...s.env, BOOT_LOCK_SECONDS: '1' },
	});
	assert.equal(refused.status, 1);
	assert.match(s.report(), /another change held it for 0 minutes, so its parts were not checked\./);
	await holder.kill();
	// Another server's change holds the environment: this server's parts come back all the same.
	writeFileSync(join(s.release, 'secrets', 'ops-lock.env'), 'OPS_TOKEN=not-a-real-key\n');
	writeFileSync(join(s.dir, 'env-lock'), '{"holder":"web-2:deploy:77","kind":"deploy","until":"soon"}\n409');
	const run = s.boot();
	assert.equal(run.status, 0, run.stderr);
	assert.match(
		run.stderr,
		/Another change holds the environment: web-2:deploy:77 \(deploy\) until soon\. This server's parts/,
	);
	assert.equal(s.report(), null);
});

test('nothing before the first release; the unit and its script are first-boot’s, brought to older servers by a deploy', () => {
	const fresh = server();
	rmSync(join(fresh.root, 'current'));
	assert.equal(fresh.boot().status, 0);
	assert.equal(fresh.docker.log(), '');
	const written = (path) => {
		const block = new RegExp(
			`path: ${path.replace(/[.]/g, '\\.')}\\n {4}permissions: '0\\d{3}'\\n {4}content: \\|\\n((?:(?: {6}.*)?\\n)+?)(?= {2}(?:-|#))`,
		).exec(FIRST_BOOT)?.[1];
		assert.ok(block, path);
		return block.replace(/^ {6}/gm, '');
	};
	const s = server({ units: [] });
	mkdirSync(join(s.root, 'status'));
	writeFileSync(s.status('last-boot-failed'), '2026-01-01T00-00-00Z words\n');
	const sync = () =>
		spawnSync('bash', ['-c', `source "${join(BIN, 'lib.sh')}"\nsync_reboot "${s.release}"`], {
			encoding: 'utf8',
			env: s.env,
		});
	const run = sync();
	assert.equal(run.status, 0, run.stderr);
	assert.equal(run.stderr, '');
	assert.equal(s.text(s.env.BOOT_SCRIPT), written('/usr/local/sbin/saha-textile-boot'));
	assert.equal(statSync(s.env.BOOT_SCRIPT).mode & 0o777, 0o755);
	assert.equal(s.text(s.env.BOOT_UNIT), written('/etc/systemd/system/saha-textile-boot.service'));
	assert.ok(existsSync(join(s.dir, 'units', 'saha-textile-boot.service')), 'enabled');
	assert.doesNotMatch(s.text(join(s.dir, 'systemctl.log')), /start .*saha-textile-boot/, 'never started by a deploy');
	assert.equal(s.report(), null, 'a deploy has just checked every part');
	assert.match(FIRST_BOOT, /\[systemctl, enable, saha-textile-boot\.service\]/);
	// The script hands over to the live release's own boot.sh, or, when that is older than it, to the one before it.
	const script = written('/usr/local/sbin/saha-textile-boot').replaceAll('/opt/saha-textile', s.root);
	const older = writeRelease(s.root, NEXT);
	rmSync(join(older, 'bin', 'boot.sh'));
	rmSync(join(s.root, 'current'));
	spawnSync('ln', ['-s', older, join(s.root, 'current')]);
	spawnSync('ln', ['-s', s.release, join(s.root, 'previous')]);
	writeFileSync(join(s.release, 'bin', 'boot.sh'), 'echo "handed over"\n');
	assert.equal(spawnSync('sh', ['-c', script], { encoding: 'utf8' }).stdout, 'handed over\n');
});

test('the Release Console’s own server: its reboot stops nothing by hand, so Docker brings its containers back', () => {
	const read = (name) => readFileSync(join(ROOT, 'docker/release-console', name), 'utf8');
	const check = /path: \/usr\/local\/sbin\/saha-textile-reboot-check\n[\s\S]*?content: \|\n((?: {6}.*\n)+)/.exec(
		read('first-boot.yaml'),
	)[1];
	assert.match(check, /shutdown -r now/);
	assert.doesNotMatch(check, /docker|compose|\bstop\b/);
	const compose = read('server.compose.yaml');
	const services = /^services:\n((?:(?: .*)?\n)+)/m.exec(compose)[1].match(/^ {2}[a-z-]+:$/gm);
	assert.deepEqual(services, ['  console:', '  cloudflared:']);
	assert.equal(compose.match(/^\s+restart: unless-stopped$/gm).length, services.length);
});
