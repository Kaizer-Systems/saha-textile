import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	ANSWERS_DATA,
	ANSWERS_ENV_FILE,
	argsOf,
	buildIdOf,
	fetchAnswersEnv,
	fetchToken,
	LOCAL_ANSWERS_IMAGE,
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
	assert.deepEqual(argsOf([]), { command: 'up', tunnel: false, image: undefined, answersImage: undefined });
	assert.deepEqual(argsOf(['--', 'up', '--tunnel', '--image', 'ghcr.io/x/y@sha256:1', '--answers-image', 'a']), {
		command: 'up',
		tunnel: true,
		image: 'ghcr.io/x/y@sha256:1',
		answersImage: 'a',
	});
	assert.throws(() => argsOf(['up', '--answers-image']), /--answers-image names an image/);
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
	const env = {
		PORTAL_IMAGE: LOCAL_IMAGE,
		PORTAL_ANSWERS_IMAGE: LOCAL_ANSWERS_IMAGE,
		PORTAL_ANSWERS_DATA_PATH: ANSWERS_DATA,
	};
	assert.match(ANSWERS_DATA, /Library\/Application Support\/Portal Answers$/);
	assert.deepEqual(planOf({ command: 'up', tunnel: false }), [
		[[...local, 'up', '--detach', '--wait', 'portal', 'portal-answers'], env],
	]);
	assert.deepEqual(planOf({ command: 'up', tunnel: true, image: 'img', answersImage: 'ans' }), [
		[[...compose, 'up', '--detach', '--wait'], { ...env, PORTAL_IMAGE: 'img', PORTAL_ANSWERS_IMAGE: 'ans' }],
	]);
	assert.deepEqual(planOf({ command: 'down' }), [[[...local, 'down'], env]]);
	assert.deepEqual(planOf({ command: 'status' }), [[[...compose, 'ps'], env]]);
	const answersBuild = planOf({ command: 'build' })[1][0];
	assert.deepEqual(answersBuild, [
		'build',
		'-f',
		join(PART, 'answers.Dockerfile'),
		'--target',
		'portal-answers',
		'-t',
		LOCAL_ANSWERS_IMAGE,
		join(PART, '..', '..'),
	]);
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
		if (key) return answers[key];
		// Nothing listens on the program's port.
		return command === 'lsof' ? { status: 1 } : { status: 0, stdout: '' };
	};
	return { calls, run };
}

test('up: the local image at 127.0.0.1:8081', () => {
	const printed = [];
	const { calls, run } = docker();
	const made = [];
	const io = { run, print: (line) => printed.push(line), makeFolder: (folder) => made.push(folder) };
	assert.equal(serve([], io), 0);
	assert.deepEqual(calls[1].args, ['image', 'inspect', LOCAL_IMAGE]);
	assert.deepEqual(calls[2].args, ['image', 'inspect', LOCAL_ANSWERS_IMAGE]);
	assert.equal(calls[3].options.env.PORTAL_IMAGE, LOCAL_IMAGE);
	assert.equal(calls[3].options.stdio, 'inherit');
	assert.deepEqual(made, [ANSWERS_DATA]);
	assert.deepEqual(printed, ['The portal answers at http://127.0.0.1:8081 (this Mac only).']);
	// Never beside the program this Mac already runs on the same files.
	const busy = docker({ 'lsof -nP -iTCP:8090': { status: 0 } });
	assert.equal(serve(['up'], { ...io, run: busy.run }), 1);
	assert.equal(busy.calls.length, 1);
	assert.match(printed.at(-1), /running on this Mac already/);
});

test('up --tunnel: only with a token; an image given is used as it is', () => {
	const printed = [];
	const { calls, run } = docker();
	const print = (line) => printed.push(line);
	const fetched = [];
	const made = [];
	const there = {
		run,
		print,
		exists: () => true,
		tokenFetch: () => assert.fail('the file is there'),
		answersFetch: (file) => fetched.push(file),
		makeFolder: (folder) => made.push(folder),
	};
	const both = ['up', '--tunnel', '--image', 'img', '--answers-image', 'ans'];
	assert.equal(serve(both, { ...there, tokenCheck: () => 'No token.' }), 1);
	assert.deepEqual(printed, ['No token.']);
	assert.equal(calls.length, 1, 'only the look at the port');
	assert.deepEqual([made, fetched], [[], []], 'nothing made or read before the token is right');
	assert.equal(serve(both, { ...there, tokenCheck: () => null }), 0);
	assert.equal(calls.length, 3, 'no image check for given images');
	assert.deepEqual(made, [ANSWERS_DATA]);
	assert.deepEqual(fetched.splice(0), [ANSWERS_ENV_FILE], 'the settings are read again every time');
	assert.ok(calls[2].args.includes('up') && !calls[2].args.includes('portal'));
	assert.match(printed.at(-1), /https:\/\/docs\.sahatextile\.com from this Mac/);

	// No token yet: read once from Infisical, then checked like any other.
	const missing = { run, print, exists: () => false, tokenCheck: () => null, makeFolder: () => {} };
	assert.equal(
		serve(both, {
			...missing,
			tokenFetch: (file) => fetched.push(file),
			answersFetch: (file) => fetched.push(file),
		}),
		0,
	);
	assert.deepEqual(fetched, [TOKEN_FILE, ANSWERS_ENV_FILE]);
	const refused = () => {
		throw new Error('Infisical could not read /tools.');
	};
	assert.equal(serve(both, { ...missing, tokenFetch: refused }), 1);
	assert.equal(printed.at(-1), 'Infisical could not read /tools.');
	assert.equal(serve(both, { ...missing, tokenFetch: () => {}, answersFetch: refused }), 1);
	// With the tunnel and no answers image given, the local one must be built too.
	const noAnswers = docker({ [`inspect ${LOCAL_ANSWERS_IMAGE}`]: { status: 1 } });
	assert.equal(
		serve(['up', '--tunnel', '--image', 'img'], { ...there, run: noAnswers.run, tokenCheck: () => null }),
		1,
	);
	assert.match(printed.at(-1), /No saha-textile-portal-answers:local on this Mac yet/);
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

test('the answers settings come from /tools, checked, written 0400', () => {
	const written = [];
	const logins = Buffer.from('[{"id":"dev","role":"developer"}]').toString('base64url');
	const values = new Map([
		['PORTAL_ACCESS_TEAM', 'saha-textile'],
		['PORTAL_ACCESS_AUD', 'a1'.repeat(32)],
		['PORTAL_LOGINS', logins],
		['PORTAL_LINK_CHECK_CLIENT_ID', '0a1b.access'],
	]);
	fetchAnswersEnv('/x/answers.env', {
		read: (folder) => (assert.equal(folder, 'tools'), values),
		write: (file, text, mode) => written.push([file, text, mode]),
	});
	assert.deepEqual(written, [
		[
			'/x/answers.env',
			`PORTAL_ACCESS_TEAM=saha-textile\nPORTAL_ACCESS_AUD=${'a1'.repeat(32)}\nPORTAL_LOGINS=${logins}\nPORTAL_LINK_CHECK_CLIENT_ID=0a1b.access\n`,
			0o400,
		],
	]);
	assert.throws(
		() => fetchAnswersEnv('/x', { read: () => new Map(), write: () => assert.fail() }),
		/missing PORTAL_ACCESS_TEAM/,
	);
	assert.equal(ANSWERS_ENV_FILE, join(PART, 'env', 'answers.env'));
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
