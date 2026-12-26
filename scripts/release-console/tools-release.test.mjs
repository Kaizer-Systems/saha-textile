import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	NO_KEYS_WARNING,
	ToolsReleaseError,
	main,
	parseArgs,
	serverKeyFile,
	toolsFiles,
	writeToolsRelease,
} from './tools-release.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RECEIVE = join(ROOT, 'docker/release-console/bin/receive-console.sh');
const IMAGE = `ghcr.io/kaizer-systems/saha-textile-release-console@sha256:${'a'.repeat(64)}`;
const TOKEN = 'eyJh'.padEnd(80, 'Q');
const VALUES = new Map([
	['CONSOLE_ORIGIN', 'https://console.example.com'],
	['CONSOLE_INFISICAL_ENV', 'prod'],
	['CONSOLE_ACCESS_TEAM', 'example-team'],
	['CONSOLE_ACCESS_AUD', 'a'.repeat(32)],
	['CONSOLE_ACCESS_AGENT_AUD', ''],
	['CONSOLE_HEAP_MB', '768'],
	['CONSOLE_TUNNEL_TOKEN', TOKEN],
	['CONSOLE_PUSH_SUBJECT', 'mailto:owner@example.com'],
]);

/** The console's own keys, as /release-console holds them. */
const KEYS = new Map([
	['CONSOLE_GITHUB_TOKEN', 'ghp_test'],
	['GOOGLE_SEARCH_CONSOLE_KEY', '{"type":"service_account",\n"key":"x"}'],
	['CONSOLE_FLEET_URL', 'https://console.example.com'],
	['CONSOLE_FLEET_ACCESS_ID', 'id.access'],
	['CONSOLE_TUNNEL_TOKEN', TOKEN],
	['CONSOLE_DO_WRITE_TOKEN', ''],
]);

test('the console’s key file carries its own keys only: never the Mac’s Fleet reader, the tunnel token or a blank', () => {
	const file = serverKeyFile(KEYS);
	assert.deepEqual(file.names, ['CONSOLE_GITHUB_TOKEN', 'GOOGLE_SEARCH_CONSOLE_KEY']);
	assert.doesNotMatch(file.text, /FLEET|TUNNEL|DO_WRITE/);
	// A key on several lines is quoted, as the Mac's key file quotes it (node's parseEnv reads it back).
	assert.match(file.text, /^GOOGLE_SEARCH_CONSOLE_KEY='\{"type":"service_account",\n"key":"x"\}'$/m);
	assert.match(file.text, /From Infisical saha-textile-tools, folder \/release-console\./);
});

test('writes each value in its place: settings in server.env, the image and sizes in compose.env, the token alone', () => {
	const files = toolsFiles(VALUES, IMAGE);
	assert.match(files.serverEnv, /^CONSOLE_ACCESS_AUD=a{32}$/m);
	assert.doesNotMatch(files.serverEnv, /TUNNEL_TOKEN|AGENT_AUD|HEAP|PUSH_PRIVATE/);
	assert.match(files.serverEnv, /^CONSOLE_PUSH_SUBJECT=mailto:owner@example\.com$/m);
	assert.equal(files.composeEnv, `CONSOLE_IMAGE=${IMAGE}\nCONSOLE_HEAP_MB=768\n`);
	assert.equal(files.tunnelToken, `${TOKEN}\n`);
	assert.ok(!files.names.includes('CONSOLE_TUNNEL_TOKEN'));
	const without = (name, value) => new Map([...VALUES, [name, value]]);
	assert.throws(() => toolsFiles(VALUES, 'ghcr.io/x/saha-textile-release-console:latest'), /pinned by digest/);
	assert.throws(() => toolsFiles(without('CONSOLE_ACCESS_AUD', ''), IMAGE), /missing CONSOLE_ACCESS_AUD/);
	assert.throws(() => toolsFiles(without('CONSOLE_INFISICAL_ENV', 'dev\nX=1'), IMAGE), /line break/);
	// No machine identity of the console's own (Infisical Free allows none): its settings are optional now.
	assert.match(files.serverEnv, /^CONSOLE_INFISICAL_ENV=prod$/m);
	assert.doesNotMatch(files.serverEnv, /CONSOLE_INFISICAL_CLIENT/);
	// Without /release-console's keys the key file holds its header alone.
	assert.match(files.consoleEnv, /^# Release Console keys\. Written by Deploy tools \(tools-release\.mjs\);/);
	assert.deepEqual(files.keyNames, []);
	assert.throws(() => toolsFiles(without('CONSOLE_ORIGIN', 'http://x'), IMAGE), /https address/);
	assert.throws(() => toolsFiles(without('CONSOLE_TUNNEL_TOKEN', 'short'), IMAGE), ToolsReleaseError);
});

test('writes the folder the deploy ships, private files 0600', () => {
	const out = mkdtempSync(join(tmpdir(), 'tools-release-'));
	try {
		const folders = [];
		const names = writeToolsRelease({
			image: IMAGE,
			out,
			read: (folder) => {
				folders.push(folder);
				return folder === 'tools' ? VALUES : KEYS;
			},
		});
		assert.deepEqual(folders, ['tools', 'release-console']);
		assert.ok(names.includes('CONSOLE_ORIGIN') && names.includes('CONSOLE_GITHUB_TOKEN'));
		assert.match(readFileSync(join(out, 'env/console.env'), 'utf8'), /^CONSOLE_GITHUB_TOKEN=ghp_test$/m);
		assert.equal(
			readFileSync(join(out, 'server.compose.yaml'), 'utf8'),
			readFileSync(join(ROOT, 'docker/release-console/server.compose.yaml'), 'utf8'),
		);
		for (const file of ['compose.env', 'env/server.env', 'env/console.env', 'env/tunnel-token'])
			assert.equal(statSync(join(out, file)).mode & 0o777, 0o600, file);
		assert.deepEqual(parseArgs(['--image', IMAGE, '--out', out]), { image: IMAGE, out });
		// By default both folders come from the console's own project, saha-textile-tools · prod.
		const asked = [];
		const warned = [];
		writeToolsRelease({
			image: IMAGE,
			out,
			exportImpl: (where) => {
				asked.push(where);
				return where.folder === 'tools' ? VALUES : KEYS;
			},
			warn: (line) => warned.push(line),
		});
		assert.deepEqual(warned, [], 'a key file with keys needs no warning');
		// An empty /release-console still starts the console, with a warning in the run, never in silence.
		writeToolsRelease({
			image: IMAGE,
			out,
			read: (folder) => (folder === 'tools' ? VALUES : new Map()),
			warn: (line) => warned.push(line),
		});
		assert.deepEqual(warned, [NO_KEYS_WARNING]);
		assert.match(NO_KEYS_WARNING, /^::warning::Infisical saha-textile-tools \/release-console holds no keys/);
		const logged = [];
		const log = console.log;
		console.log = (line) => logged.push(line);
		try {
			writeToolsRelease({ image: IMAGE, out, read: (folder) => (folder === 'tools' ? VALUES : new Map()) });
		} finally {
			console.log = log;
		}
		assert.deepEqual(logged, [NO_KEYS_WARNING]);
		assert.deepEqual(
			asked.map((w) => `${w.projectId} ${w.environment} ${w.folder}`),
			[
				'099fe041-075f-4ea3-9e93-7e994fc5e4b3 prod tools',
				'099fe041-075f-4ea3-9e93-7e994fc5e4b3 prod release-console',
			],
		);
		assert.throws(() => parseArgs(['--image', IMAGE]), /Use: tools-release/);
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
});

/**
 * Runs receive-console.sh as root would, with stand-in docker, id, mountpoint and chown, on a folder of files, in `dir`
 * (kept for the caller to look at and remove).
 */
function receive(dir, header, { files = {}, mounted = true, dataFolder = true, failOn = '', bare = false } = {}) {
	const bin = join(dir, 'bin');
	const root = join(dir, 'opt');
	const data = join(dir, 'mnt');
	const sent = join(dir, 'sent');
	rmSync(sent, { recursive: true, force: true });
	mkdirSync(bin, { recursive: true });
	mkdirSync(sent);
	if (dataFolder) mkdirSync(join(data, 'console'), { recursive: true });
	const log = join(dir, 'docker.log');
	writeFileSync(log, '');
	const stub = (name, body) => {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	};
	stub('id', 'echo 0');
	stub('mountpoint', mounted ? 'exit 0' : 'exit 1');
	stub('chown', 'exit 0');
	stub(
		'docker',
		`echo "$@" >> '${log}'; case "$*" in *'${failOn || 'never-fails'}'*) exit 1 ;; esac; [ "$1" = login ] && cat >/dev/null; exit 0`,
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
	const tar = spawnSync('tar', ['-C', sent, '-czf', '-', '.']).stdout;
	const r = spawnSync('bash', [RECEIVE], {
		input: bare ? Buffer.from(header) : Buffer.concat([Buffer.from(header), tar]),
		encoding: 'utf8',
		env: {
			PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
			// Not a machine systemd runs, so the clock of the one these tests run on is never looked at.
			SYSTEMD_RUN: join(dir, 'no-systemd'),
			CONSOLE_SERVER_ROOT: root,
			CONSOLE_DATA_MOUNT: data,
			CONSOLE_TUNNEL_UID: String(process.getuid?.() ?? 0),
			CONSOLE_APP_UID: String(process.getuid?.() ?? 0),
		},
	});
	const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
	const mode = (name) => statSync(join(root, name)).mode & 0o777;
	return { ...r, calls, mode, root };
}

/** A folder for one run of receive(), removed afterwards. */
function inFolder(fn) {
	const dir = mkdtempSync(join(tmpdir(), 'receive-console-'));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test('the tools server receives the files, installs them root-only, pulls the pinned image, starts, and stops', () =>
	inFolder((dir) => {
		const r = receive(dir, 'start\nkaizer-bot\nghs_token\n');
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /The console runs on its server/);
		assert.equal(r.mode('env/server.env'), 0o600);
		assert.equal(r.mode('env/tunnel-token'), 0o400);
		// The console's key file: read only by the console's own user.
		assert.equal(r.mode('env/console.env'), 0o400);
		assert.equal(r.mode('compose.env'), 0o600);
		assert.ok(r.calls[0]?.startsWith('login ghcr.io --username kaizer-bot --password-stdin'));
		assert.ok(r.calls.some((c) => c.endsWith('pull --quiet')));
		assert.ok(r.calls.some((c) => c.endsWith('up --detach --wait --remove-orphans')));
		assert.ok(r.calls.at(-1)?.startsWith('logout ghcr.io'));
		// Nothing secret is printed.
		assert.doesNotMatch(r.stdout + r.stderr, /ghs_token|eyJh/);
		// The console moves to the Mac: both stop, the data stays.
		const stopped = receive(dir, 'stop\n');
		assert.equal(stopped.status, 0, stopped.stderr);
		assert.ok(stopped.calls[0]?.endsWith('down'));
		assert.match(stopped.stdout, /data stays on its volume/);
		const failing = receive(dir, 'stop\n', { failOn: 'down' });
		assert.match(failing.stderr, /could not stop them/);
	}));

test('the tools server refuses anything that is not the console’s files, and says what failed', () =>
	inFolder((dir) => {
		const refused = (header, options, words) => {
			const r = receive(dir, header, options);
			assert.notEqual(r.status, 0, header);
			assert.match(r.stderr, words);
		};
		refused('stop\n', {}, /never started here/);
		refused('', { bare: true }, /No header/);
		refused('deploy now\n', {}, /header is not valid/);
		refused('restart\n', {}, /header is not valid/);
		refused('start\nbad user!\nt\n', {}, /GHCR user is not valid/);
		refused('start\nuser\n\n', {}, /token is empty/);
		refused('start\nuser\nt\n', { mounted: false }, /volume is not mounted/);
		refused('start\nuser\nt\n', { files: { 'compose.env': null } }, /have no compose\.env/);
		refused('start\nuser\nt\n', { files: { 'extra.sh': 'rm -rf /' } }, /not the console’s/);
		refused('start\nuser\nt\n', { files: { 'env/server.env': 'PATH=/tmp\n' } }, /not a console setting/);
		refused(
			'start\nuser\nt\n',
			{ files: { 'env/server.env': `CONSOLE_TUNNEL_TOKEN=${TOKEN}\n` } },
			/must not be in/,
		);
		refused(
			'start\nuser\nt\n',
			{ files: { 'compose.env': `CONSOLE_IMAGE=${IMAGE}\nDOCKER_HOST=x\n` } },
			/not the console image/,
		);
		refused('start\nuser\nt\n', { files: { 'compose.env': 'CONSOLE_HEAP_MB=768\n' } }, /names no console image/);
		refused('start\nuser\nt\n', { files: { 'env/tunnel-token': 'a\nb\n' } }, /one line/);
		refused('start\nuser\nt\n', { files: { 'env/console.env': null } }, /have no env\/console\.env/);
		refused(
			'start\nuser\nt\n',
			{ files: { 'env/console.env': 'NODE_OPTIONS=--inspect\n' } },
			/not the console’s key file/,
		);
		refused(
			'start\nuser\nt\n',
			{ files: { 'env/console.env': `# Release Console keys.\nCONSOLE_TUNNEL_TOKEN=${TOKEN}\n` } },
			/must not be in env\/console\.env/,
		);
		refused('start\nuser\nt\n', { failOn: 'login' }, /GHCR refused/);
		refused('start\nuser\nt\n', { failOn: 'pull' }, /could not be pulled/);
		refused('start\nuser\nt\n', { failOn: 'up --detach' }, /did not start healthy/);
		rmSync(join(dir, 'mnt'), { recursive: true, force: true });
		refused('start\nuser\nt\n', { dataFolder: false }, /data folder is missing/);
		const notRoot = spawnSync('bash', [RECEIVE], {
			input: 'stop\n',
			encoding: 'utf8',
			env: { PATH: '/usr/bin:/bin' },
		});
		assert.equal(notRoot.status === 0, process.getuid?.() === 0);
	}));

test('Deploy tools’ program names what it wrote, or why it could not, and never a value', () => {
	const said = [];
	const error = (line) => said.push(line);
	assert.equal(main(['--image', IMAGE, '--out', '/tmp/x'], { write: () => ['CONSOLE_ORIGIN'], error }), 0);
	assert.equal(
		main(['--image', IMAGE, '--out', '/tmp/x'], {
			write: () => {
				throw new TypeError('raw words that might hold a value');
			},
			error,
		}),
		1,
	);
	assert.deepEqual(said, ['Tools release written: CONSOLE_ORIGIN.', 'Unexpected failure (TypeError).']);
	// Run as the workflow runs it: arguments missing, it says how to run it and ends 1, reading nothing.
	const run = spawnSync(process.execPath, [join(ROOT, 'scripts/release-console/tools-release.mjs')], {
		encoding: 'utf8',
	});
	assert.equal(run.status, 1);
	assert.match(run.stderr, /Use: tools-release\.mjs --image/);
});
