/**
 * The worker's health check (docker/images/worker-health.sh): it ends a worker that gives no answer at all, so that the
 * container's restart rule starts it again, and leaves every other one alone. `wget` and `pkill` are stand-ins; the whole
 * way through a real container is in scripts/production-proof.sh.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const SCRIPT = join(ROOT, 'docker/images/worker-health.sh');

/** A container's worker: what it answers now, the signals it was sent, and what the container's log says. */
function worker(t) {
	const dir = mkdtempSync(join(tmpdir(), 'worker-health-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = (name) => join(dir, name);
	const read = (name) => (existsSync(file(name)) ? readFileSync(file(name), 'utf8') : '');
	const program = (name, body) => {
		writeFileSync(file(name), `#!/bin/sh\n${body}\n`);
		chmodSync(file(name), 0o755);
	};
	program('wget', `for asked; do :; done\nexec sh "${file('answer')}" "\${asked##*/}"`);
	program('pkill', `echo "$*" >> "${file('signals')}"`);
	const env = {
		...process.env,
		PATH: `${dir}:${process.env.PATH}`,
		WORKER_HEALTH_COUNT: file('count'),
		WORKER_HEALTH_LOG: file('log'),
	};
	const states = { ready: 'exit 0', notReady: '[ "$1" = live ]', silent: 'exit 1', cutOff: 'kill -9 $PPID; exit 1' };
	return {
		/** So many checks while the worker is in this state; whether each found it healthy. */
		checks(times, state) {
			writeFileSync(file('answer'), states[state]);
			return Array.from({ length: times }, () => spawnSync('sh', [SCRIPT], { env }).status === 0);
		},
		/** The container starts again: its own memory is empty. */
		restarted: () => rmSync(file('count')),
		signals: () => read('signals').trim().split('\n').filter(Boolean),
		log: () => read('log').trim().split('\n').filter(Boolean),
	};
}

const all = (value, times) => Array.from({ length: times }, () => value);

test('a worker that takes jobs is healthy, and one that only says it is not ready is unhealthy; neither is ended', (t) => {
	const one = worker(t);
	assert.deepEqual(one.checks(3, 'ready'), all(true, 3));
	assert.deepEqual(one.checks(30, 'notReady'), all(false, 30));
	assert.deepEqual(one.signals(), []);
	assert.deepEqual(one.log(), []);
});

test('a worker that gives no answer for eight checks is told to stop, two checks later ended, and the log says why once', (t) => {
	const one = worker(t);
	one.checks(1, 'ready');
	assert.deepEqual(one.checks(7, 'silent'), all(false, 7));
	assert.deepEqual(one.signals(), []);
	one.checks(2, 'silent');
	assert.deepEqual(one.signals(), ['-TERM -P 1']);
	one.checks(1, 'silent');
	assert.deepEqual(one.signals(), ['-TERM -P 1', '-KILL -P 1']);
	assert.equal(one.log().length, 1);
	const said = JSON.parse(one.log()[0]);
	assert.equal(said.level, 'error');
	assert.match(said.msg, /^No answer from the worker for 8 checks in a row/);
	assert.ok(!Number.isNaN(Date.parse(said.time)));
});

test('one answer begins the count anew, also from a worker that was told to stop and is ending its jobs', (t) => {
	const one = worker(t);
	one.checks(1, 'ready');
	for (let round = 0; round < 4; round += 1) {
		one.checks(7, 'silent');
		one.checks(1, 'notReady');
	}
	assert.deepEqual(one.signals(), []);
	one.checks(8, 'silent');
	one.checks(1, 'notReady');
	one.checks(7, 'silent');
	assert.deepEqual(one.signals(), ['-TERM -P 1']);
});

test('a worker that has not answered yet since its container started is still starting: it is never ended', (t) => {
	const one = worker(t);
	assert.deepEqual(one.checks(40, 'silent'), all(false, 40));
	assert.deepEqual(one.signals(), []);
	one.checks(1, 'ready');
	one.checks(10, 'silent');
	assert.equal(one.signals().length, 2);
	one.restarted();
	one.checks(40, 'silent');
	assert.equal(one.signals().length, 2);
});

test('a check that is cut off before it has its answer counts', (t) => {
	const one = worker(t);
	one.checks(1, 'ready');
	one.checks(7, 'cutOff');
	one.checks(1, 'silent');
	assert.deepEqual(one.signals(), ['-TERM -P 1']);
});

test('the worker’s container has what the check needs: the script, a first process of its own, and the restart rule', () => {
	const read = (path) => readFileSync(join(ROOT, path), 'utf8');
	assert.match(
		read('docker/images/Dockerfile'),
		/^COPY --chmod=755 docker\/images\/worker-health\.sh \/usr\/local\/bin\/worker-health$/m,
	);
	assert.match(read('docker/production/parts/base.yaml'), /^ {2}restart: unless-stopped$/m);
	const worker = (path) =>
		read(path)
			.split(/^ {2}worker:$/m)[1]
			.split(/^ {2}\w/m)[0];
	for (const path of ['docker/production/parts/worker.yaml', 'docker/production/compose.yaml']) {
		assert.match(worker(path), /^ {4}init: true$/m, path);
		assert.match(worker(path), /^ {6}test: \['CMD', 'worker-health'\]$/m, path);
	}
	// The local stack has no health check, but its worker ends browsers too.
	assert.match(worker('docker/stack/compose.yaml'), /^ {4}init: true$/m);
});
