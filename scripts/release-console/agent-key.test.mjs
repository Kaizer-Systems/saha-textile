import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

import { linkAgentKey, main } from './agent-key.mjs';
import { loadInventory } from '../secrets/inventory.mjs';

const inventory = loadInventory();
const staging = { project: inventory.projects.staging.name, environment: inventory.projects.staging.environment };
const pair = () => ({ publicKey: 'public-half', privateKey: 'private-half-not-real' });

test('makes the folders it lacks, saves only AGENT_KEY there, and answers the public half alone', () => {
	const calls = [];
	let saved = '';
	const run = (cmd, args) => {
		calls.push(args.slice(0, 3).join(' '));
		const file = args.find((a) => String(a).startsWith('AGENT_KEY=@'));
		if (file) saved = readFileSync(String(file).slice('AGENT_KEY=@'.length), 'utf8');
		return { status: 0, stderr: '' };
	};
	const seen = [];
	const folders = ({ folder }) => {
		seen.push(folder);
		return folder === '/' ? ['api'] : [];
	};
	const answer = linkAgentKey({ place: staging, server: 'saha-textile-staging' }, { inventory, run, folders, pair });
	assert.deepEqual(seen, ['/', '/servers']);
	assert.deepEqual(calls.slice(0, 2), ['secrets-manager folders create', 'secrets-manager folders create']);
	assert.match(calls[2], /^secrets set AGENT_KEY=@/);
	assert.equal(calls.length, 3);
	assert.equal(saved, 'private-half-not-real');
	assert.deepEqual(answer, {
		tier: 'staging',
		project: inventory.projects.staging.name,
		environment: inventory.projects.staging.environment,
		folder: '/servers/saha-textile-staging',
		publicKey: 'public-half',
	});
	assert.ok(!JSON.stringify(answer).includes('private-half'), 'the private half never comes back');
});

test('leaves folders that are there, and deletes the key file even when Infisical refuses', () => {
	let file = '';
	const run = (cmd, args) => {
		const f = args.find((a) => String(a).startsWith('AGENT_KEY=@'));
		if (f) file = String(f).slice('AGENT_KEY=@'.length);
		return { status: 1, stderr: 'not allowed\n' };
	};
	const folders = ({ folder }) => (folder === '/' ? ['servers'] : ['saha-textile-staging']);
	assert.throws(
		() => linkAgentKey({ place: staging, server: 'saha-textile-staging' }, { inventory, run, folders, pair }),
		/Infisical refused to save \/servers\/saha-textile-staging\/AGENT_KEY: not allowed/,
	);
	assert.ok(file && !existsSync(file), 'the key file is gone');
	// A folder Infisical will not make stops it before any key is made.
	let made = false;
	assert.throws(
		() =>
			linkAgentKey(
				{ place: staging, server: 'web-1' },
				{
					inventory,
					run: () => ({ status: 1, stderr: '' }),
					folders: () => [],
					pair: () => {
						made = true;
						return pair();
					},
				},
			),
		/Infisical refused to make \/servers\./,
	);
	assert.equal(made, false);
	assert.throws(
		() =>
			linkAgentKey(
				{ place: staging, server: 'web-1' },
				{
					inventory,
					run: () => ({ error: new Error('x') }),
					folders: ({ folder }) => (folder === '/' ? [] : []),
					pair,
				},
			),
		/Infisical refused to make \/servers\./,
	);
});

test('takes only a place in the name list and a plain server name; makes a real Ed25519 pair', () => {
	assert.throws(
		() => linkAgentKey({ place: { project: 'x', environment: 'y' }, server: 'a' }, { inventory }),
		/not in this repository's name list/,
	);
	assert.throws(() => linkAgentKey({ place: staging, server: '../etc' }, { inventory }), /plain lower-case words/);
	assert.throws(() => linkAgentKey(null, { inventory }), /not in this repository's name list/);
	const answer = linkAgentKey(
		{ place: staging, server: 'web-1' },
		{ inventory, run: () => ({ status: 0 }), folders: () => ['servers', 'web-1'] },
	);
	assert.match(answer.publicKey, /^MCowBQYDK2Vw/);
});

test('reads the request on stdin and prints the answer or the reason', async () => {
	const ask = async (text, link) => {
		const stdin = new PassThrough();
		const stdout = new PassThrough();
		let out = '';
		stdout.on('data', (c) => (out += c));
		main(stdin, stdout, link);
		stdin.end(text);
		await new Promise((r) => setImmediate(r));
		return out;
	};
	assert.equal(await ask('{"server":"a"}', (req) => ({ got: req.server })), '{"got":"a"}');
	const exit = process.exitCode;
	assert.match(await ask('not json', () => ({})), /"error":/);
	process.exitCode = exit;
});
