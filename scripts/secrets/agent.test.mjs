import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { parseEnv } from 'node:util';

import {
	AGENT_COMPOSE_FILE,
	AGENT_ENV_FILE,
	AGENT_SERVER_NAMES,
	AGENT_SETTINGS,
	AGENT_SETTINGS_FOLDER,
	agentKeyFolder,
	agentServerName,
	buildAgentPart,
} from './agent.mjs';
import { loadInventory } from './inventory.mjs';
import { serverOf } from '../server/servers.mjs';

// Every made-up value carries this marker, so a test can prove no value reaches a message.
const MARK = 'zzmadeup';
const KEY = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const RSA = generateKeyPairSync('rsa', { modulusLength: 1024 })
	.privateKey.export({ format: 'der', type: 'pkcs8' })
	.toString('base64');
const IMAGE = `ghcr.io/x/saha-textile-release-console-agent@sha256:${'d'.repeat(64)}`;
const COMPOSE = 'name: saha-textile-release-console-agent\n';

/** /servers/saha-textile-staging: the key and that server's own Access token. */
const keys = (extra = {}) =>
	new Map(
		Object.entries({
			AGENT_KEY: KEY,
			AGENT_ACCESS_CLIENT_ID: `${MARK}id.access`,
			AGENT_ACCESS_CLIENT_SECRET: `${MARK}secret`,
			...extra,
		}).filter(([, value]) => value !== undefined),
	);
/** /release-console-agent: the console's address, shared by the project's servers. */
const settings = (url = `https://console.${MARK}.test`) => new Map([['AGENT_CONSOLE_URL', url]]);

/** The agent part of a staging release, with whatever the test changes. */
function part(change = {}) {
	let read = 0;
	const result = buildAgentPart({
		tier: 'staging',
		server: 'saha-textile-staging',
		keys: keys(),
		settings: settings(),
		image: IMAGE,
		compose: () => {
			read += 1;
			return COMPOSE;
		},
		source: 'saha-textile-staging (staging)',
		...change,
	});
	for (const text of [result.line, result.warning ?? '']) {
		assert.ok(!text.includes(MARK), 'a value reached a message');
		assert.ok(!text.includes(KEY), 'the key reached a message');
	}
	return { ...result, read };
}

test("the server is named by server:create's own rule, as the console names it: saha-textile-<environment>", () => {
	for (const tier of ['development', 'staging', 'production']) {
		assert.equal(agentServerName(tier), serverOf(tier).name);
		assert.equal(agentServerName(tier), `saha-textile-${tier}`);
	}
	assert.equal(agentKeyFolder('saha-textile-staging'), 'servers/saha-textile-staging');
	assert.deepEqual(AGENT_SERVER_NAMES, ['AGENT_KEY', 'AGENT_ACCESS_CLIENT_ID', 'AGENT_ACCESS_CLIENT_SECRET']);
});

test('the shared folder is in the inventory for the three server projects: the console address, optional', () => {
	const group = loadInventory().otherFolders.find((candidate) => candidate.folder === AGENT_SETTINGS_FOLDER);
	assert.ok(group);
	assert.deepEqual([...group.tiers], ['development', 'staging', 'production']);
	assert.equal(group.readBy, 'scripts/secrets');
	assert.deepEqual(group.names, AGENT_SETTINGS);
	assert.deepEqual(AGENT_SETTINGS, ['AGENT_CONSOLE_URL']);
	assert.deepEqual([...group.optional], AGENT_SETTINGS);
});

test('a filled AGENT_KEY brings the agent: its Compose part, its six settings beside it and its image', () => {
	const { files, image, line, warning, read } = part();
	assert.equal(warning, null);
	assert.equal(image, IMAGE);
	assert.equal(read, 1);
	assert.deepEqual([...files.keys()], [AGENT_COMPOSE_FILE, AGENT_ENV_FILE]);
	assert.equal(AGENT_ENV_FILE, 'agent/env/agent.env', 'where the Compose part mounts it from');
	assert.equal(files.get(AGENT_COMPOSE_FILE), COMPOSE);
	const env = parseEnv(/** @type {string} */ (files.get(AGENT_ENV_FILE)));
	assert.deepEqual(env, {
		CONSOLE_URL: `https://console.${MARK}.test`,
		AGENT_SERVER: 'saha-textile-staging',
		AGENT_ENVIRONMENT: 'staging',
		AGENT_KEY: KEY,
		CF_ACCESS_CLIENT_ID: `${MARK}id.access`,
		CF_ACCESS_CLIENT_SECRET: `${MARK}secret`,
	});
	assert.match(line, /^Server agent: in this release for saha-textile-staging/);
});

test('the key is read without its line breaks, and a server with no Access token of its own gets an empty one', () => {
	const wrapped = KEY.replace(/(.{20})/g, '$1\n');
	for (const access of [
		{ AGENT_ACCESS_CLIENT_ID: undefined, AGENT_ACCESS_CLIENT_SECRET: undefined },
		{ AGENT_ACCESS_CLIENT_ID: '', AGENT_ACCESS_CLIENT_SECRET: ' ' },
	]) {
		const { files, warning } = part({ keys: keys({ AGENT_KEY: `${wrapped}\n`, ...access }) });
		assert.equal(warning, null);
		const env = parseEnv(/** @type {string} */ (files.get(AGENT_ENV_FILE)));
		assert.equal(env.AGENT_KEY, KEY);
		assert.equal(env.CF_ACCESS_CLIENT_ID, '');
		assert.equal(env.CF_ACCESS_CLIENT_SECRET, '');
	}
});

test('no key folder or no AGENT_KEY: no agent, no warning, and the Compose part is not even read', () => {
	for (const [change, message] of [
		[{ keys: null }, /\/servers\/saha-textile-staging could not be read/],
		[{ keys: new Map() }, /no AGENT_KEY in \/servers\/saha-textile-staging/],
		[{ keys: keys({ AGENT_KEY: ' \n' }) }, /no AGENT_KEY/],
	]) {
		const result = part(change);
		assert.equal(result.files.size, 0);
		assert.equal(result.image, null);
		assert.equal(result.warning, null);
		assert.equal(result.read, 0);
		assert.match(result.line, message);
	}
});

test('a key whose companions are wrong leaves the agent out with a warning that names settings only', () => {
	const cases = [
		[{ image: undefined }, /the images file has no AGENT_IMAGE/],
		[{ image: 'ghcr.io/x/saha-textile-release-console-agent:latest' }, /AGENT_IMAGE is not pinned by digest/],
		[{ keys: keys({ AGENT_KEY: RSA }) }, /AGENT_KEY is not an Ed25519 private key/],
		[{ keys: keys({ AGENT_KEY: `${MARK}notakey` }) }, /AGENT_KEY is not an Ed25519 private key/],
		[{ settings: null }, /\/release-console-agent could not be read/],
		[{ settings: settings('') }, /\/release-console-agent\/AGENT_CONSOLE_URL is blank/],
		[{ settings: new Map() }, /\/release-console-agent\/AGENT_CONSOLE_URL is blank/],
		[{ settings: settings(`http://${MARK}.test`) }, /must be an https:\/\/ address/],
		[{ settings: settings(`${MARK} not a url`) }, /must be an https:\/\/ address/],
		[
			{ keys: keys({ AGENT_ACCESS_CLIENT_SECRET: '' }) },
			/\/servers\/saha-textile-staging\/AGENT_ACCESS_CLIENT_ID and AGENT_ACCESS_CLIENT_SECRET go together/,
		],
		[{ keys: keys({ AGENT_ACCESS_CLIENT_ID: undefined }) }, /go together: fill both or neither/],
		[
			{ keys: keys({ AGENT_ACCESS_CLIENT_SECRET: `${MARK}"quoted` }) },
			/CF_ACCESS_CLIENT_SECRET contains a space, quote/,
		],
		[{ server: 'Saha Textile' }, /the server or environment name is not one the console takes/],
	];
	for (const [change, message] of cases) {
		const result = part(change);
		assert.equal(result.files.size, 0, `${message}`);
		assert.equal(result.image, null);
		assert.equal(result.read, 0);
		assert.match(result.line, /left out of this release/);
		assert.match(result.warning ?? '', message);
		assert.match(result.warning ?? '', /The deploy goes ahead without it/);
	}
	// Every problem is named at once.
	const both = part({ image: undefined, settings: null });
	assert.match(both.warning ?? '', /no AGENT_IMAGE.*; \/release-console-agent could not be read/);
});
