import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { UNSYNCED, installClock, tracking } from '../deploy/stand-in-clock.mjs';

/**
 * receive-console.sh and the tools server's own agent (owner, 7 Dec 2026, msg 53 decision 8): started or updated from
 * the files' agent/ once the console runs, stopped when the files carry none, never a reason to fail the start.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RECEIVE = join(ROOT, 'docker/release-console/bin/receive-console.sh');
const IMAGE = `ghcr.io/kaizer-systems/saha-textile-release-console@sha256:${'a'.repeat(64)}`;
const AGENT_IMAGE = `ghcr.io/kaizer-systems/saha-textile-release-console-agent@sha256:${'b'.repeat(64)}`;
const TOKEN = 'eyJh'.padEnd(80, 'Q');
const MARK = 'zzmadeup';
const AGENT_ENV = [
	'# Written from Infisical saha-textile-tools.',
	`CONSOLE_URL=https://console.${MARK}.test`,
	'AGENT_SERVER=saha-textile-tools',
	'AGENT_ENVIRONMENT=tools',
	`AGENT_KEY=${MARK}key`,
	`CF_ACCESS_CLIENT_ID=${MARK}id`,
	`CF_ACCESS_CLIENT_SECRET=${MARK}secret`,
	'',
].join('\n');
const AGENT = {
	'agent/compose.yaml': 'name: saha-textile-release-console-agent\nservices: {}\n',
	'agent/compose.env': `AGENT_IMAGE=${AGENT_IMAGE}\n`,
	'agent/env/agent.env': AGENT_ENV,
};

/** This machine's own commands without its chrony: a GitHub runner has a real one, and each test says what its server has. */
const COMMANDS = mkdtempSync(join(tmpdir(), 'receive-commands-'));
after(() => rmSync(COMMANDS, { recursive: true, force: true }));
const linked = new Set();
for (const folder of ['/usr/bin', '/bin', '/usr/sbin', '/sbin'])
	for (const name of readdirSync(folder)) {
		if (linked.has(name) || /^chrony/.test(name)) continue;
		linked.add(name);
		symlinkSync(join(folder, name), join(COMMANDS, name));
	}

/** Runs receive-console.sh as root would, with stand-in docker, id, mountpoint, chown, chgrp and stat, in `dir`. */
function receive(dir, header, { files = {}, failOn = '', socket = true, link = false, clock = {} } = {}) {
	const bin = join(dir, 'bin');
	const root = join(dir, 'opt');
	const data = join(dir, 'mnt');
	const sent = join(dir, 'sent');
	rmSync(sent, { recursive: true, force: true });
	mkdirSync(bin, { recursive: true });
	mkdirSync(sent);
	mkdirSync(join(data, 'console'), { recursive: true });
	const log = join(dir, 'docker.log');
	writeFileSync(log, '');
	const stub = (name, body) => {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	};
	stub('id', 'echo 0');
	stub('mountpoint', 'exit 0');
	stub('chown', 'exit 0');
	stub('chgrp', `echo "chgrp $*" >> '${log}'`);
	stub('stat', socket ? 'echo 998' : 'exit 1');
	stub(
		'docker',
		`echo "gid=\${DOCKER_GID:-} $*" >> '${log}'; [ -z "\${AGENT_STATUS_DIR:-}" ] || echo "$AGENT_STATUS_DIR" >'${dir}/agent-status'; case "$*" in *'${failOn || 'never-fails'}'*) exit 1 ;; esac; [ "$1" = login ] && cat >/dev/null; exit 0`,
	);
	const wanted = {
		'server.compose.yaml': 'services: {}\n',
		'compose.env': `CONSOLE_IMAGE=${IMAGE}\n`,
		'env/server.env': 'CONSOLE_ORIGIN=https://console.example.com\n',
		'env/console.env': '# Release Console keys. Written by Deploy tools.\nCONSOLE_GITHUB_TOKEN=ghp_test\n',
		'env/tunnel-token': `${TOKEN}\n`,
		...files,
	};
	for (const [name, text] of Object.entries(wanted)) {
		if (text === null) continue;
		mkdirSync(dirname(join(sent, name)), { recursive: true });
		writeFileSync(join(sent, name), text);
	}
	if (link) symlinkSync('/etc', join(sent, 'agent'));
	const tar = spawnSync('tar', ['-C', sent, '-czf', '-', '.']).stdout;
	const r = spawnSync('bash', [RECEIVE], {
		input: Buffer.concat([Buffer.from(header), tar]),
		encoding: 'utf8',
		env: {
			// No systemd unless a test brings its own clock: this machine's own is never looked at.
			SYSTEMD_RUN: join(dir, 'no-systemd'),
			...clock,
			PATH: `${bin}:${COMMANDS}`,
			CONSOLE_SERVER_ROOT: root,
			CONSOLE_DATA_MOUNT: data,
			CONSOLE_TUNNEL_UID: String(process.getuid?.() ?? 0),
			CONSOLE_APP_UID: String(process.getuid?.() ?? 0),
		},
	});
	const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
	const agentCalls = calls.filter((c) => c.includes('--project-name saha-textile-release-console-agent'));
	return { ...r, calls, agentCalls, root };
}

function inFolder(fn) {
	const dir = mkdtempSync(join(tmpdir(), 'receive-agent-'));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const START = 'start\nkaizer-bot\nghs_token\n';

test('starts or updates the tools server’s agent once the console runs, and stops it when the files carry none', () =>
	inFolder((dir) => {
		const r = receive(dir, START, { files: AGENT });
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /The console runs on its server;[^]*Server agent started or updated/);
		const agent = join(r.root, 'agent');
		assert.equal(statSync(agent).mode & 0o777, 0o700);
		assert.equal(statSync(join(agent, 'env/agent.env')).mode & 0o777, 0o640);
		assert.equal(statSync(join(agent, 'compose.env')).mode & 0o777, 0o600);
		assert.equal(readFileSync(join(agent, 'env/agent.env'), 'utf8'), AGENT_ENV);
		// The settings file becomes the socket's group's; the image is pulled while signed in, then started.
		assert.ok(r.calls.includes(`chgrp 998 ${join(agent, 'env/agent.env')}`));
		const pulled = r.calls.indexOf(`gid= pull --quiet ${AGENT_IMAGE}`);
		assert.ok(pulled > 0);
		assert.deepEqual(
			r.agentCalls.map((c) => c.replace(/ --project-directory .* -f \S+ /, ' … ')),
			[
				'gid=998 compose --project-name saha-textile-release-console-agent … up --detach --no-build --pull never --wait --wait-timeout 60 --remove-orphans',
			],
		);
		assert.ok(r.calls.indexOf(r.agentCalls[0] ?? '') > pulled);
		assert.ok(r.calls.at(-1)?.includes('logout ghcr.io'));
		// The agent's files are never among the console's (they were set apart before its check).
		assert.equal(existsSync(join(r.root, 'env/agent.env')), false);
		assert.doesNotMatch(r.stdout + r.stderr, new RegExp(`${MARK}|ghs_token`));
		// Stopping the console leaves the agent running: the tools server keeps sending wherever the console is.
		const stopped = receive(dir, 'stop\n');
		assert.equal(stopped.status, 0, stopped.stderr);
		assert.deepEqual(stopped.agentCalls, []);
		assert.ok(existsSync(agent));
		// A start with no agent/ (no key in Infisical): the one running is stopped and its folder removed.
		const without = receive(dir, START);
		assert.equal(without.status, 0, without.stderr);
		assert.ok(without.agentCalls[0]?.endsWith(' down'));
		assert.match(without.stdout, /none in these files, so the one running here was stopped/);
		assert.equal(existsSync(agent), false);
		// Again with none: nothing to stop.
		assert.deepEqual(receive(dir, START).agentCalls, []);
		// It could not be stopped: a warning, the console runs all the same.
		receive(dir, START, { files: AGENT });
		const stuck = receive(dir, START, { failOn: 'agent/compose.yaml down' });
		assert.equal(stuck.status, 0);
		assert.match(stuck.stderr, /^WARNING: The server agent running here could not be stopped/m);
	}));

test('an agent that cannot start is one warning naming what is wrong, never a failed start', () =>
	inFolder((dir) => {
		const warned = (options, words) => {
			const r = receive(dir, START, options);
			assert.equal(r.status, 0, r.stderr);
			assert.match(r.stdout, /The console runs on its server/);
			assert.match(r.stderr, words);
			assert.doesNotMatch(r.stderr, new RegExp(MARK));
			return r;
		};
		const not = /^WARNING: The server agent was not started: /m;
		const agent = (change) => ({ files: { ...AGENT, ...change } });
		assert.deepEqual(warned({ link: true }, /agent\/ is not a folder/).agentCalls, []);
		warned(agent({ 'agent/compose.env': null }), /agent\/compose\.env is missing/);
		warned(agent({ 'agent/run.sh': 'rm -rf /' }), /holds a file that is not the agent’s/);
		warned(agent({ 'agent/compose.yaml': 'services: {}\n' }), /not the agent’s Compose part/);
		warned(agent({ 'agent/compose.env': `AGENT_IMAGE=${AGENT_IMAGE}\nDOCKER_HOST=x\n` }), /pinned by digest/);
		warned(agent({ 'agent/compose.env': '# none\n' }), /pinned by digest/);
		warned(agent({ 'agent/env/agent.env': `${AGENT_ENV}NODE_OPTIONS=--inspect\n` }), /not one of its six settings/);
		warned(
			agent({ 'agent/env/agent.env': AGENT_ENV.replace('https://', 'http://') }),
			/CONSOLE_URL .* must start with https/,
		);
		warned(agent({ 'agent/env/agent.env': `${AGENT_ENV}AGENT_KEY=again\n` }), /must hold AGENT_KEY once/);
		warned(agent({ 'agent/env/agent.env': AGENT_ENV.replace(/^AGENT_SERVER=.*\n/m, '') }), /AGENT_SERVER once/);
		warned({ ...agent({}), socket: false }, /Docker’s socket was not found/);
		const pull = warned({ ...agent({}), failOn: `pull --quiet ${AGENT_IMAGE}` }, /did not start: read its log/);
		assert.deepEqual(pull.agentCalls, []);
		warned({ ...agent({}), failOn: '--pull never' }, /did not start: read its log/);
		assert.match(pull.stdout, /Starting or updating the server agent/);
		assert.ok(not.test(receive(dir, START, agent({ 'agent/compose.env': null })).stderr));
	}));

test('Infisical not read this time (agent/keep alone) leaves the running agent as it is, with one warning (review R1 item 11)', () =>
	inFolder((dir) => {
		const agent = join(receive(dir, START, { files: AGENT }).root, 'agent');
		// Infisical could not be read this time (agent/keep alone): the running agent is left exactly as it is, with one
		// warning (review R1 item 11).
		const kept = receive(dir, START, { files: { 'agent/keep': '' } });
		assert.equal(kept.status, 0, kept.stderr);
		assert.deepEqual(kept.agentCalls, []);
		assert.ok(existsSync(join(agent, 'env/agent.env')));
		assert.deepEqual(
			kept.stderr.split('\n').filter((l) => l.startsWith('WARNING')),
			[
				'WARNING: The server agent was left as it is: Infisical could not be read for it this time. The console runs all the same.',
			],
		);
		// The marker beside other files is not the marker: those are checked as an agent's files.
		const mixed = receive(dir, START, { files: { ...AGENT, 'agent/keep': '' } });
		assert.match(mixed.stderr, /holds a file that is not the agent’s/);
	}));

test('the console’s own server gets what keeps its clock, and its agent reads the report from this server’s own folder', () =>
	inFolder((dir) => {
		const clock = installClock({ dir, chrony: 'missing', says: [UNSYNCED, tracking(20)] });
		const r = receive(dir, START, { files: AGENT, clock: clock.env });
		assert.equal(r.status, 0, r.stderr);
		assert.equal(r.stderr, '');
		// Once the console runs, and before the agent that sends the report.
		assert.match(
			r.stdout,
			/The console runs on its server;[^]*Checking this server's clock\nInstalling chrony[^]*The clock's report [^]*The clock is right\n[^]*Server agent started/,
		);
		// A console already runs here, so its clock is never set in one jump.
		assert.equal(clock.noStep(), 'DAEMON_OPTS="-F 1 -R"\n');
		assert.equal(clock.read('chrony/conf.d/saha-textile.conf'), 'makestep 1 3\n');
		assert.match(
			clock.read('units/saha-textile-clock-status.service'),
			new RegExp(`\\nEnvironment=SAHA_TEXTILE_ROOT=${r.root}\\nExecStart=`),
		);
		// This script's umask is 077: what systemd and chrony read is readable all the same.
		for (const [path, mode] of [
			['chrony/conf.d', 0o755],
			['chrony/conf.d/saha-textile.conf', 0o644],
			['sbin/clock-status', 0o755],
			['units/saha-textile-clock-status.timer', 0o644],
		])
			assert.equal(statSync(clock.path(path)).mode & 0o777, mode, path);
		assert.equal(readFileSync(join(dir, 'agent-status'), 'utf8'), `${join(r.root, 'status')}\n`);
		// The agent's Compose part mounts that folder, and a server of the shop its own.
		assert.match(
			readFileSync(join(ROOT, 'docker/release-console-agent/compose.yaml'), 'utf8'),
			/\n {6}- \$\{AGENT_STATUS_DIR:-\/opt\/saha-textile\/status\}:\/host\/status:ro\n/,
		);
	}));

test('a clock that is off or unknown is said, and the console and its agent run all the same', () =>
	inFolder((dir) => {
		const clock = installClock({ dir, says: [tracking(-90_000)] });
		const off = receive(dir, START, { files: AGENT, clock: clock.env });
		assert.equal(off.status, 0, off.stderr);
		assert.match(
			off.stderr,
			/^WARNING: The console runs, but this server's clock is 90000 ms fast; chrony corrects it/,
		);
		assert.match(off.stdout, /Server agent started or updated/);
		assert.equal(clock.noStep(), null, 'a chrony that runs is left alone');
		clock.says([UNSYNCED]);
		assert.match(
			receive(dir, START, { clock: clock.env }).stderr,
			/^WARNING: The console runs, but chrony has no answer from its time servers/,
		);
	}));
