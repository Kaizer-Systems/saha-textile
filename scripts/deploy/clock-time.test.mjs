/**
 * Time from one place (F-TIME): every server's first boot installs chrony, lets it step a clock that starts far off,
 * and writes the clock's offset to status/clock.json every minute for the Release Console's agent. The writer is run
 * here as first-boot.yaml holds it, with a stand-in chronyc.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const FIRST_BOOT = readFileSync(join(ROOT, 'docker/production/first-boot.yaml'), 'utf8');

/** The content of one write_files entry, as written to the server. */
function written(path) {
	const block = new RegExp(
		`path: ${path.replace(/[.]/g, '\\.')}\\n {4}permissions: '0\\d{3}'\\n {4}content: \\|\\n((?: {6}.*\\n| *\\n)+)`,
	).exec(FIRST_BOOT)?.[1];
	assert.ok(block, path);
	return block.replace(/^ {6}/gm, '');
}

test('first boot: chrony installed, stepping a far-off clock, and the offset writer every minute', () => {
	assert.match(FIRST_BOOT, /\npackages:\n(?: {2}- .*\n| {2}#.*\n)*? {2}- chrony\n/);
	assert.equal(written('/etc/chrony/conf.d/saha-textile.conf'), 'makestep 1 3\n');
	assert.match(
		written('/etc/systemd/system/saha-textile-clock-status.timer'),
		/OnBootSec=1min\nOnUnitActiveSec=1min\n/,
	);
	assert.match(
		written('/etc/systemd/system/saha-textile-clock-status.service'),
		/ExecStart=\/usr\/local\/sbin\/saha-textile-clock-status\n/,
	);
	assert.match(FIRST_BOOT, /- \[systemctl, enable, --now, chrony\]\n {2}- \[systemctl, restart, chrony\]\n/);
	assert.match(FIRST_BOOT, /- \[systemctl, enable, --now, saha-textile-clock-status\.timer\]\n/);
});

test('the offset writer: chrony’s offset in milliseconds, its stratum and leap status, or nulls when it does not answer', () => {
	const dir = mkdtempSync(join(tmpdir(), 'clock-'));
	const bin = join(dir, 'bin');
	mkdirSync(bin);
	const script = join(dir, 'clock-status');
	writeFileSync(script, written('/usr/local/sbin/saha-textile-clock-status'));
	chmodSync(script, 0o755);
	const chronyc = (text) => {
		writeFileSync(join(bin, 'chronyc'), `#!/bin/sh\n[ "$1 $2" = "-c tracking" ] || exit 2\n${text}`);
		chmodSync(join(bin, 'chronyc'), 0o755);
	};
	const run = () => {
		const result = spawnSync('sh', [script], {
			encoding: 'utf8',
			env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: join(dir, 'root') },
		});
		assert.equal(result.status, 0, result.stderr);
		return JSON.parse(readFileSync(join(dir, 'root', 'status', 'clock.json'), 'utf8'));
	};
	chronyc(
		"echo 'A9FEA97B,169.254.169.123,3,1765900000.123,-0.000412345,0.000001,0.000020,-12.345,0.001,0.010,0.000300,0.000150,64.2,Normal'\n",
	);
	const fine = run();
	assert.deepEqual({ ...fine, at: undefined }, { offsetMs: -0.412, stratum: 3, leap: 'Normal', at: undefined });
	assert.match(fine.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
	chronyc("echo 'X,Y,2,1,0.75,0,0,0,0,0,0,0,64,Normal'\n");
	assert.equal(run().offsetMs, 750, 'three quarters of a second: past the 500 ms alert');
	chronyc('exit 1\n');
	assert.deepEqual({ ...run(), at: undefined }, { offsetMs: null, stratum: null, leap: null, at: undefined });
	assert.ok(!existsSync(join(dir, 'root', 'status', 'clock.json.new')), 'written whole, then moved');
});
