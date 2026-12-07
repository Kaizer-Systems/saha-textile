import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

import {
	AGENT_IMAGE_FILE,
	AGENT_KEEP_FILE,
	TOOLS_ENVIRONMENT,
	TOOLS_SERVER,
	ToolsAgentError,
	keepAgent,
	main,
	parseArgs,
	toolsAgentFiles,
	writeToolsAgent,
} from './tools-agent.mjs';
import { SecretsError } from '../secrets/inventory.mjs';

// Every made-up value carries this marker, so a test can prove no value reaches a message.
const MARK = 'zzmadeup';
const KEY = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const IMAGE = `ghcr.io/x/saha-textile-release-console-agent@sha256:${'d'.repeat(64)}`;
const TOOLS = new Map([['CONSOLE_ORIGIN', `https://console.${MARK}.test`]]);
const KEYS = new Map([
	['AGENT_KEY', KEY],
	['AGENT_ACCESS_CLIENT_ID', `${MARK}id.access`],
	['AGENT_ACCESS_CLIENT_SECRET', `${MARK}secret`],
]);
const COMPOSE = 'name: saha-textile-release-console-agent\n';

const quiet = (said) => {
	for (const text of [said.line, said.warning ?? '']) assert.ok(!text.includes(MARK) && !text.includes(KEY));
	return said;
};

test('the tools server’s agent: its key, its token and the console’s address, as server saha-textile-tools', () => {
	const made = quiet(toolsAgentFiles({ keys: KEYS, tools: TOOLS, image: IMAGE, compose: () => COMPOSE }));
	assert.deepEqual([...made.files.keys()], ['agent/compose.yaml', 'agent/env/agent.env', AGENT_IMAGE_FILE]);
	assert.equal(made.files.get('agent/compose.yaml'), COMPOSE);
	assert.equal(made.files.get(AGENT_IMAGE_FILE), `AGENT_IMAGE=${IMAGE}\n`);
	const env = parseEnv(/** @type {string} */ (made.files.get('agent/env/agent.env')));
	assert.deepEqual(
		{ ...env },
		{
			CONSOLE_URL: `https://console.${MARK}.test`,
			AGENT_SERVER: TOOLS_SERVER,
			AGENT_ENVIRONMENT: TOOLS_ENVIRONMENT,
			AGENT_KEY: KEY,
			CF_ACCESS_CLIENT_ID: `${MARK}id.access`,
			CF_ACCESS_CLIENT_SECRET: `${MARK}secret`,
		},
	);
	assert.match(made.line, /in the tools folder for saha-textile-tools/);
	assert.equal(made.warning, null);
});

test('no key, no agent; a key with something wrong beside it leaves the agent out with a warning', () => {
	const none = quiet(toolsAgentFiles({ keys: new Map(), tools: TOOLS, image: IMAGE, compose: () => COMPOSE }));
	assert.equal(none.files.size, 0);
	assert.match(none.line, /no AGENT_KEY in \/servers\/saha-textile-tools/);
	assert.equal(none.warning, null);
	const unread = quiet(toolsAgentFiles({ keys: null, tools: TOOLS, image: IMAGE, compose: () => COMPOSE }));
	assert.match(unread.line, /could not be read/);
	const noImage = quiet(toolsAgentFiles({ keys: KEYS, tools: TOOLS, image: undefined, compose: () => COMPOSE }));
	assert.equal(noImage.files.size, 0);
	assert.match(/** @type {string} */ (noImage.warning), /AGENT_IMAGE/);
	const noOrigin = quiet(toolsAgentFiles({ keys: KEYS, tools: new Map(), image: IMAGE, compose: () => COMPOSE }));
	assert.match(/** @type {string} */ (noOrigin.warning), /AGENT_CONSOLE_URL is blank/);
});

test('writes the folder (the settings file 0600), and removes an agent left from before when there is none now', () => {
	const out = mkdtempSync(join(tmpdir(), 'tools-agent-'));
	const asked = [];
	const exportImpl = (where) => {
		asked.push(`${where.projectId} ${where.environment} ${where.folder}`);
		return where.folder === 'tools' ? TOOLS : KEYS;
	};
	quiet(writeToolsAgent({ image: IMAGE, out, exportImpl }));
	// Both folders from the console's own project, saha-textile-tools · prod.
	assert.deepEqual(asked, [
		'099fe041-075f-4ea3-9e93-7e994fc5e4b3 prod servers/saha-textile-tools',
		'099fe041-075f-4ea3-9e93-7e994fc5e4b3 prod tools',
	]);
	assert.match(readFileSync(join(out, 'agent/compose.yaml'), 'utf8'), /^name: saha-textile-release-console-agent$/m);
	assert.equal(statSync(join(out, 'agent/env/agent.env')).mode & 0o777, 0o600);
	assert.equal(statSync(join(out, AGENT_IMAGE_FILE)).mode & 0o777, 0o644);
	// The key truly absent (the folder read, no AGENT_KEY): no agent/ at all, so the tools server stops the one it runs.
	const absent = quiet(
		writeToolsAgent({ image: IMAGE, out, exportImpl: (where) => (where.folder === 'tools' ? TOOLS : new Map()) }),
	);
	assert.match(absent.line, /no AGENT_KEY in \/servers\/saha-textile-tools/);
	assert.equal(existsSync(join(out, 'agent')), false);
});

test('a flaky Infisical read never takes the agent down: the folder carries agent/keep alone (review R1 item 11)', () => {
	const out = mkdtempSync(join(tmpdir(), 'tools-agent-keep-'));
	// An agent written by an earlier run in the same folder is replaced by the marker.
	quiet(writeToolsAgent({ image: IMAGE, out, exportImpl: (where) => (where.folder === 'tools' ? TOOLS : KEYS) }));
	for (const unreadable of ['servers/saha-textile-tools', 'tools']) {
		const said = quiet(
			writeToolsAgent({
				image: IMAGE,
				out,
				exportImpl: (where) => {
					if (where.folder === unreadable) throw new SecretsError('Infisical could not read the folder.');
					return where.folder === 'tools' ? TOOLS : KEYS;
				},
			}),
		);
		assert.match(said.line, /could not be read .* keeps the agent it runs \(agent\/keep\)/);
		assert.equal(said.warning, null);
		assert.deepEqual(readdirSync(join(out, 'agent')), ['keep']);
		assert.equal(readFileSync(join(out, AGENT_KEEP_FILE), 'utf8'), '');
	}
	keepAgent(out);
	assert.deepEqual(readdirSync(join(out, 'agent')), ['keep']);
});

test('reads its arguments, and never fails the deploy: a problem is one warning', () => {
	assert.deepEqual(parseArgs(['--out', '/tmp/x', '--image', IMAGE]), { image: IMAGE, out: '/tmp/x' });
	assert.deepEqual(parseArgs(['--out', '/tmp/x', '--image', '']), { image: undefined, out: '/tmp/x' });
	assert.throws(() => parseArgs(['--image', IMAGE]), ToolsAgentError);
	const lines = [];
	const log = (line) => lines.push(line);
	main(['--out', '/tmp/x'], { write: () => ({ line: 'Server agent: in.', warning: null }), log });
	main(['--out', '/tmp/x'], { write: () => ({ line: 'Server agent: left out.', warning: 'the key is odd' }), log });
	// Before the folder is known nothing is written; after, an unexpected problem leaves agent/keep there.
	const kept = [];
	const keep = (out) => kept.push(out);
	main([], { log, keep });
	// By default the lines go to standard error, never standard output.
	const said = [];
	const error = console.error;
	console.error = (line) => said.push(line);
	try {
		main(['--out', '/tmp/x'], { write: () => ({ line: 'Server agent: in.', warning: null }) });
	} finally {
		console.error = error;
	}
	assert.deepEqual(said, ['Server agent: in.']);
	main(['--out', '/tmp/x'], {
		write: () => {
			throw new SecretsError('Infisical could not read /tools.');
		},
		keep,
		log,
	});
	main(['--out', '/tmp/x'], {
		write: () => {
			throw new Error('disk full');
		},
		keep,
		log,
	});
	assert.deepEqual(kept, ['/tmp/x', '/tmp/x']);
	assert.deepEqual(lines.slice(0, 3), ['Server agent: in.', 'Server agent: left out.', 'WARNING: the key is odd']);
	assert.match(
		/** @type {string} */ (lines[3]),
		/^WARNING: the tools server's agent was not updated: Use: tools-agent/,
	);
	assert.match(/** @type {string} */ (lines[4]), /Infisical could not read \/tools\./);
	assert.match(/** @type {string} */ (lines[5]), /^WARNING: the tools server's agent was not updated: /);
	assert.equal(lines.length, 6);
});

test('run as a program, it says what is wrong on standard error and still ends well', () => {
	const run = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'tools-agent.mjs')], {
		encoding: 'utf8',
	});
	assert.equal(run.status, 0);
	assert.equal(run.stdout, '');
	assert.match(run.stderr, /^WARNING: the tools server's agent was not updated: Use: tools-agent\.mjs --out/);
});
