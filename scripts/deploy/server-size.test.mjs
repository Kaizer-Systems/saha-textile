/**
 * A server smaller than its layout plans it is refused before a deploy starts anything (bin/lib.sh
 * check_server_size): the layout fits every part's memory to the size it names, and writes that size into the server's
 * release.env (scripts/deploy/layout/split.mjs); the deploy reads the machine's own memory and stops when it is less.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { plannedSize } from './layout/split.mjs';
import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');

/** check_server_size on a machine whose /proc/meminfo says `meminfo` (null: none), for a release with these lines. */
function check(releaseEnv, meminfo) {
	const dir = mkdtempSync(join(tmpdir(), 'server-size-'));
	const release = join(dir, 'release');
	const proc = join(dir, 'proc');
	mkdirSync(release);
	mkdirSync(proc);
	writeFileSync(join(release, 'release.env'), releaseEnv);
	if (meminfo !== null) writeFileSync(join(proc, 'meminfo'), meminfo);
	return spawnSync('bash', ['-c', 'source "$LIB"; check_server_size "$RELEASE"; echo held'], {
		encoding: 'utf8',
		env: { ...process.env, LIB: join(BIN, 'lib.sh'), RELEASE: release, PROC_ROOT: proc },
	});
}

/** /proc/meminfo as a machine of this many MB writes it. */
const meminfo = (mb) =>
	`MemTotal:       ${mb * 1024} kB\nMemFree:          123456 kB\nMemAvailable:   ${mb * 512} kB\n`;
const PLANNED_8GB = 'DEPLOY_ENV=production\nSERVER_SIZE=s-4vcpu-8gb\nSERVER_MEMORY_MB=8192\n';

test('the layout writes the size it fitted the memory to into the server’s release', () => {
	assert.deepEqual(plannedSize({ size: 's-4vcpu-8gb', memoryMb: 8192 }), [
		['SERVER_SIZE', 's-4vcpu-8gb'],
		['SERVER_MEMORY_MB', '8192'],
	]);
	// A size that names no memory has no figure to hold a machine to (the plan itself stops on it).
	assert.deepEqual(plannedSize({ size: 'custom', memoryMb: null }), []);
});

test('a machine as large as its plan deploys; one sold as that size and reporting a little less does too', () => {
	// What an 8 GB and a 4 GB machine report: the kernel keeps its own share.
	for (const [env, mb] of [
		[PLANNED_8GB, 8192],
		[PLANNED_8GB, 7941],
		['DEPLOY_ENV=staging\nSERVER_SIZE=s-2vcpu-4gb\nSERVER_MEMORY_MB=4096\n', 3915],
		// Larger than planned is no fault.
		['DEPLOY_ENV=staging\nSERVER_SIZE=s-2vcpu-4gb\nSERVER_MEMORY_MB=4096\n', 16000],
	]) {
		const run = check(env, meminfo(mb));
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.stdout, 'held\n');
	}
});

test('a machine smaller than its plan is refused, with both ways out: production made at 4 GB and planned at 8 GB', () => {
	const run = check(PLANNED_8GB, meminfo(3915));
	assert.equal(run.status, 1);
	assert.equal(run.stdout, '');
	assert.equal(
		run.stderr,
		'FAILED: This server has 3915 MB of memory and its layout plans it at s-4vcpu-8gb (8192 MB), so its parts’ memory would not fit. Resize the server to s-4vcpu-8gb before deploying (pnpm server:plan -- production lists the step), or give the environment a layout that names this server’s real size.\n'.replaceAll(
			'’',
			"'",
		),
	);
	// Just under nine tenths of the plan is still too small.
	assert.equal(check(PLANNED_8GB, meminfo(7300)).status, 1);
});

test('a release with no planned size has nothing to compare; a machine whose memory cannot be read is not waved through', () => {
	const none = check('DEPLOY_ENV=staging\n', meminfo(512));
	assert.equal(none.status, 0, none.stderr);
	const unread = check(PLANNED_8GB, null);
	assert.equal(unread.status, 1);
	assert.match(
		unread.stderr,
		/^FAILED: This server's memory could not be read \(.*\/proc\/meminfo\), so it cannot be held to its layout's size \(s-4vcpu-8gb\)\.\n$/,
	);
	const garbled = check(PLANNED_8GB, 'MemTotal: plenty\n');
	assert.equal(garbled.status, 1);
});

test('both deploys check it on the server before anything is pulled or started', () => {
	const deploy = readFileSync(join(BIN, 'deploy.sh'), 'utf8');
	const own = deploy.slice(deploy.indexOf('[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0'));
	// After the release folder's own checks, before the secrets are handed out, the backup and the pull.
	assert.match(own, /\ncheck_inputs\n(?:#[^\n]*\n)*check_server_size "\$RELEASE"\n/);
	assert.ok(own.indexOf('check_server_size "$RELEASE"') < own.indexOf('own_secrets'));
	assert.ok(own.indexOf('check_server_size "$RELEASE"') < own.indexOf('backup.sh'));
	assert.ok(own.indexOf('check_server_size "$RELEASE"') < own.indexOf("say 'Pulling images'"));
	// --check-only runs anywhere (the local pipeline), so it does not read a machine.
	assert.ok(own.indexOf('exit 0') < own.indexOf('check_server_size "$RELEASE"'));
	const wave = readFileSync(join(BIN, 'deploy-wave.sh'), 'utf8');
	const stage = /\nwave_stage\(\) \{\n([\s\S]*?)\n\}\n/.exec(wave)?.[1] ?? '';
	assert.match(stage, /^\tcheck_layout_release\n(?:\t#[^\n]*\n)*\tcheck_server_size "\$RELEASE"\n/);
	assert.ok(stage.indexOf('check_server_size "$RELEASE"') < stage.indexOf('--profile ops pull'));
});
