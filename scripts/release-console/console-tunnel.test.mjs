import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
	TUNNEL_ENV_FILE,
	TUNNEL_TOKEN_FILE,
	TunnelError,
	askConsole,
	main,
	mayStart,
	start,
	status,
	stop,
	tunnelEnvText,
} from './console-tunnel.mjs';

const ORIGIN = 'https://console.example.com';
const brief = (over = {}) => ({ consoleId: 'mac', state: 'active', since: null, readsFleetFromServer: false, ...over });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const VALUES = new Map([
	['CONSOLE_ORIGIN', ORIGIN],
	['CONSOLE_TUNNEL_TOKEN', 'eyJ'.padEnd(60, 'x')],
	['CONSOLE_ACCESS_TEAM', 'example-team'],
	['CONSOLE_ACCESS_AUD', 'a'.repeat(32)],
	['CONSOLE_ACCESS_AGENT_AUD', ''],
]);

/** A folder, a record of docker calls, and answers for the two consoles (this Mac's, then the public one), made anew each time. */
function stage({
	local = () => json(brief()),
	remote = () => new Response('', { status: 530 }),
	dockerStatus = 0,
} = {}) {
	const root = mkdtempSync(join(tmpdir(), 'console-tunnel-'));
	const calls = [];
	const asked = [];
	const lines = [];
	return {
		root,
		calls,
		asked,
		lines,
		deps: {
			root,
			read: () => VALUES,
			run: (cmd, args) => {
				calls.push([cmd, ...args].join(' '));
				return { status: dockerStatus, stdout: '' };
			},
			fetchImpl: async (url, init) => {
				asked.push({ url, headers: init.headers });
				return (url.startsWith('http://127.0.0.1') ? local : remote)();
			},
			env: {},
			say: (line) => lines.push(line),
		},
		clean: () => rmSync(root, { recursive: true, force: true }),
	};
}

test('asks a console which one it is, through Access when a token is given', async () => {
	const fetchImpl = async (url, init) => {
		assert.equal(url, `${ORIGIN}/api/console/move/state`);
		assert.equal(init.redirect, 'manual');
		return json(brief({ headers: init.headers }));
	};
	assert.deepEqual((await askConsole(`${ORIGIN}/`, { fetchImpl })).kind, 'brief');
	const answer = async (res) => askConsole(ORIGIN, { fetchImpl: async () => res });
	assert.deepEqual(await answer(new Response('', { status: 302 })), { kind: 'access' });
	assert.deepEqual(await answer(new Response('', { status: 401 })), { kind: 'access' });
	assert.deepEqual(await answer(new Response('', { status: 403 })), { kind: 'access' });
	assert.deepEqual(await answer(new Response('', { status: 530 })), { kind: 'none' });
	assert.deepEqual(await answer(new Response('not json', { status: 200 })), { kind: 'none' });
	assert.deepEqual(await answer(json(null)), { kind: 'none' });
	assert.deepEqual(await answer(json({ consoleId: 'x', state: 'asleep' })), { kind: 'none' });
	assert.deepEqual(await answer(json({ consoleId: 1, state: 'active' })), { kind: 'none' });
	assert.deepEqual((await answer(json(brief({ state: 'moved-out' })))).kind, 'brief');
	assert.deepEqual(
		await askConsole(ORIGIN, {
			fetchImpl: async () => {
				throw new Error('offline');
			},
		}),
		{ kind: 'none' },
	);
});

test('lets this Mac take the address only when it holds the data and the server console does not', () => {
	const mine = { kind: 'brief', brief: brief() };
	const go = (local, remote, skipServerCheck) => mayStart({ local, remote, origin: ORIGIN, skipServerCheck });
	assert.throws(() => go({ kind: 'none' }, { kind: 'none' }), /not answering: start it first/);
	assert.throws(
		() => go({ kind: 'brief', brief: brief({ state: 'moved-out' }) }, { kind: 'none' }),
		/handed its data over/,
	);
	assert.throws(
		() => go({ kind: 'brief', brief: brief({ readsFleetFromServer: true }) }, { kind: 'none' }),
		/CONSOLE_FLEET_URL/,
	);
	assert.match(go(mine, { kind: 'none' })[0], /Nothing answers/);
	assert.throws(() => go(mine, { kind: 'access' }), /--server-moved-out/);
	assert.match(go(mine, { kind: 'access' }, true)[0], /you said it moved out/);
	assert.match(go(mine, { kind: 'brief', brief: brief() })[0], /already reaches this Mac/);
	assert.throws(() => go(mine, { kind: 'brief', brief: brief({ consoleId: 'server' }) }), /still takes the agents/);
	assert.match(
		go(mine, { kind: 'brief', brief: brief({ consoleId: 'server', state: 'moved-out', since: '2026-12-06' }) })[0],
		/handed its data over \(2026-12-06\)/,
	);
	assert.match(
		go(mine, { kind: 'brief', brief: brief({ consoleId: 'server', state: 'moved-out' }) })[0],
		/\(earlier\)/,
	);
});

test('writes only the Access settings that have a value, and refuses a line break', () => {
	const text = tunnelEnvText(VALUES);
	assert.match(text, /^CONSOLE_ACCESS_TEAM=example-team$/m);
	assert.doesNotMatch(text, /AGENT_AUD|TUNNEL_TOKEN|CONSOLE_ORIGIN/);
	// The public address the tunnel carries goes with them (not a secret): the console then knows it.
	assert.match(text, new RegExp(`^CONSOLE_PUBLIC_URL=${ORIGIN}$`, 'm'));
	assert.doesNotMatch(tunnelEnvText(new Map([['CONSOLE_ORIGIN', 'http://localhost:4400']])), /PUBLIC_URL/);
	assert.throws(() => tunnelEnvText(new Map([['CONSOLE_ACCESS_AUD', 'a\nb']])), TunnelError);
	assert.equal(tunnelEnvText(new Map()).split('\n').length, 2);
});

test('start: writes the two files (0600), brings the console up with them, then the connector', async () => {
	const s = stage();
	try {
		await start({
			...s.deps,
			env: { CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: 'secret', CONSOLE_PORT: '4407' },
		});
		assert.equal(s.asked[0].url, 'http://127.0.0.1:4407/api/console/move/state');
		assert.equal(s.asked[1].headers['CF-Access-Client-Id'], 'id');
		assert.equal(s.asked[0].headers['CF-Access-Client-Id'], undefined);
		assert.match(readFileSync(join(s.root, TUNNEL_ENV_FILE), 'utf8'), /CONSOLE_ACCESS_AUD=a{32}/);
		assert.equal(readFileSync(join(s.root, TUNNEL_TOKEN_FILE), 'utf8').trim(), VALUES.get('CONSOLE_TUNNEL_TOKEN'));
		assert.equal(statSync(join(s.root, TUNNEL_TOKEN_FILE)).mode & 0o777, 0o600);
		assert.deepEqual(s.calls, [
			'docker compose -f docker/release-console/compose.yaml up --detach --wait console',
			'docker compose -f docker/release-console/compose.yaml --profile tunnel up --detach tunnel',
		]);
		assert.ok(s.lines.every((l) => !l.includes(VALUES.get('CONSOLE_TUNNEL_TOKEN'))));
		assert.match(s.lines.at(-1), /now reaches this Mac/);
	} finally {
		s.clean();
	}
});

test('start: refuses missing names, a wrong address, a server console still active, and a failed compose', async () => {
	const s = stage({ remote: () => json(brief({ consoleId: 'server' })) });
	try {
		await assert.rejects(
			start({ ...s.deps, read: () => new Map() }),
			/missing CONSOLE_ORIGIN, CONSOLE_TUNNEL_TOKEN/,
		);
		await assert.rejects(
			start({ ...s.deps, read: () => new Map([...VALUES, ['CONSOLE_ORIGIN', 'http://console.example.com']]) }),
			/https address/,
		);
		await assert.rejects(start(s.deps), /still takes the agents/);
		// By default /tools is read from the console's own project, saha-textile-tools · prod.
		const asked = [];
		const { read: _read, ...deps } = s.deps;
		await assert.rejects(
			start({
				...deps,
				exportImpl: (where) => {
					asked.push(where);
					return new Map();
				},
			}),
			/missing CONSOLE_ORIGIN/,
		);
		assert.deepEqual(asked, [
			{ projectId: '099fe041-075f-4ea3-9e93-7e994fc5e4b3', environment: 'prod', folder: 'tools' },
		]);
		assert.deepEqual(s.calls, []);
		const failing = stage({ dockerStatus: 1 });
		try {
			await assert.rejects(start(failing.deps), /docker compose failed for the console/);
		} finally {
			failing.clean();
		}
	} finally {
		s.clean();
	}
});

test('stop and status', async () => {
	const s = stage();
	try {
		stop(s.deps);
		assert.deepEqual(s.calls, [
			'docker compose -f docker/release-console/compose.yaml --profile tunnel rm --stop --force tunnel',
		]);
		assert.match(s.lines[0], /keep their frames \(7 days\)/);
		assert.throws(() => stop({ ...s.deps, run: () => ({ status: 1 }) }), /stopping the tunnel/);
		s.lines.length = 0;
		await status(s.deps);
		assert.deepEqual(s.lines, [
			'Tunnel connector on this Mac: not running.',
			'Access settings file: none (no Access check here).',
			'This Mac’s console: holds the data.',
		]);
		await start(s.deps);
		s.lines.length = 0;
		await status({
			...s.deps,
			run: () => ({ status: 0, stdout: 'Up 2 minutes\n' }),
			fetchImpl: async () => json(brief({ state: 'moved-out', since: '2026-12-06T09:30:00.000Z' })),
		});
		assert.deepEqual(s.lines, [
			'Tunnel connector on this Mac: Up 2 minutes.',
			'Access settings file: written.',
			'This Mac’s console: handed its data over (2026-12-06T09:30:00.000Z).',
		]);
		s.lines.length = 0;
		await status({
			...s.deps,
			run: () => ({ status: 1 }),
			fetchImpl: async () => new Response('', { status: 502 }),
		});
		assert.equal(s.lines.at(-1), 'This Mac’s console: not answering.');
	} finally {
		s.clean();
	}
});

test('the command line', async () => {
	const s = stage({ remote: () => new Response('', { status: 302 }) });
	try {
		await assert.rejects(main(['start'], s.deps), /--server-moved-out/);
		await main(['start', '--server-moved-out'], s.deps);
		await main(['stop'], s.deps);
		await main([], s.deps);
		await assert.rejects(main(['open'], s.deps), /Use: pnpm console:tunnel/);
	} finally {
		s.clean();
	}
});
