/**
 * Every server's clock is set and watched (F-TIME): a release puts in place what the server lacks (chrony and the
 * minute's report for the Release Console), never touching a chrony that runs; a new server waits for its first time from
 * a time server before the database starts; and a clock too far off stops the release before anything starts
 * (bin/lib.sh check_clock). The console's own server does the same for itself (receive-console-agent.test.mjs).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { digitalOceanFirewall } from './layout/firewall.mjs';
import { ROOT } from './plan-layout.mjs';
import { UNSYNCED, installClock, tracking } from './stand-in-clock.mjs';
import { firewallRules } from '../server/servers.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const text = (path) => readFileSync(join(ROOT, path), 'utf8');
const LIB = text('docker/production/bin/lib.sh');
const TIMER = 'saha-textile-clock-status.timer';
const INSTALL =
	'apt-get -qq -y -o DPkg::Lock::Timeout=120 -o Acquire::http::Timeout=20 -o Acquire::Retries=2 --no-install-recommends install ca-certificates chrony';

/** Runs <lines> after lib.sh. `--norc`: with Node's socket for its input, bash would read the user's own .bashrc, and its PATH. */
const bash = (lines, env = process.env) =>
	spawnSync('/bin/bash', ['--norc', '-c', `source "${BIN}/lib.sh"; ${lines}`], { encoding: 'utf8', env });

/** The lines both scripts share. */
const shared = (script) =>
	script.slice(script.indexOf("# ---- The server's clock ---"), script.indexOf("# ---- end of the server's clock"));

/** A server with a stand-in clock; `live`: a release runs on it already. */
function server({ live = true, env = 'production', containers = '', ...clock } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'server-clock-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r2');
	mkdirSync(release, { recursive: true });
	writeFileSync(join(release, 'release.env'), `DEPLOY_ENV=${env}\n`);
	if (live) symlinkSync(release, join(root, 'current'));
	const kept = installClock({ dir, ...clock });
	writeFileSync(join(dir, 'bin', 'docker'), `#!/bin/sh\nprintf '%s' '${containers}'\n`);
	chmodSync(join(dir, 'bin', 'docker'), 0o755);
	const check = () => {
		const run = bash(`check_clock "${release}"; echo went on`, { ...kept.env, SAHA_TEXTILE_ROOT: root });
		return { status: run.status, out: run.stdout.split('\n').slice(0, -1), err: run.stderr };
	};
	return { ...kept, dir, root, release, check };
}
const RIGHT = ["Checking this server's clock", 'The clock is right', 'went on'];

test('the same lines keep the clock of the shop’s servers and of the console’s own, and first boot writes the same files', () => {
	assert.ok(shared(LIB).length > 3000);
	assert.equal(shared(text('docker/release-console/bin/receive-console.sh')), shared(LIB));
	for (const [file, folder] of [
		['docker/production/first-boot.yaml', '/opt/saha-textile'],
		['docker/release-console/first-boot.yaml', '/opt/saha-textile-release-console'],
	]) {
		const boot = text(file);
		const written = (path) => {
			const block = new RegExp(
				`path: ${path.replace(/[.]/g, '\\.')}\\n {4}permissions: '(0\\d{3})'\\n {4}content: \\|\\n((?: {6}.*\\n| *\\n)+)`,
			).exec(boot);
			assert.ok(block, `${file}: ${path}`);
			return [block[1], block[2].replace(/^ {6}/gm, '')];
		};
		const prints = (call) => bash(call).stdout;
		assert.deepEqual(written('/etc/chrony/conf.d/saha-textile.conf'), ['0644', prints('clock_conf')]);
		assert.deepEqual(written('/usr/local/sbin/saha-textile-clock-status'), ['0755', prints('clock_script')]);
		assert.deepEqual(written('/etc/systemd/system/saha-textile-clock-status.service'), [
			'0644',
			prints(`clock_service ${folder}`),
		]);
		assert.deepEqual(written(`/etc/systemd/system/${TIMER}`), ['0644', prints('clock_timer')]);
		assert.match(boot, /\ntimezone: Etc\/UTC\n/, file);
		assert.match(boot, /\npackages:\n(?: {2}- .*\n| {2}#.*\n)*? {2}- chrony\n/, file);
		assert.match(boot, /- \[systemctl, enable, --now, chrony\]\n {2}- \[systemctl, restart, chrony\]\n/, file);
		assert.match(boot, /- \[systemctl, enable, --now, saha-textile-clock-status\.timer\]\n/, file);
	}
});

test('the limits are the console’s and the servers’ own: told past 500 ms, stopped past 5 seconds', () => {
	const ms = (path, name) =>
		Number(new RegExp(`export const ${name} = ([\\d_]+);`).exec(text(path))?.[1].replace('_', ''));
	const inLib = (name) => Number(new RegExp(`\\n${name}=(\\d+)\\n`).exec(LIB)?.[1]);
	assert.equal(inLib('CLOCK_WARN_MS'), ms('packages/release-console-contracts/src/agent.ts', 'CLOCK_ALERT_MS'));
	assert.equal(
		inLib('CLOCK_STOP_MS'),
		ms('packages/release-console-contracts/src/scaler.ts', 'SCALER_CLOCK_AHEAD_MS'),
	);
	assert.deepEqual([inLib('CLOCK_WARN_MS'), inLib('CLOCK_STOP_MS')], [500, 5000]);
});

test('a running server made before chrony gets it with its report, and its clock is never set in one jump', () => {
	const s = server({ chrony: 'missing', says: [UNSYNCED, UNSYNCED, tracking(120)] });
	const first = s.check();
	assert.equal(first.status, 0, first.err);
	assert.deepEqual(first.out, [
		"Checking this server's clock",
		"Installing chrony, which keeps this server's clock",
		'chrony corrects the clock a little at a time, never in one jump: something runs here',
		"The clock's report for the Release Console brought up to date",
		'The clock is right',
		'went on',
	]);
	assert.equal(first.err, '');
	// It only slews from its very first start: that is in place, and read by systemd, before the package starts it.
	assert.equal(s.noStep(), 'DAEMON_OPTS="-F 1 -R"\n');
	const calls = s.calls();
	assert.ok(calls.indexOf('systemctl daemon-reload') < calls.indexOf(INSTALL));
	assert.ok(calls.includes(INSTALL));
	assert.ok(!calls.some((call) => /(start|--now) chrony/.test(call)), 'the package started it');
	assert.equal(s.read('chrony/conf.d/saha-textile.conf'), 'makestep 1 3\n');
	assert.equal(statSync(s.path('sbin/clock-status')).mode & 0o777, 0o755);
	assert.equal(statSync(s.path(`units/${TIMER}`)).mode & 0o777, 0o644);
	assert.deepEqual(s.units(), { on: ['chrony', TIMER], enabled: ['chrony', TIMER] });
	// The next release finds everything there: nothing is written, started, restarted or installed.
	assert.deepEqual(s.check().out, RIGHT);
	assert.deepEqual(
		s.calls().filter((call) => !/^systemctl is-(active|enabled) |^timedatectl show /.test(call)),
		[],
	);
});

test('a new server’s chrony may set the clock at once, and the database waits for the first time from a time server', () => {
	const s = server({ live: false, chrony: 'missing', says: [UNSYNCED, UNSYNCED, tracking(42_000), tracking(3)] });
	const run = s.check();
	assert.equal(run.status, 0, run.err);
	assert.deepEqual(run.out.slice(-2), ['The clock is right', 'went on']);
	assert.equal(s.noStep(), null, 'nothing runs here yet, so chrony starts as usual');
	assert.ok(!run.out.some((line) => /never in one jump/.test(line)));
	// One its first boot set up: nothing to add, only the wait.
	const booted = server({ live: false, says: [UNSYNCED, tracking(-0.4)] });
	booted.check();
	booted.says([UNSYNCED, tracking(-0.4)]);
	assert.deepEqual(booted.check().out, RIGHT);
});

test('a new server whose clock was never set starts nothing, and says what to look at', () => {
	const unsynced = server({ live: false, says: [UNSYNCED] }).check();
	assert.equal(unsynced.status, 1);
	assert.ok(!unsynced.out.includes('went on'));
	assert.match(
		unsynced.err,
		/^FAILED: This server's clock was never set: chrony has no answer from its time servers.*UDP 123 and TCP 4460 outwards\)\. Nothing was started: .*Deploy again once/m,
	);
	// Stratum 16 is chrony's "no": an offset beside it says nothing.
	assert.equal(server({ live: false, says: [tracking(0, { stratum: 16 })] }).check().status, 1);
	// chrony could not be installed: the warning says it, and the release stops.
	const none = server({ live: false, chrony: 'missing' });
	none.refuse('apt-get');
	const run = none.check();
	assert.equal(run.status, 1);
	assert.match(
		run.err,
		/^WARNING: chrony could not be installed.*apt-get install chrony over SSH\.\nFAILED: This server's clock was never set: chrony does not answer/,
	);
	// The report is there all the same, so the console can say that chrony does not answer.
	assert.ok(existsSync(none.path('sbin/clock-status')));
	// Containers of an earlier try that got further count as a server that runs: warned, not stopped.
	const tried = server({ live: false, containers: 'mongo-id', says: [UNSYNCED] }).check();
	assert.equal(tried.status, 0);
	assert.match(tried.err, /^WARNING: The release goes ahead, but chrony has no answer/m);
});

test('on a running shop an unknown clock is a warning, over 500 ms too, and past 5 seconds either way the release stops', () => {
	const said = (says, more = {}) => server({ says: [says], ...more }).check();
	assert.match(
		said(UNSYNCED).err,
		/^WARNING: The release goes ahead, but chrony has no answer from its time servers/m,
	);
	const silent = server({ chrony: 'missing' });
	silent.refuse('apt-get');
	const quiet = silent.check();
	assert.equal(quiet.status, 0);
	assert.match(quiet.err, /WARNING: The release goes ahead, but chrony does not answer/);
	for (const ms of [500, -500, 0]) assert.deepEqual([said(tracking(ms)).err, said(tracking(ms)).status], ['', 0]);
	assert.equal(
		said(tracking(501)).err,
		"WARNING: The release goes ahead, but this server's clock is 501 ms slow; chrony corrects it a little at a time, at most 5 seconds each minute.\n",
	);
	assert.match(
		said(tracking(-5000)).err,
		/^WARNING: The release goes ahead, but this server's clock is 5000 ms fast;/,
	);
	for (const [ms, words] of [
		[5001, '5001 ms slow'],
		[-3_600_000, '3600000 ms fast'],
	]) {
		const far = said(tracking(ms));
		assert.equal(far.status, 1);
		assert.deepEqual(far.out.includes('went on'), false);
		assert.match(
			far.err,
			new RegExp(
				`^FAILED: The release was not started, because this server's clock is ${words};.*Past 5 seconds .*chronyc makestep over SSH, and deploy again\\.\\n$`,
			),
		);
	}
});

test('a chrony that stopped is started again without a jump; one that only would not start with the server is enabled', () => {
	const stopped = server({ chrony: 'stopped' });
	const run = stopped.check();
	assert.ok(run.out.includes('Starting chrony, which was not running'));
	assert.equal(stopped.noStep(), 'DAEMON_OPTS="-F 1 -R"\n');
	assert.ok(stopped.units().on.includes('chrony') && stopped.units().enabled.includes('chrony'));
	const fresh = server({ live: false, chrony: 'stopped' });
	assert.equal(fresh.check().status, 0);
	assert.equal(fresh.noStep(), null);
	const manual = server();
	manual.check();
	spawnSync('rm', [manual.path('clock/enabled/chrony')]);
	manual.calls();
	assert.deepEqual(manual.check().out, RIGHT);
	assert.deepEqual(
		manual.calls().filter((call) => call.endsWith(' chrony')),
		['systemctl is-active --quiet chrony', 'systemctl is-enabled --quiet chrony', 'systemctl enable chrony'],
	);
});

test('what cannot be put in place is one warning each, and never stops a running shop’s release', () => {
	const warned = (change, words, options = {}) => {
		const s = server(options);
		change(s);
		const run = s.check();
		assert.equal(run.status, 0, run.err);
		assert.match(run.err, words);
		return s;
	};
	warned(
		(s) => s.refuse('systemctl enable --now chrony'),
		/^WARNING: chrony does not start: read systemctl status chrony/m,
		{
			chrony: 'stopped',
		},
	);
	// Without the way to keep it from jumping, chrony is not installed at all.
	const kept = warned(
		(s) => writeFileSync(join(s.dir, 'run', 'chrony.service.d'), ''),
		/^WARNING: chrony could not be installed/m,
		{ chrony: 'missing' },
	);
	assert.ok(!kept.calls().some((call) => call.startsWith('apt-get')));
	warned((s) => {
		s.refuse('systemctl enable chrony');
		spawnSync('rm', [s.path('clock/enabled/chrony')]);
	}, /^WARNING: chrony would not start with the server/m);
	warned((s) => writeFileSync(join(s.dir, 'chrony'), ''), /^WARNING: chrony's settings could not be written/m);
	warned((s) => writeFileSync(join(s.dir, 'sbin'), ''), /^WARNING: The clock's report .* could not be installed/m);
	warned((s) => s.refuse(`systemctl restart ${TIMER}`), /^WARNING: The clock's report .* could not be installed/m);
});

test('a server on another time zone is told; a local release and a machine without systemd are left alone', () => {
	const kolkata = server({ zone: 'Asia/Kolkata' }).check();
	assert.equal(kolkata.status, 0);
	assert.match(
		kolkata.err,
		/^WARNING: This server's time zone is not UTC: run timedatectl set-timezone Etc\/UTC over SSH\./,
	);
	assert.equal(server({ zone: 'UTC' }).check().err, '');
	const unknown = server();
	unknown.refuse('timedatectl');
	assert.equal(unknown.check().err, '');
	for (const s of [server({ env: 'local' }), server({ systemd: false })]) {
		assert.deepEqual([s.check().out, s.calls()], [['went on'], []]);
	}
});

test('the proof’s deploys, on a computer or a CI runner that systemd runs, never touch that machine’s clock', () => {
	const proof = text('scripts/production-proof.sh');
	assert.match(proof, /\nexport SYSTEMD_RUN="\$PROOF\/no-systemd"\n/);
	assert.ok(proof.indexOf('export SYSTEMD_RUN=') < proof.indexOf('/bin/deploy.sh"'));
	// The split-server proof's stand-in servers are Docker's own Alpine image, which has no systemd.
	assert.match(text('docker/split-server/server.Dockerfile'), /\nFROM docker:[\d.]+-dind/);
});

test('both deploys check the clock on the server before anything is pulled, saved or started', () => {
	const deploy = text('docker/production/bin/deploy.sh');
	const own = deploy.slice(deploy.indexOf('[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0'));
	assert.match(own, /\ncheck_server_size "\$RELEASE"\n(?:#[^\n]*\n)*check_clock "\$RELEASE"\n/);
	for (const later of ['own_secrets', 'backup.sh', "say 'Pulling images'", "say 'Starting data services'"])
		assert.ok(own.indexOf('check_clock "$RELEASE"') < own.indexOf(later), later);
	assert.ok(own.indexOf('exit 0') < own.indexOf('check_clock "$RELEASE"'), 'not by --check-only');
	const stage = /\nwave_stage\(\) \{\n([\s\S]*?)\n\}\n/.exec(text('docker/production/bin/deploy-wave.sh'))?.[1] ?? '';
	assert.match(stage, /\tcheck_server_size "\$RELEASE"\n(?:\t#[^\n]*\n)*\tcheck_clock "\$RELEASE"\n/);
	assert.ok(stage.indexOf('check_clock "$RELEASE"') < stage.indexOf('--profile ops pull'));
});

test('every firewall lets chrony out to its time servers: UDP 123, and TCP 4460 for their keys (NTS)', () => {
	const cloudflare = Array.from({ length: 6 }, (_, n) => `10.${n}.0.0/16`);
	const plan = { server: 'web-1', name: 'web-1', tag: 'web-1', inbound: [] };
	const out = digitalOceanFirewall(plan, cloudflare).outbound_rules;
	for (const protocol of ['tcp', 'udp'])
		assert.deepEqual(
			out.find((rule) => rule.protocol === protocol),
			{ protocol, ports: '0', destinations: { addresses: ['0.0.0.0/0', '::/0'] } },
		);
	const rules = firewallRules(cloudflare).outbound.split(' ');
	for (const protocol of ['tcp', 'udp'])
		assert.ok(rules.includes(`protocol:${protocol},ports:all,address:0.0.0.0/0,address:::/0`), protocol);
	for (const file of ['docker/production/first-boot.yaml', 'docker/release-console/first-boot.yaml'])
		assert.match(text(file), /- \[ufw, default, allow, outgoing\]\n/, file);
});
