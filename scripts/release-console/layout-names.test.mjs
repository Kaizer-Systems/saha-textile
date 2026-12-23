import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

import { AGENT_NAMES, SERVER_NAMES, main, saveServerNames } from './layout-names.mjs';
import { saveLayoutNames } from './runner.mjs';
import { loadInventory } from '../secrets/inventory.mjs';

const inventory = loadInventory();

test('makes the folders it lacks and saves only the names the deploy reads, never answering a value', () => {
	const calls = [];
	const saved = {};
	const run = (cmd, args) => {
		calls.push(args.slice(0, 3).join(' '));
		const file = args.find((a) => /^[A-Z_]+=@/.test(String(a)));
		if (file) {
			const [name, path] = String(file).split('=@');
			saved[name] = readFileSync(path, 'utf8');
		}
		return { status: 0, stderr: '' };
	};
	const seen = [];
	const folders = ({ folder }) => {
		seen.push(folder);
		return folder === '/' ? ['api'] : [];
	};
	const answer = saveServerNames(
		{
			environment: 'production',
			server: 'db-2',
			names: { PRIVATE_IP: ' 10.0.0.22 ', AGENT_KEY: 'no', SSH_HOST: '' },
		},
		{ inventory, run, folders },
	);
	assert.deepEqual(seen, ['/', '/servers']);
	assert.deepEqual(calls, [
		'secrets-manager folders create',
		'secrets-manager folders create',
		'secrets set PRIVATE_IP=@' + calls[2]?.split('PRIVATE_IP=@')[1],
	]);
	assert.deepEqual(saved, { PRIVATE_IP: '10.0.0.22' });
	assert.deepEqual(answer, { folder: '/servers/db-2', saved: ['PRIVATE_IP'] });
	assert.deepEqual(SERVER_NAMES, ['SSH_HOST', 'SSH_KNOWN_HOSTS', 'PRIVATE_IP', 'DEPLOY_SSH_KEY']);
});

test('saves a server agent’s own Access token too, for a single environment server as well', () => {
	const calls = [];
	const run = (cmd, args) => (calls.push(args.join(' ')), { status: 0, stderr: '' });
	const answer = saveServerNames(
		{
			environment: 'production',
			server: 'saha-textile-production',
			names: { AGENT_ACCESS_CLIENT_ID: 'example-id', AGENT_ACCESS_CLIENT_SECRET: 'example-secret', OTHER: 'x' },
		},
		{ inventory, run, folders: () => ['servers', 'saha-textile-production'] },
	);
	assert.deepEqual(answer, {
		folder: '/servers/saha-textile-production',
		saved: AGENT_NAMES,
	});
	// Values only in private files, never on the command line.
	assert.ok(calls.every((c) => !c.includes('example-secret')));
});

test('leaves folders that are there, deletes the value file when Infisical refuses, and refuses bad requests', () => {
	let file = '';
	const run = (cmd, args) => {
		const f = args.find((a) => /^[A-Z_]+=@/.test(String(a)));
		if (f) file = String(f).split('=@')[1] ?? '';
		return { status: 1, stderr: 'not allowed\n' };
	};
	const folders = ({ folder }) => (folder === '/' ? ['servers'] : ['web-1']);
	assert.throws(
		() =>
			saveServerNames(
				{ environment: 'staging', server: 'web-1', names: { PRIVATE_IP: '10.0.0.5' } },
				{ inventory, run, folders },
			),
		/Infisical refused to save \/servers\/web-1\/PRIVATE_IP: not allowed/,
	);
	assert.ok(file && !existsSync(file), 'the value file is gone');
	assert.throws(
		() =>
			saveServerNames(
				{ environment: 'staging', server: 'web-1', names: { PRIVATE_IP: '10.0.0.5' } },
				{ inventory, run: () => ({ status: 1, stderr: '' }), folders: () => [] },
			),
		/Infisical refused to make \/servers\.$/,
	);
	assert.throws(() => saveServerNames({ environment: 'local' }, { inventory }), /local is not a server environment/);
	assert.throws(() => saveServerNames(null, { inventory }), /That is not a server environment/);
	assert.throws(() => saveServerNames({ environment: 'staging' }, { inventory }), /not a server of a layout/);
	assert.throws(() => saveServerNames({ environment: 'staging', server: 'web-1' }), /Nothing to save for web-1/);
	assert.throws(
		() =>
			saveServerNames(
				{ environment: 'staging', server: 'web-1', names: { PRIVATE_IP: '10.0.0.5' } },
				{
					inventory,
					run: () => ({ status: 0, error: new Error('no CLI') }),
					folders: () => ['servers', 'web-1'],
				},
			),
		/Infisical refused to save \/servers\/web-1\/PRIVATE_IP\.$/,
	);
	assert.throws(() => saveServerNames({ environment: 'staging', server: 'Web 1' }, { inventory }), /not a server/);
	assert.throws(
		() => saveServerNames({ environment: 'staging', server: 'web-1', names: 'x' }, { inventory }),
		/Nothing to save for web-1/,
	);
	assert.throws(
		() => saveServerNames({ environment: 'staging', server: 'web-1', names: { PRIVATE_IP: 4 } }, { inventory }),
		/Nothing to save/,
	);
});

test('the program reads stdin and prints the names saved, or the reason', async () => {
	const out = (input, save) =>
		new Promise((resolve) => {
			const stdin = new PassThrough();
			const stdout = new PassThrough();
			let text = '';
			stdout.on('data', (c) => (text += c));
			main(/** @type {never} */ (stdin), /** @type {never} */ (stdout), save);
			stdin.end(input);
			stdin.on('end', () => setImmediate(() => resolve(text)));
		});
	assert.equal(await out('{"server":"db-2"}', (b) => ({ saved: [b.server] })), '{"saved":["db-2"]}');
	assert.match(await out('not json', () => ({})), /"error"/);
	process.exitCode = 0;
});

/** A stand-in for the names process: what it was sent, and what it prints before closing. */
function child(printed) {
	const proc = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), kill() {} });
	let sent = '';
	proc.stdin.on('data', (c) => (sent += c));
	proc.stdin.on('finish', () => {
		proc.stdout.end(printed);
		proc.stdout.on('end', () => proc.emit('close'));
		proc.stdout.resume();
	});
	return { proc, sent: () => sent };
}

test('the helper runs it in its own process and passes on its answer or refusal', async () => {
	const ok = child('{"folder":"/servers/db-2","saved":["PRIVATE_IP"]}');
	assert.deepEqual(await saveLayoutNames({ environment: 'production', server: 'db-2' }, () => ok.proc), {
		folder: '/servers/db-2',
		saved: ['PRIVATE_IP'],
	});
	assert.equal(ok.sent(), '{"environment":"production","server":"db-2"}');
	await assert.rejects(
		saveLayoutNames({}, () => child('{"error":"Infisical refused."}').proc),
		(e) => e.status === 422 && e.message === 'Infisical refused.',
	);
	await assert.rejects(
		saveLayoutNames({}, () => child('not json').proc),
		(e) => e.status === 502,
	);
});
