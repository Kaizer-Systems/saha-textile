/**
 * The reboot rule (F-REBOOT): each server reboots in its own slot from the layout, only once a pending reboot has
 * waited 7 days, only while the database's other members are healthy, with a primary stepped down and the app copies
 * stopped first, and never in the middle of a change. bin/reboot-check.sh runs here with a stand-in shutdown and a
 * stand-in docker that keeps a container stopped by hand stopped when the daemon starts again, as Docker does; so the
 * parts are back after the reboot only because bin/boot.sh (boot.test.mjs) starts them. The timer and the script that
 * starts the check are first-boot.yaml's, kept in step with lib.sh's sync_reboot.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadLayout } from './layout/layout.mjs';
import { buildPlan } from './layout/plan.mjs';
import { envLines, writeServerRelease } from './layout/split.mjs';
import { ROOT } from './plan-layout.mjs';
import { holdServer, installDocker, installSystem } from './stand-in-docker.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const FIRST_BOOT = readFileSync(join(ROOT, 'docker/production/first-boot.yaml'), 'utf8');

/** The content of one write_files entry, as written to the server. */
function written(path) {
	const block = new RegExp(
		`path: ${path.replace(/[.]/g, '\\.')}\\n {4}permissions: '0\\d{3}'\\n {4}content: \\|\\n((?: {6}.*\\n)+)`,
	).exec(FIRST_BOOT)?.[1];
	assert.ok(block, path);
	return block.replace(/^ {6}/gm, '');
}

/** The slot (minutes after 22:30 UTC) that the current minute is 1 minute into. */
const slotNow = () => {
	const now = new Date();
	return (now.getUTCHours() * 60 + now.getUTCMinutes() - (22 * 60 + 30) - 1 + 2880) % 1440;
};

function server({
	slot = slotNow(),
	set = false,
	services = ['mongo', 'api', 'storefront', 'edge'],
	flagDays = 8,
	database = 0,
	boots = true,
} = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'reboot-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'layout'), { recursive: true });
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\nEDGE_PORT=443\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	cpSync(join(ROOT, 'docker/production/nginx'), join(release, 'nginx'), { recursive: true });
	mkdirSync(join(release, 'public'));
	writeFileSync(join(release, 'public', 'storefront.config.json'), '{}\n');
	writeFileSync(
		join(release, 'layout', 'server.env'),
		`LAYOUT_SERVER=db-2\nREBOOT_SLOT=${slot}\n${set ? 'MONGO_MEMBER_HOST=b:27018\nMONGO_MEMBERS=a:27017,b:27018,c:27019\n' : ''}`,
	);
	const flag = join(dir, 'reboot-required');
	if (flagDays !== null) {
		writeFileSync(flag, '');
		const when = new Date(Date.now() - flagDays * 86_400_000);
		spawnSync('touch', ['-t', when.toISOString().replace(/[-:T]/g, '').slice(0, 12), flag]);
	}
	// Two copies of the API, one of everything else.
	const docker = installDocker({ dir, bin, services, copies: { api: 2 }, folder: release, database });
	installSystem({ dir, bin, units: boots ? ['saha-textile-boot.service'] : [] });
	spawnSync('ln', ['-s', release, join(root, 'current')]);
	if (boots) writeFileSync(join(dir, 'boot'), '#!/bin/sh\n', { mode: 0o755 });
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		STAND_IN: dir,
		SAHA_TEXTILE_ROOT: root,
		REBOOT_FLAG: flag,
		SHUTDOWN: join(bin, 'shutdown'),
		REBOOT_CHECK: join(dir, 'reboot-check'),
		REBOOT_TIMER: join(dir, 'reboot-check.timer'),
		BOOT_SCRIPT: join(dir, 'boot'),
		BOOT_UNIT: join(dir, 'boot.service'),
		BOOT_STARTED: join(dir, 'boot.started'),
		BOOT_TIMEOUT: '3',
	};
	const check = () =>
		spawnSync('bash', [join(release, 'bin', 'reboot-check.sh'), release], { encoding: 'utf8', env });
	return { dir, root, release, env, check, docker, calls: docker.log };
}

test('in its slot, after 7 days: the app copies stop, then the server reboots', () => {
	const s = server();
	const run = s.check();
	assert.equal(run.status, 0, run.stderr);
	assert.equal(
		run.stdout,
		'Stopping this server’s app copies before the reboot\nRebooting: a pending reboot waited 7 days\n',
	);
	assert.match(
		s.calls(),
		/compose .* stop api storefront\nshutdown -r now Saha Textile: a pending reboot waited 7 days\n$/,
	);
	// The server starts again: Docker runs what was running, and leaves off what was stopped by hand. What brings
	// those back is bin/boot.sh, run at every start (boot.test.mjs).
	s.docker.reboot();
	assert.deepEqual(s.docker.running(), ['edge-1', 'mongo-1']);
	const boot = spawnSync('bash', [join(s.release, 'bin', 'boot.sh')], { encoding: 'utf8', env: s.env });
	assert.equal(boot.status, 0, boot.stderr);
	assert.deepEqual(s.docker.running(), ['api-1', 'api-2', 'edge-1', 'mongo-1', 'storefront-1']);
	// A server with no app copies only reboots.
	const data = server({ services: ['mongo', 'redis'] });
	assert.equal(data.check().stdout, 'Rebooting: a pending reboot waited 7 days\n');
	assert.doesNotMatch(data.calls(), / stop /);
});

test('nothing outside its slot, before 7 days, or with no reboot pending', () => {
	for (const s of [server({ slot: (slotNow() + 60) % 1440 }), server({ flagDays: 3 }), server({ flagDays: null })]) {
		const run = s.check();
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.stdout, '');
		assert.doesNotMatch(s.calls(), /shutdown/);
	}
	// No slot in the release (one server): 04:00 IST.
	const one = server();
	writeFileSync(join(one.release, 'layout', 'server.env'), '');
	assert.equal(one.check().status, 0);
});

test('a database member: only while the other members are healthy, stepping down first when it leads', () => {
	const healthy = server({ set: true });
	const run = healthy.check();
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, /^Checking the database before the reboot\nStopping/);
	// The script goes in on standard input and signs itself in: no login, and no password, is on a command line.
	assert.match(healthy.calls(), /exec -T mongo sh -c umask 077/);
	assert.doesNotMatch(healthy.calls(), /password|mongo-root/);
	assert.match(healthy.docker.stdin(), /auth\(secret\("mongo-root-username"\), secret\("mongo-root-password"\)\)/);
	assert.match(healthy.docker.stdin(), /rs\.stepDown\(60, 15\)/);
	assert.match(healthy.docker.stdin(), /member\.health !== 1/);
	assert.match(healthy.calls(), /shutdown -r now/);
	const sick = server({ set: true, database: 3 });
	assert.equal(
		sick.check().stdout,
		'Checking the database before the reboot\nNot rebooting now: another database member is not healthy, or this one could not stop leading.\n',
	);
	assert.doesNotMatch(sick.calls(), /shutdown|stop/);
});

test('never in the middle of a change: a deploy in waves, a restore, another server’s change, or one running here', async () => {
	const waves = server();
	writeFileSync(join(waves.root, 'deploying'), '20261216-120000-0123abcd\n');
	assert.equal(waves.check().stdout, 'Not rebooting now: a release is being deployed here.\n');
	// A restore that has not finished, also one that stopped half-way: nobody restarts the server under it.
	const restore = server();
	writeFileSync(join(restore.root, 'restoring'), 'Replacing the database\n');
	assert.equal(restore.check().stdout, 'Not rebooting now: a restore has not finished here.\n');
	const elsewhere = server();
	mkdirSync(join(elsewhere.release, 'secrets'));
	writeFileSync(join(elsewhere.release, 'secrets', 'ops-lock.env'), 'OPS_TOKEN=not-a-real-key\n');
	writeFileSync(
		join(elsewhere.dir, 'env-lock'),
		'{"holder":"web-2:deploy:77","kind":"deploy","until":"2026-12-16T12:09:00.000Z"}\n409',
	);
	assert.equal(
		elsewhere.check().stdout,
		'Not rebooting now: another change holds the environment: web-2:deploy:77 (deploy) until 2026-12-16T12:09:00.000Z.\n',
	);
	const here = server();
	const holder = await holdServer(join(BIN, 'lib.sh'), here.root);
	assert.equal(here.check().stdout, 'Not rebooting now: another change is running on this server.\n');
	for (const s of [waves, restore, elsewhere, here]) assert.doesNotMatch(s.calls(), /shutdown| stop /);
	// The run that held it is killed: nothing is left to clear, and the next look reboots.
	await holder.kill();
	assert.match(here.check().stdout, /Rebooting/);
});

test('without the unit that brings the parts back, nothing is stopped by hand before the reboot', () => {
	const s = server({ boots: false });
	assert.equal(s.check().stdout, 'Rebooting: a pending reboot waited 7 days\n');
	assert.doesNotMatch(s.calls(), / stop /);
	s.docker.reboot();
	assert.deepEqual(s.docker.running(), ['api-1', 'api-2', 'edge-1', 'mongo-1', 'storefront-1']);
});

test('the timer and its script: first-boot’s, brought to a server made before them by every deploy', () => {
	assert.match(written('/etc/systemd/system/saha-textile-reboot-check.timer'), /OnCalendar=\*:0\/10\n/);
	const s = server();
	const sync = (release = s.release) =>
		spawnSync('bash', ['-c', `source "${join(BIN, 'lib.sh')}"\nsync_reboot "${release}"`], {
			encoding: 'utf8',
			env: s.env,
		});
	assert.equal(sync().status, 0);
	assert.equal(
		readFileSync(join(s.dir, 'reboot-check'), 'utf8'),
		written('/usr/local/sbin/saha-textile-reboot-check'),
	);
	assert.equal(statSync(join(s.dir, 'reboot-check')).mode & 0o777, 0o755);
	assert.equal(
		readFileSync(join(s.dir, 'reboot-check.timer'), 'utf8'),
		written('/etc/systemd/system/saha-textile-reboot-check.timer'),
	);
	// Up to date: nothing written again; a release on this computer, or one before the rule: nothing at all.
	assert.equal(sync().stderr, '');
	writeFileSync(join(s.release, 'release.env'), 'DEPLOY_ENV=local\n');
	rmSync(join(s.dir, 'reboot-check'));
	assert.equal(sync().status, 0);
	assert.ok(!existsSync(join(s.dir, 'reboot-check')));
	for (const script of ['deploy.sh', 'deploy-wave.sh', 'rollback.sh']) {
		assert.match(readFileSync(join(BIN, script), 'utf8'), /sync_reboot "\$(RELEASE|target)"/, script);
	}
	// The script on the server hands over to the live release's own check.
	assert.match(
		written('/usr/local/sbin/saha-textile-reboot-check'),
		/exec bash "\$release\/bin\/reboot-check\.sh" "\$release"/,
	);
});

test('each server of a layout gets its own slot, 20 minutes apart in the layout’s order', () => {
	const dir = mkdtempSync(join(tmpdir(), 'reboot-split-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'secrets', 'api.env'), 'MONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\n');
	writeFileSync(join(release, 'secrets', 'meilisearch.toml'), 'master_key = "0123456789abcdef0123"\n');
	const layout = /** @type {import('./layout/layout.mjs').Layout} */ (
		loadLayout({
			root: ROOT,
			environment: 'production',
			file: join(ROOT, 'docker/production/layouts/examples/grouped.yaml'),
		}).layout
	);
	const plan = buildPlan(layout);
	const slots = plan.servers.map((server) => {
		const out = join(dir, server.name);
		writeServerRelease({
			release,
			plan,
			server,
			copies: layout.copies,
			layoutText: 'x\n',
			out,
			addresses: Object.fromEntries(plan.servers.map((one, index) => [one.name, `10.0.0.${index + 1}`])),
			certificate: { ca: 'CA\n', cert: 'CERT\n', key: 'KEY\n' },
			root: ROOT,
		});
		return envLines(readFileSync(join(out, 'layout', 'server.env'), 'utf8')).get('REBOOT_SLOT');
	});
	assert.deepEqual(
		slots,
		plan.servers.map((_, index) => String(index * 20)),
	);
});
