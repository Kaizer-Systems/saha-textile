/**
 * The deploy's side of the server's scaler (scaler design §1, §2): its settings file in each server's release, its
 * folder and rules on the server once a release is live (lib.sh sync_scaler), the host helper's systemd unit (the same
 * text in first-boot.yaml and lib.sh), and its image kept with the others.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { defaultLayout, loadLayout } from './layout/layout.mjs';
import { buildPlan } from './layout/plan.mjs';
import { writeServerRelease } from './layout/split.mjs';
import { ROOT } from './plan-layout.mjs';

const LIB = join(ROOT, 'docker/production/bin/lib.sh');

test('each server that runs a part that scales gets the scaler’s settings: the API’s operations key only', () => {
	const dir = mkdtempSync(join(tmpdir(), 'scaler-split-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'secrets', 'api.env'), 'OPS_TOKEN=ops-made-up\nMONGODB_PASSWORD=never-here\n');
	const layout = defaultLayout('production');
	const plan = buildPlan(layout);
	writeServerRelease({
		release,
		plan,
		server: plan.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out: join(dir, 'one'),
		root: ROOT,
	});
	assert.equal(readFileSync(join(dir, 'one', 'env', 'scaler.env'), 'utf8'), 'OPS_TOKEN=ops-made-up\n');
	assert.equal(statSync(join(dir, 'one', 'env', 'scaler.env')).mode & 0o777, 0o600);
	// A release with no API settings: the key is blank, and /ops answers nothing.
	const bare = join(dir, 'bare');
	mkdirSync(join(bare, 'secrets'), { recursive: true });
	writeFileSync(join(bare, 'release.env'), 'DEPLOY_ENV=production\n');
	writeServerRelease({
		release: bare,
		plan,
		server: plan.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out: join(dir, 'two'),
		root: ROOT,
	});
	assert.equal(readFileSync(join(dir, 'two', 'env', 'scaler.env'), 'utf8'), 'OPS_TOKEN=\n');
	writeFileSync(join(bare, 'secrets', 'api.env'), 'MONGODB_DB_NAME=x\n');
	writeServerRelease({
		release: bare,
		plan,
		server: plan.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out: join(dir, 'three'),
		root: ROOT,
	});
	assert.equal(readFileSync(join(dir, 'three', 'env', 'scaler.env'), 'utf8'), 'OPS_TOKEN=\n');
	// The tools server runs nothing that scales: no settings file.
	const tools = defaultLayout('tools');
	const toolsPlan = buildPlan(tools);
	writeServerRelease({
		release: bare,
		plan: toolsPlan,
		server: toolsPlan.servers[0],
		copies: tools.copies,
		layoutText: 'x\n',
		out: join(dir, 'tools'),
		root: ROOT,
	});
	assert.ok(!existsSync(join(dir, 'tools', 'env')));
	// Grouped: the database server has none either.
	const grouped = loadLayout({
		root: ROOT,
		environment: 'production',
		file: join(ROOT, 'docker/production/layouts/examples/grouped.yaml'),
	}).layout;
	assert.ok(grouped);
	assert.deepEqual(
		buildPlan(grouped).servers.map((server) => [
			server.name,
			server.parts.some((part) => ['shop', 'api', 'admin', 'worker'].includes(part)),
		]),
		[
			['web-1', true],
			['app-1', true],
			['db-1', false],
		],
	);
});

/** A server root and a live release, with stand-in chown, chgrp and systemctl that log what they are asked. */
function server() {
	const dir = mkdtempSync(join(tmpdir(), 'scaler-sync-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'layout'), { recursive: true });
	mkdirSync(join(release, 'env'));
	mkdirSync(join(release, 'bin'));
	mkdirSync(bin);
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'layout', 'scaling.json'), '{"every":30}\n');
	writeFileSync(join(release, 'env', 'scaler.env'), 'OPS_TOKEN=x\n');
	writeFileSync(join(release, 'bin', 'scaler-host.sh'), 'exit 0\n');
	for (const name of ['chown', 'chgrp', 'systemctl']) {
		writeFileSync(
			join(bin, name),
			`#!/bin/sh\necho "${name} $*" >>"${join(dir, 'calls.log')}"\n[ -f "${join(dir, `refuse-${name}`)}" ] && exit 1\nexit 0\n`,
		);
		chmodSync(join(bin, name), 0o755);
	}
	const unit = join(dir, 'saha-textile-scaler-host.service');
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root, SCALER_HOST_UNIT: unit };
	const sync = () =>
		spawnSync('bash', ['-c', `source "${LIB}"\nsync_scaler "${release}"`], { encoding: 'utf8', env });
	const calls = () => (existsSync(join(dir, 'calls.log')) ? readFileSync(join(dir, 'calls.log'), 'utf8') : '');
	return { dir, root, release, unit, sync, calls };
}

test('sync_scaler: the scaler’s folder and rules, its settings readable by its own user, the host helper installed and restarted', () => {
	const s = server();
	const first = s.sync();
	assert.equal(first.status, 0, first.stderr);
	assert.equal(first.stderr, '');
	for (const name of ['host', 'requests', 'out']) assert.ok(existsSync(join(s.root, 'scaler', name)), name);
	assert.equal(readFileSync(join(s.root, 'scaler', 'host', 'layout.json'), 'utf8'), '{"every":30}\n');
	assert.equal(statSync(join(s.root, 'scaler', 'host', 'layout.json')).mode & 0o777, 0o644);
	assert.equal(statSync(join(s.release, 'env', 'scaler.env')).mode & 0o777, 0o640);
	const calls = s.calls();
	assert.match(calls, /chown 1000:1000 .*\/scaler\/requests .*\/scaler\/out/);
	assert.match(calls, /chgrp 1000 .*\/env\/scaler\.env/);
	assert.match(
		calls,
		/systemctl daemon-reload\nsystemctl enable saha-textile-scaler-host\.service\nsystemctl try-restart saha-textile-scaler-host\.service\nsystemctl start saha-textile-scaler-host\.service\n/,
	);
	// The unit is first-boot.yaml's, word for word.
	const firstBoot = readFileSync(join(ROOT, 'docker/production/first-boot.yaml'), 'utf8');
	const block =
		/path: \/etc\/systemd\/system\/saha-textile-scaler-host\.service\n {4}permissions: '0644'\n {4}content: \|\n((?: {6}.*\n)+)/.exec(
			firstBoot,
		)?.[1];
	assert.ok(block);
	assert.equal(readFileSync(s.unit, 'utf8'), block.replace(/^ {6}/gm, ''));
	assert.match(firstBoot, /- \[systemctl, enable, --now, saha-textile-scaler-host\.service\]/);
	// The second time the unit is already there: only the restart.
	writeFileSync(join(s.dir, 'calls.log'), '');
	assert.equal(s.sync().status, 0);
	assert.doesNotMatch(s.calls(), /daemon-reload/);
	assert.match(s.calls(), /try-restart/);
});

test('sync_scaler never fails a deploy: each problem is one warning, and a release without the scaler cleans up', () => {
	const s = server();
	for (const name of ['chown', 'chgrp', 'systemctl']) writeFileSync(join(s.dir, `refuse-${name}`), '');
	const warned = s.sync();
	assert.equal(warned.status, 0);
	assert.match(warned.stderr, /WARNING: The scaler cannot write its requests/);
	assert.match(warned.stderr, /WARNING: The scaler cannot read its settings file/);
	assert.match(warned.stderr, /WARNING: The scaler host helper could not be installed/);
	// A release from before the scaler: no rules, no settings, no helper script.
	const old = server();
	assert.equal(old.sync().status, 0);
	spawnSync('rm', [
		'-rf',
		join(old.release, 'layout', 'scaling.json'),
		join(old.release, 'env'),
		join(old.release, 'bin', 'scaler-host.sh'),
	]);
	writeFileSync(join(old.dir, 'calls.log'), '');
	assert.equal(old.sync().stderr, '');
	assert.ok(!existsSync(join(old.root, 'scaler', 'host', 'layout.json')));
	assert.doesNotMatch(old.calls(), /chgrp|enable|systemctl start /);
	// On this computer (a local release): nothing.
	const local = server();
	writeFileSync(join(local.release, 'release.env'), 'DEPLOY_ENV=local\n');
	assert.equal(local.sync().status, 0);
	assert.ok(!existsSync(join(local.root, 'scaler')));
	// No systemd at all: the folder and rules only.
	const plain = server();
	const noSystemd = spawnSync(
		'bash',
		[
			'-c',
			`source "${LIB}"\ncommand() { [ "$2" != systemctl ] && builtin command "$@"; }\nsync_scaler "${plain.release}"`,
		],
		{
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${join(plain.dir, 'bin')}:${process.env.PATH}`,
				SAHA_TEXTILE_ROOT: plain.root,
				SCALER_HOST_UNIT: plain.unit,
			},
		},
	);
	assert.equal(noSystemd.status, 0, noSystemd.stderr);
	assert.ok(existsSync(join(plain.root, 'scaler', 'host', 'layout.json')));
	assert.doesNotMatch(plain.calls(), /systemctl/);
});

test('the deploy keeps the scaler’s image with the others, and the scaler follows every release, rollback included', () => {
	const deploy = readFileSync(join(ROOT, 'docker/production/bin/deploy.sh'), 'utf8');
	assert.equal(
		deploy.match(/for image in API_IMAGE STOREFRONT_IMAGE ADMIN_IMAGE OPS_IMAGE AGENT_IMAGE SCALER_IMAGE; do/g)
			?.length,
		2,
	);
	assert.match(deploy, /\nsync_scaler "\$RELEASE"\n/);
	assert.match(
		readFileSync(join(ROOT, 'docker/production/bin/deploy-wave.sh'), 'utf8'),
		/\n\tsync_scaler "\$RELEASE"\n/,
	);
	assert.match(readFileSync(join(ROOT, 'docker/production/bin/rollback.sh'), 'utf8'), /\nsync_scaler "\$target"\n/);
});
