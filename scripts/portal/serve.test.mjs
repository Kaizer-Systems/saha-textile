import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	argsOf,
	buildIdOf,
	fetchToken,
	LOCAL_IMAGE,
	planOf,
	readFromInfisical,
	serve,
	TOKEN_FILE,
	tokenProblem,
} from './serve.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, 'serve.mjs');
const PART = join(here, '..', '..', 'docker', 'developer-portal');

test('reads the command; up is the default', () => {
	assert.deepEqual(argsOf([]), { command: 'up', tunnel: false, image: undefined });
	assert.deepEqual(argsOf(['--', 'up', '--tunnel', '--image', 'ghcr.io/x/y@sha256:1']), {
		command: 'up',
		tunnel: true,
		image: 'ghcr.io/x/y@sha256:1',
	});
	assert.equal(argsOf(['build']).command, 'build');
	assert.throws(() => argsOf(['start']), /Usage/);
	assert.throws(() => argsOf(['up', '--image']), /--image names an image/);
});

test("the tunnel token must be there, this user's alone, and not empty", () => {
	const dir = mkdtempSync(join(tmpdir(), 'portal-serve-'));
	try {
		const file = join(dir, 'tunnel-token');
		assert.match(tokenProblem(file), /No tunnel token at .*put the portal tunnel's token there/);
		writeFileSync(file, 'token\n');
		chmodSync(file, 0o644);
		assert.match(tokenProblem(file), /readable by you only \(chmod 400\)/);
		chmodSync(file, 0o400);
		assert.equal(tokenProblem(file), null);
		chmodSync(file, 0o600);
		writeFileSync(file, '\n');
		assert.match(tokenProblem(file), /is empty/);
		assert.equal(TOKEN_FILE, join(PART, 'env', 'tunnel-token'));
		// The real place, with the real file system: either a usable token or a sentence naming the file.
		const real = tokenProblem();
		assert.ok(real === null || real.includes('tunnel-token'), real);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('the build stamp is the source tree, or local without git', () => {
	assert.equal(
		buildIdOf(() => ({ status: 0, stdout: '0123456789abcdef\n' })),
		'0123456789ab',
	);
	assert.equal(
		buildIdOf(() => ({ status: 128, stdout: '' })),
		'local',
	);
	assert.match(buildIdOf(), /^([0-9a-f]{12}|local)$/);
});

test('what each command runs', () => {
	const compose = ['compose', '-f', join(PART, 'compose.yaml')];
	const local = [...compose, '-f', join(PART, 'local.compose.yaml')];
	assert.deepEqual(planOf({ command: 'up', tunnel: false }), [
		[[...local, 'up', '--detach', '--wait', 'portal'], { PORTAL_IMAGE: LOCAL_IMAGE }],
	]);
	assert.deepEqual(planOf({ command: 'up', tunnel: true, image: 'img' }), [
		[[...compose, 'up', '--detach', '--wait'], { PORTAL_IMAGE: 'img' }],
	]);
	assert.deepEqual(planOf({ command: 'down' }), [[[...local, 'down'], { PORTAL_IMAGE: LOCAL_IMAGE }]]);
	assert.deepEqual(planOf({ command: 'status' }), [[[...compose, 'ps'], { PORTAL_IMAGE: LOCAL_IMAGE }]]);
	const [[build]] = planOf({ command: 'build' }, { buildId: 'abc' });
	assert.deepEqual(build.slice(0, 6), ['build', '-f', join(PART, 'Dockerfile'), '--target', 'portal', '--build-arg']);
	assert.ok(build.includes('BUILD_ID=abc'));
	assert.ok(build.includes(LOCAL_IMAGE));
	assert.equal(planOf({ command: 'build' })[0][0][6], 'BUILD_ID=local');
});

/** A stand-in for spawnSync that answers each docker call from `answers` (by its first words). */
function docker(answers = {}) {
	const calls = [];
	const run = (command, args, options) => {
		calls.push({ command, args, options });
		const key = Object.keys(answers).find((words) => `${command} ${args.join(' ')}`.includes(words));
		return key ? answers[key] : { status: 0, stdout: '' };
	};
	return { calls, run };
}

test('up: the local image at 127.0.0.1:8081', () => {
	const printed = [];
	const { calls, run } = docker();
	assert.equal(serve([], { run, print: (line) => printed.push(line) }), 0);
	assert.deepEqual(calls[0].args, ['image', 'inspect', LOCAL_IMAGE]);
	assert.equal(calls[1].options.env.PORTAL_IMAGE, LOCAL_IMAGE);
	assert.equal(calls[1].options.stdio, 'inherit');
	assert.deepEqual(printed, ['The portal answers at http://127.0.0.1:8081 (this Mac only).']);
});

test('up --tunnel: only with a token; an image given is used as it is', () => {
	const printed = [];
	const { calls, run } = docker();
	const print = (line) => printed.push(line);
	const fetched = [];
	const there = { run, print, exists: () => true, tokenFetch: () => assert.fail('the file is there') };
	assert.equal(serve(['up', '--tunnel', '--image', 'img'], { ...there, tokenCheck: () => 'No token.' }), 1);
	assert.deepEqual(printed, ['No token.']);
	assert.equal(calls.length, 0);
	assert.equal(serve(['up', '--tunnel', '--image', 'img'], { ...there, tokenCheck: () => null }), 0);
	assert.equal(calls.length, 1, 'no image check for a given image');
	assert.ok(calls[0].args.includes('up') && !calls[0].args.includes('portal'));
	assert.match(printed.at(-1), /https:\/\/docs\.sahatextile\.com from this Mac/);

	// No token file yet: read once from Infisical, then checked like any other.
	const missing = { run, print, exists: () => false, tokenCheck: () => null };
	assert.equal(
		serve(['up', '--tunnel', '--image', 'img'], { ...missing, tokenFetch: (file) => fetched.push(file) }),
		0,
	);
	assert.deepEqual(fetched, [TOKEN_FILE]);
	const refused = () => {
		throw new Error('Infisical could not read /tools.');
	};
	assert.equal(serve(['up', '--tunnel', '--image', 'img'], { ...missing, tokenFetch: refused }), 1);
	assert.equal(printed.at(-1), 'Infisical could not read /tools.');
});

test("the token comes from the local project's folder that access.json names, written 0400", () => {
	const dir = mkdtempSync(join(tmpdir(), 'portal-serve-'));
	try {
		const file = join(dir, 'tunnel-token');
		const asked = [];
		fetchToken(file, {
			read: (folder) => (asked.push(folder), new Map([['PORTAL_TUNNEL_TOKEN', ' eyJ-token \n']])),
		});
		assert.deepEqual(asked, ['tools']);
		assert.equal(readFileSync(file, 'utf8'), 'eyJ-token\n');
		assert.equal(statSync(file).mode & 0o777, 0o400);
		assert.throws(
			() => fetchToken(file, { read: () => new Map() }),
			/Infisical \/tools\/PORTAL_TUNNEL_TOKEN is empty/,
		);
		assert.throws(
			() => fetchToken(file, { read: () => new Map([['PORTAL_TUNNEL_TOKEN', ' ']]), write: () => assert.fail() }),
			/is empty/,
		);

		const exported = [];
		// The tools project (saha-textile-tools · prod) holds the portal's values, not the shop's local project.
		const values = readFromInfisical('tools', {
			inventory: () => ({
				projects: { local: { projectId: 'project-1', environment: 'dev' } },
				tools: { name: 'saha-textile-tools', projectId: 'tools-1', environment: 'prod' },
			}),
			exportImpl: (where) => (exported.push(where), new Map([['A', 'b']])),
		});
		assert.deepEqual(exported, [{ projectId: 'tools-1', environment: 'prod', folder: 'tools' }]);
		assert.equal(values.get('A'), 'b');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('up without a built image says how to build one', () => {
	const printed = [];
	const { run } = docker({ 'image inspect': { status: 1 } });
	assert.equal(serve(['up'], { run, print: (l) => printed.push(l) }), 1);
	assert.match(printed[0], /No saha-textile-developer-portal:local on this Mac yet/);
});

test('build stamps the tree; a failing docker call returns its code', () => {
	const { calls, run } = docker({
		'rev-parse': { status: 0, stdout: 'feedfacefeedface\n' },
		'docker build': { status: 3 },
	});
	assert.equal(serve(['build'], { run, print: () => {} }), 3);
	assert.ok(calls[1].args.includes('BUILD_ID=feedfacefeed'));
	const killed = docker({ 'compose -f': { status: null } });
	assert.equal(serve(['down'], { run: killed.run, print: () => {} }), 1);
	const quiet = docker();
	assert.equal(serve(['status'], { run: quiet.run, print: () => assert.fail('nothing to say') }), 0);
});

test('run as a script: a bad command exits 1; status runs docker compose ps', () => {
	const dir = mkdtempSync(join(tmpdir(), 'portal-serve-'));
	try {
		writeFileSync(join(dir, 'docker'), '#!/bin/sh\necho "docker $*"\n');
		chmodSync(join(dir, 'docker'), 0o755);
		const env = { PATH: `${dir}:${process.env.PATH}` };
		const status = spawnSync(process.execPath, [script, 'status'], { encoding: 'utf8', env });
		assert.equal(status.status, 0, status.stderr);
		assert.match(status.stdout, /docker compose -f .*compose\.yaml ps/);
		const bad = spawnSync(process.execPath, [script, 'nope'], { encoding: 'utf8', env });
		assert.equal(bad.status, 1);
		assert.match(bad.stderr, /Usage: pnpm portal:serve/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
