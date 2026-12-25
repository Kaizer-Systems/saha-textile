import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	ANSWERS_NAMES,
	GATE_NAMES,
	PortalReleaseError,
	answersSettings,
	cli,
	parseArgs,
	portalFiles,
	releaseCheck,
	waitForTunnel,
	writePortalRelease,
} from './portal-release.mjs';
import { SecretsError } from '../secrets/inventory.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RECEIVE = join(ROOT, 'docker/release-console/bin/receive-console.sh');
const IMAGE = `ghcr.io/kaizer-systems/saha-textile-developer-portal@sha256:${'b'.repeat(64)}`;
const TOKEN = 'eyJh'.padEnd(80, 'P');
const WHERE = { folder: '/tools', name: 'PORTAL_TUNNEL_TOKEN' };
const ANSWERS = `ghcr.io/kaizer-systems/saha-textile-portal-answers@sha256:${'d'.repeat(64)}`;
const AUD = 'a1'.repeat(32);
const packed = (...roles) =>
	Buffer.from(JSON.stringify(roles.map((role) => ({ id: role, role })))).toString('base64url');
const LOGINS = packed('developer', 'owner', 'ca');
const ANSWERS_ENV = `PORTAL_ACCESS_TEAM=saha-textile\nPORTAL_ACCESS_AUD=${AUD}\nPORTAL_LOGINS=${LOGINS}\nPORTAL_LINK_CHECK_CLIENT_ID=0a1b.access\n`;
const TOOLS = [
	['PORTAL_TUNNEL_TOKEN', TOKEN],
	['PORTAL_ACCESS_TEAM', 'saha-textile'],
	['PORTAL_ACCESS_AUD', AUD],
	['PORTAL_LOGINS', LOGINS],
	['PORTAL_LINK_CHECK_CLIENT_ID', '0a1b.access'],
];

test('the portal folder: both images pinned by digest, the tunnel token and the answers settings, each checked', () => {
	const values = new Map(TOOLS);
	values.set('PORTAL_TUNNEL_TOKEN', ` ${TOKEN}\n`);
	const files = portalFiles(values, IMAGE, WHERE, ANSWERS);
	assert.deepEqual(files, {
		composeEnv: `PORTAL_IMAGE=${IMAGE}\nPORTAL_ANSWERS_IMAGE=${ANSWERS}\n`,
		tunnelToken: `${TOKEN}\n`,
		answersEnv: ANSWERS_ENV,
	});
	assert.throws(
		() => portalFiles(new Map(), 'ghcr.io/x/saha-textile-developer-portal:latest', WHERE, ANSWERS),
		/portal image pinned by digest/,
	);
	assert.throws(
		() => portalFiles(new Map(), IMAGE, WHERE, `${ANSWERS.split('@')[0]}:latest`),
		/answers program image/,
	);
	assert.throws(() => portalFiles(new Map(), IMAGE, WHERE, IMAGE), /answers program image/);
	assert.throws(
		() => portalFiles(new Map(), IMAGE, WHERE, ANSWERS),
		/Infisical \/tools is missing PORTAL_TUNNEL_TOKEN/,
	);
	assert.throws(
		() => portalFiles(new Map([['PORTAL_TUNNEL_TOKEN', 'short']]), IMAGE, WHERE, ANSWERS),
		/PORTAL_TUNNEL_TOKEN is not a tunnel token/,
	);
});

test('the program’s settings: its four names only, checked, never quoted back', () => {
	assert.deepEqual(ANSWERS_NAMES, [
		'PORTAL_ACCESS_TEAM',
		'PORTAL_ACCESS_AUD',
		'PORTAL_LOGINS',
		'PORTAL_LINK_CHECK_CLIENT_ID',
	]);
	assert.equal(answersSettings(new Map(TOOLS), '/tools'), ANSWERS_ENV);
	const without = (name, value) => {
		const values = new Map(TOOLS);
		if (value === undefined) values.delete(name);
		else values.set(name, value);
		return () => answersSettings(values, '/tools');
	};
	assert.throws(without('PORTAL_ACCESS_AUD'), /Infisical \/tools is missing PORTAL_ACCESS_AUD\./);
	assert.throws(without('PORTAL_LOGINS', '  '), /missing PORTAL_LOGINS/);
	assert.throws(without('PORTAL_LINK_CHECK_CLIENT_ID', 'a secret'), /CLIENT_ID is not an Access client ID/);
	assert.throws(without('PORTAL_ACCESS_TEAM', 'Saha Textile'), /not an Access team name/);
	assert.throws(without('PORTAL_ACCESS_AUD', 'short'), /not an Access application tag/);
	const notLists = ['dev@example.test=developer', packed(), packed('owner', 'ca'), 'bm90LWpzb24tYXQtYWxs', '"e30"'];
	for (const list of [...notLists, Buffer.from('{"role":"developer"}').toString('base64url'), `${LOGINS} x`])
		assert.throws(without('PORTAL_LOGINS', list), (error) => {
			assert.equal(error.message, 'PORTAL_LOGINS is not the list pnpm portal:logins saves.');
			return true;
		});
});

test('writes the folder the deploy ships, private files 0600, from the folder access.json names', () => {
	const out = mkdtempSync(join(tmpdir(), 'portal-release-'));
	try {
		const asked = [];
		const names = writePortalRelease({
			image: IMAGE,
			answersImage: ANSWERS,
			out,
			read: (folder) => {
				asked.push(folder);
				return new Map(TOOLS);
			},
		});
		assert.deepEqual(names, ['compose.yaml', 'compose.env', 'env/tunnel-token', 'env/answers.env']);
		assert.deepEqual(asked, ['tools']);
		assert.equal(
			readFileSync(join(out, 'compose.yaml'), 'utf8'),
			readFileSync(join(ROOT, 'docker/developer-portal/compose.yaml'), 'utf8'),
		);
		assert.equal(
			readFileSync(join(out, 'compose.env'), 'utf8'),
			`PORTAL_IMAGE=${IMAGE}\nPORTAL_ANSWERS_IMAGE=${ANSWERS}\n`,
		);
		assert.equal(readFileSync(join(out, 'env/answers.env'), 'utf8'), ANSWERS_ENV);
		for (const file of ['compose.env', 'env/tunnel-token', 'env/answers.env'])
			assert.equal(statSync(join(out, file)).mode & 0o777, 0o600, file);
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
});

test('the release check runs pnpm portal:gate with only its four names from /tools', async () => {
	const values = new Map([
		['PORTAL_LINK_CHECK_CLIENT_ID', 'id.access'],
		['PORTAL_LINK_CHECK_CLIENT_SECRET', ' zz-secret '],
		['PORTAL_ORIGIN_ADDRESS', '203.0.113.9'],
		['PORTAL_ACCESS_TEAM', 'saha-textile'],
		['PORTAL_TUNNEL_TOKEN', TOKEN],
	]);
	const runs = [];
	const waited = [];
	const passed = await releaseCheck({
		read: (folder) => {
			assert.equal(folder, 'tools');
			return values;
		},
		gate: async (argv, options) => {
			runs.push({ argv, env: options.env });
			return true;
		},
		print: () => {},
		wait: async (host, headers) => {
			waited.push({ host, headers });
			return true;
		},
	});
	assert.equal(passed, true);
	assert.deepEqual(runs[0]?.argv, []);
	assert.deepEqual(Object.keys(runs[0]?.env ?? {}), GATE_NAMES);
	assert.equal(runs[0]?.env.PORTAL_LINK_CHECK_CLIENT_SECRET, 'zz-secret');
	// It waits for the tunnel first, with the link checker's token, on the host access.json names.
	assert.deepEqual(waited, [
		{
			host: 'docs.sahatextile.com',
			headers: { 'CF-Access-Client-Id': 'id.access', 'CF-Access-Client-Secret': 'zz-secret' },
		},
	]);
	// A tunnel that never registers fails the release check, and the gate never runs.
	const said = [];
	const never = await releaseCheck({
		read: () => values,
		gate: async () => assert.fail('no gate without the tunnel'),
		print: (line) => said.push(line),
		wait: async () => false,
	});
	assert.equal(never, false);
	assert.equal(
		said.at(-1),
		'FAIL  tunnel · docs.sahatextile.com: the portal did not answer through its tunnel within 90 s',
	);
	await assert.rejects(
		releaseCheck({ read: () => new Map([['PORTAL_ACCESS_TEAM', 'x']]) }),
		/missing PORTAL_LINK_CHECK_CLIENT_ID, PORTAL_LINK_CHECK_CLIENT_SECRET, PORTAL_ORIGIN_ADDRESS/,
	);
});

test('waits, bounded, for the portal’s tunnel connector before the release check', async () => {
	const answers = [
		{ error: 'TypeError' },
		{ status: 530, headers: new Headers() },
		{ status: 200, headers: new Headers({ 'x-saha-textile-portal': 'origin' }) },
	];
	const asked = [];
	const slept = [];
	const io = (list) => ({
		tries: 4,
		delayMs: 7,
		get: async (url, headers) => {
			asked.push([url, headers]);
			return list.shift() ?? { status: 530, headers: new Headers() };
		},
		sleep: async (ms) => {
			slept.push(ms);
		},
	});
	assert.equal(await waitForTunnel('docs.sahatextile.com', { a: 'b' }, io([...answers])), true);
	assert.deepEqual(
		asked.map(([url]) => url),
		Array(3).fill('https://docs.sahatextile.com/'),
	);
	assert.deepEqual(asked[0]?.[1], { a: 'b' });
	assert.deepEqual(slept, [7, 7]);
	// Never registered: false after the last try, with no wait after it.
	slept.length = 0;
	assert.equal(await waitForTunnel('docs.sahatextile.com', {}, io([])), false);
	assert.deepEqual(slept, [7, 7, 7]);
	// The real defaults: one try of a portal that answers, through access-gate's read.
	const fetchImpl = async () => new Response('ok', { headers: { 'x-saha-textile-portal': 'origin' } });
	const original = globalThis.fetch;
	globalThis.fetch = fetchImpl;
	try {
		assert.equal(await waitForTunnel('docs.sahatextile.com', {}, { tries: 1 }), true);
	} finally {
		globalThis.fetch = original;
	}
	// The default pause really waits (one short try).
	assert.equal(
		await waitForTunnel('docs.sahatextile.com', {}, { tries: 2, delayMs: 1, get: async () => ({ error: 'x' }) }),
		false,
	);
});

test('reads its two commands and says how to use it otherwise', async () => {
	assert.deepEqual(parseArgs(['--', 'gate']), { command: 'gate' });
	assert.deepEqual(parseArgs(['files', '--image', IMAGE, '--answers-image', ANSWERS, '--out', 'x']), {
		command: 'files',
		image: IMAGE,
		answersImage: ANSWERS,
		out: join(process.cwd(), 'x'),
	});
	for (const argv of [
		[],
		['gate', 'now'],
		['files', '--image', IMAGE],
		['files', '--out', 'x'],
		['files', '--image', IMAGE, '--out', 'x'],
		['start'],
	])
		assert.throws(() => parseArgs(argv), /Use: portal-release\.mjs files/);
	const said = [];
	const print = (line) => said.push(line);
	assert.equal(await cli(['gate'], { check: async () => true, print }), 0);
	assert.equal(await cli(['gate'], { check: async () => false, print }), 1);
	assert.equal(
		await cli(['files', '--image', IMAGE, '--answers-image', ANSWERS, '--out', 'x'], {
			write: () => ['compose.yaml'],
			print,
		}),
		0,
	);
	assert.equal(said.pop(), 'Portal release written: compose.yaml.');
	assert.equal(await cli(['nothing'], { print }), 1);
	assert.match(String(said.pop()), /^Use: /);
	const fails = async (error) =>
		cli(['gate'], {
			check: async () => {
				throw error;
			},
			print,
		});
	assert.equal(await fails(new PortalReleaseError('missing')), 1);
	assert.equal(said.pop(), 'missing');
	assert.equal(await fails(new SecretsError('no login')), 1);
	assert.equal(said.pop(), 'no login');
	assert.equal(await fails(new Error('boom')), 1);
	assert.ok(said.pop());
});

/**
 * Runs receive-console.sh as root would, with stand-in docker, id and chown, on the portal's files, in `dir`.
 */
function receive(dir, header, { files = {}, failOn = '', mounted = true } = {}) {
	const bin = join(dir, 'bin');
	const root = join(dir, 'portal');
	const sent = join(dir, 'sent');
	rmSync(sent, { recursive: true, force: true });
	mkdirSync(bin, { recursive: true });
	mkdirSync(sent);
	const log = join(dir, 'docker.log');
	writeFileSync(log, '');
	const stub = (name, body) => {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	};
	stub('id', 'echo 0');
	stub('chown', 'exit 0');
	stub('mountpoint', mounted ? 'exit 0' : 'exit 1');
	const data = join(dir, 'data');
	mkdirSync(data, { recursive: true });
	stub(
		'docker',
		`echo "$@" >> '${log}'; case "$*" in *'${failOn || 'never-fails'}'*) exit 1 ;; esac; [ "$1" = login ] && cat >/dev/null; exit 0`,
	);
	const wanted = {
		'compose.yaml': 'services: {}\n',
		'compose.env': `PORTAL_IMAGE=${IMAGE}\nPORTAL_ANSWERS_IMAGE=${ANSWERS}\n`,
		'env/tunnel-token': `${TOKEN}\n`,
		'env/answers.env': ANSWERS_ENV,
		...files,
	};
	for (const [name, text] of Object.entries(wanted)) {
		if (text === null) continue;
		mkdirSync(dirname(join(sent, name)), { recursive: true });
		writeFileSync(join(sent, name), text);
	}
	const tar = spawnSync('tar', ['-C', sent, '-czf', '-', '.']).stdout;
	const r = spawnSync('bash', [RECEIVE], {
		input: Buffer.concat([Buffer.from(header), tar]),
		encoding: 'utf8',
		env: {
			PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
			CONSOLE_SERVER_ROOT: join(dir, 'console'),
			PORTAL_SERVER_ROOT: root,
			CONSOLE_DATA_MOUNT: data,
			CONSOLE_TUNNEL_UID: String(process.getuid?.() ?? 0),
		},
	});
	const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
	const mode = (name) => statSync(join(root, name)).mode & 0o777;
	return { ...r, calls, mode };
}

function inFolder(fn) {
	const dir = mkdtempSync(join(tmpdir(), 'receive-portal-'));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test('the tools server starts and stops the portal from its own folder, root-only, with the pinned image', () =>
	inFolder((dir) => {
		const r = receive(dir, 'portal start\nkaizer-bot\nghs_token\n');
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /The portal runs on its server/);
		assert.equal(r.mode('compose.env'), 0o600);
		assert.equal(r.mode('env/tunnel-token'), 0o400);
		assert.equal(r.mode('env/answers.env'), 0o400);
		assert.equal(statSync(join(dir, 'data', 'portal-answers')).mode & 0o777, 0o700, 'the answers folder, private');
		assert.match(r.stdout, /with its answers program/);
		assert.equal(r.mode('compose.yaml'), 0o644);
		assert.ok(statSync(join(dir, 'portal', 'tls')).isDirectory(), 'tls/ is there for the sandbox certificate');
		assert.ok(r.calls[0]?.startsWith('login ghcr.io --username kaizer-bot --password-stdin'));
		assert.ok(r.calls.some((c) => c.includes(`-f ${join(dir, 'portal')}/compose.yaml pull --quiet`)));
		assert.ok(r.calls.some((c) => c.endsWith('up --detach --wait --remove-orphans')));
		assert.ok(r.calls.at(-1)?.startsWith('logout ghcr.io'));
		assert.doesNotMatch(r.stdout + r.stderr, /ghs_token|eyJh|example\.test/);
		const stopped = receive(dir, 'portal stop\n');
		assert.equal(stopped.status, 0, stopped.stderr);
		assert.ok(stopped.calls[0]?.endsWith('down'));
		assert.match(stopped.stdout, /guides stay on their volume/);
		assert.match(receive(dir, 'portal stop\n', { failOn: 'down' }).stderr, /could not stop them/);
	}));

test('the tools server refuses anything that is not the portal’s files, and says what failed', () =>
	inFolder((dir) => {
		const refused = (header, options, words) => {
			const r = receive(dir, header, options);
			assert.notEqual(r.status, 0, header);
			assert.match(r.stderr, words);
		};
		const start = 'portal start\nuser\nt\n';
		refused('portal stop\n', {}, /portal was never started here/);
		refused('portal restart\n', {}, /header is not valid/);
		refused('portal start now\nuser\nt\n', {}, /header is not valid/);
		refused('portal start\nbad user!\nt\n', {}, /GHCR user is not valid/);
		refused('portal start\nuser\n\n', {}, /token is empty/);
		refused(start, { files: { 'compose.env': null } }, /have no compose\.env/);
		refused(start, { files: { 'server.compose.yaml': 'services: {}\n' } }, /not the portal’s/);
		refused(start, { files: { 'compose.env': `PORTAL_IMAGE=${IMAGE}\nDOCKER_HOST=x\n` } }, /not the portal image/);
		refused(
			start,
			{
				files: {
					'compose.env': `PORTAL_IMAGE=ghcr.io/x/saha-textile-release-console@sha256:${'c'.repeat(64)}\n`,
				},
			},
			/not the portal image/,
		);
		refused(start, { files: { 'compose.env': '\n' } }, /names no portal image/);
		refused(start, { files: { 'compose.env': `PORTAL_IMAGE=${IMAGE}\n` } }, /names no answers program image/);
		refused(start, { files: { 'env/answers.env': null } }, /have no env\/answers\.env/);
		refused(start, { files: { 'env/answers.env': `${ANSWERS_ENV}DOCKER_HOST=x\n` } }, /not the answers program’s/);
		refused(start, { files: { 'env/answers.env': 'PORTAL_LOGINS=abc$(id)\n' } }, /not the answers program’s/);
		refused(
			start,
			{ files: { 'env/answers.env': `PORTAL_ACCESS_TEAM=saha-textile\nPORTAL_ACCESS_AUD=${AUD}\n` } },
			/names no PORTAL_LOGINS/,
		);
		refused(start, { mounted: false }, /data volume is not mounted/);
		refused(start, { files: { 'env/tunnel-token': 'a\nb\n' } }, /one line/);
		refused(start, { failOn: 'login' }, /GHCR refused/);
		refused(start, { failOn: 'pull' }, /could not be pulled/);
		refused(start, { failOn: 'up --detach' }, /did not start healthy/);
	}));
