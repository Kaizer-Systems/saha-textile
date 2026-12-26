/**
 * The Scale workflow's runner side (droplet brief SC5, Picture 1): scripts/deploy/scale-part.sh finds the server the
 * layout puts the part on, reaches it as a deploy does, and sends `scale <part> <copies>` with who, why and the request;
 * and .github/workflows/scale.yml's form, approval, queue and steps.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const MARK = 'zzmadeup';

/** A checkout with no node_modules, a stand-in `ssh` that keeps each request whole, a stand-in `infisical`. */
function runner({ layout } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'scale-part-'));
	const repo = join(dir, 'repo');
	for (const part of ['scripts/deploy', 'scripts/secrets', 'scripts/server', 'docker/production', 'docker/infisical'])
		cpSync(join(ROOT, part), join(repo, part), { recursive: true });
	for (const file of ['package.json', 'scripts/india-time.mjs']) cpSync(join(ROOT, file), join(repo, file));
	if (layout)
		writeFileSync(
			join(repo, 'docker/production/layouts/production.yaml'),
			readFileSync(join(ROOT, 'docker/production/layouts/examples', `${layout}.yaml`), 'utf8'),
		);
	const bin = join(dir, 'bin');
	mkdirSync(bin);
	writeFileSync(
		join(bin, 'ssh'),
		`#!/usr/bin/env bash
host="\${@: -1}"
request="$(cat)"
printf '%s|%s\\n--\\n' "$host" "$request" >>"${dir}/calls.log"
[[ ! -f "${dir}/fail" ]] || { echo 'FAILED: stand-in refused.' >&2; exit 1; }
echo 'shop: 2 → 3 copies.'
`,
	);
	const folders = {};
	for (const server of ['web-1', 'app-1', 'db-1', 'saha-textile-production'])
		folders[`/servers/${server}`] = {
			SSH_HOST: `${server}.ssh.${MARK}.test`,
			SSH_KNOWN_HOSTS: `${server} ssh-ed25519 AAAA`,
			PRIVATE_IP: '10.0.0.9',
			DEPLOY_SSH_KEY: `${MARK}key`,
		};
	writeFileSync(join(dir, 'folders.json'), JSON.stringify(folders));
	writeFileSync(
		join(bin, 'infisical'),
		`#!/usr/bin/env node
const folders = require(${JSON.stringify(join(dir, 'folders.json'))});
const path = process.argv[process.argv.indexOf('--path') + 1];
if (!folders[path]) { console.error('Folder not found'); process.exit(1); }
console.log(JSON.stringify(Object.entries(folders[path]).map(([key, value]) => ({ key, value }))));
`,
	);
	chmodSync(join(bin, 'ssh'), 0o755);
	chmodSync(join(bin, 'infisical'), 0o755);
	const sshDir = join(dir, 'ssh');
	mkdirSync(sshDir);
	writeFileSync(join(sshDir, 'config'), 'Host server\n  HostName example.test\n');
	let works = 0;
	const run = (args, env = {}) =>
		spawnSync('bash', [join(repo, 'scripts/deploy/scale-part.sh'), ...args], {
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				WORK: join(dir, `work${(works += 1)}`),
				WHO: 'owner',
				WHY: 'Sale evening, shop pages slow',
				REQUEST: '',
				...env,
			},
		});
	const calls = () =>
		existsSync(join(dir, 'calls.log'))
			? readFileSync(join(dir, 'calls.log'), 'utf8').split('--\n').filter(Boolean)
			: [];
	return { dir, sshDir, run, calls };
}

test('scale-part: one server, through the job’s own config or its /servers folder; the reason never reaches the log', () => {
	const r = runner();
	const own = r.run(['production', 'shop', '3'], { SSH_DIR: r.sshDir });
	assert.equal(own.status, 0, own.stderr);
	// The request line is empty (the stand-in drops the trailing empty lines it reads).
	assert.deepEqual(r.calls(), ['server|scale shop 3\nowner\nSale evening, shop pages slow\n']);
	assert.equal(
		own.stdout,
		'Scaling shop on saha-textile-production to 3\nshop: 2 → 3 copies.\nScaled shop on saha-textile-production to 3.\n',
	);
	const folder = r.run(['production', 'api', '1'], { REQUEST: 'abcdef012345' });
	assert.equal(folder.status, 0, folder.stderr);
	assert.equal(
		r.calls().at(-1),
		'saha-textile-production|scale api 1\nowner\nSale evening, shop pages slow\nabcdef012345\n',
	);
	const out = `${own.stdout}${own.stderr}${folder.stdout}${folder.stderr}`;
	assert.ok(!out.includes(MARK));
	assert.ok(!out.includes('Sale evening'));
});

test('scale-part: several servers, the one that runs the part; refusals before anything is asked', () => {
	const r = runner({ layout: 'grouped' });
	assert.equal(r.run(['production', 'api', '3']).status, 0);
	assert.match(r.calls().at(-1) ?? '', /^app-1\|scale api 3\n/);
	assert.equal(r.run(['production', 'shop', '2']).status, 0);
	assert.match(r.calls().at(-1) ?? '', /^web-1\|scale shop 2\n/);
	const asked = r.calls().length;
	const refusals = [
		[['production', 'mongo', '3'], {}, 'Name the part: shop, api, admin or worker.'],
		[['production', 'shop', '5'], {}, 'Copies are a whole number from 1 to 4.'],
		[['production', 'shop', '3'], { WHO: '' }, 'WHO is the GitHub login that started it.'],
		[['production', 'shop', '3'], { WHY: 'no' }, 'Say why in one line of 3 to 200 characters.'],
		[['production', 'shop', '3'], { WHY: 'a\tb c' }, 'Say why in one line of 3 to 200 characters.'],
		[['production', 'shop', '3'], { REQUEST: 'nope' }, "The request is the Release Console's own 12-character id."],
	];
	for (const [args, env, words] of refusals) assert.equal(r.run(args, env).stderr, `FAILED: ${words}\n`, words);
	assert.match(r.run([]).stderr, /Usage: scale-part\.sh/);
	assert.equal(r.calls().length, asked);
	// A tools-only layout runs no shop: the plan says so.
	assert.match(r.run(['tools', 'shop', '2']).stderr, /The tools layout does not run shop\./);
	writeFileSync(join(r.dir, 'fail'), '');
	assert.match(r.run(['production', 'api', '3']).stderr, /app-1 did not scale api to 3\./);
});

test('scale-part: a server whose /servers folder does not say how to reach it', () => {
	const r = runner({ layout: 'grouped' });
	const folders = JSON.parse(readFileSync(join(r.dir, 'folders.json'), 'utf8'));
	delete folders['/servers/app-1'].SSH_HOST;
	writeFileSync(join(r.dir, 'folders.json'), JSON.stringify(folders));
	assert.match(
		r.run(['production', 'api', '3']).stderr,
		/\/servers\/app-1 in Infisical does not say how to reach it/,
	);
	assert.deepEqual(r.calls(), []);
});

const SCALE = readFileSync(join(ROOT, '.github/workflows/scale.yml'), 'utf8');

/** The steps of the workflow, in order: each step's name and its text (its lines, whitespace squeezed). */
function steps(text) {
	const out = [];
	let current = null;
	for (const line of text.split('\n')) {
		const named = /^ {6}- name: (.+)$/.exec(line);
		if (named) {
			current = { name: String(named[1]), lines: [] };
			out.push(current);
		} else if (current && line.trim() && !/^ {0,5}\S/.test(line)) current.lines.push(line.trim());
		else if (current && /^ {0,5}\S/.test(line)) current = null;
	}
	return out.map((s) => ({ name: s.name, text: s.lines.join(' ').replace(/\s+/g, ' ') }));
}

test('scale.yml: the form of Picture 1, one queue per environment, the environment’s approval, the restart job’s way in', () => {
	assert.match(SCALE, /^name: Scale\n/);
	// The run's name: where, which part, to how many, the console's request when there is one, the branch. Never why.
	assert.match(
		SCALE,
		/run-name: >-\n {2}Scale \$\{\{ inputs\.environment \}\} · \$\{\{ inputs\.part \}\} → \$\{\{ inputs\.copies \}\}\$\{\{ inputs\.request &&\n {2}format\(' · request \{0\}', inputs\.request\) \|\| '' \}\} · \$\{\{ github\.ref_name \}\}\n/,
	);
	assert.doesNotMatch(/run-name:[\s\S]*?\n\non:/.exec(SCALE)?.[0] ?? '', /reason/);
	for (const [input, kind] of [
		['environment', 'choice'],
		['part', 'choice'],
		['copies', 'choice'],
		['reason', 'string'],
		['request', 'string'],
	]) {
		assert.match(SCALE, new RegExp(`\\n {6}${input}:\\n(?: {8}.*\\n)*? {8}type: ${kind}\\n`), input);
	}
	assert.match(SCALE, /options: \[production, staging, development\]/);
	assert.match(SCALE, /options: \[shop, api, admin, worker\]/);
	assert.match(SCALE, /options: \['1', '2', '3', '4'\]/);
	assert.match(SCALE, /\n {6}reason:\n(?: {8}.*\n)*? {8}required: true\n/);
	assert.match(
		SCALE,
		/\nconcurrency:\n {2}group: scale-\$\{\{ inputs\.environment \}\}\n {2}cancel-in-progress: false\n/,
	);
	assert.match(SCALE, /\n {4}environment: \$\{\{ inputs\.environment \}\}\n/);
	assert.match(SCALE, /\n {4}name: Scale on \$\{\{ inputs\.environment \}\}\n/);
	// The reason reaches the job as a setting, never as text inside a script.
	assert.match(SCALE, /\n {6}WHY: \$\{\{ inputs\.reason \}\}\n/);
	assert.match(SCALE, /\n {6}WHO: \$\{\{ github\.actor \}\}\n/);
	assert.equal(SCALE.match(/inputs\.reason/g)?.length, 1);
	const all = steps(SCALE);
	const names = all.map((step) => step.name);
	const order = [
		'Checkout',
		'Check the change',
		'Install the Infisical CLI',
		"Sign in to Infisical as this environment's deploy identity",
		'Install cloudflared',
		'Open the way to the server',
		'Scale the part on its server',
		'Remove the keys from the runner',
	];
	const at = order.map((name) => names.indexOf(name));
	assert.ok(
		at.every((i) => i >= 0),
		`missing: ${order.filter((_, n) => at[n] < 0).join(', ')}`,
	);
	assert.deepEqual(
		[...at].sort((a, b) => a - b),
		at,
		'in this order',
	);
	const check = all[at[1]];
	for (const name of ['IDENTITY', 'ACCESS_ID', 'ACCESS_SECRET']) assert.ok(check.text.includes(name), name);
	assert.match(check.text, /\^\(shop\|api\|admin\|worker\)\$/);
	assert.match(check.text, /#WHY} >= 3 && \$\{#WHY} <= 200/);
	assert.match(all[at[6]].text, /bash scripts\/deploy\/scale-part\.sh "\$TIER" "\$PART" "\$COPIES"/);
	assert.match(all[at[7]].text, /if: always\(\)/);
	// The same way in as a restart: the deploy identity, the Access tunnel, the deploy key.
	const deploy = readFileSync(join(ROOT, '.github/workflows/deploy.yml'), 'utf8');
	const restart = steps(deploy.slice(deploy.indexOf('\n  restart:\n')));
	for (const name of [
		'Install the Infisical CLI',
		"Sign in to Infisical as this environment's deploy identity",
		'Install cloudflared',
		'Open the way to the server',
	]) {
		assert.equal(
			all.find((step) => step.name === name)?.text,
			restart.find((step) => step.name === name)?.text,
			name,
		);
	}
});
