/**
 * The Traffic and Rotation workflows (the Release Console's Take out / Put back and Server rotation; B7 names): their
 * runner scripts (scripts/deploy/traffic-copy.sh, rotate-server.sh and rotate-server.mjs), the server's `address`
 * answer, and the workflows' forms, approvals, queues and steps.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';
import { CLOUDFLARE_API, RotationError, main, rotate, serverNames } from './rotate-server.mjs';

const MARK = 'zzmadeup';
const ADDRESS = '203.0.113.7';

/** A checkout with no node_modules, a stand-in `ssh` that keeps each request whole, a stand-in `infisical`. */
function runner({ layout, folders: extra = {} } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'server-workflows-'));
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
if [[ "$request" == address ]]; then echo '${ADDRESS}'; else echo 'done.'; fi
`,
	);
	const folders = { ...extra };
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
	const run = (script, args, env = {}) =>
		spawnSync('bash', [join(repo, 'scripts/deploy', script), ...args], {
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				WORK: join(dir, `work${(works += 1)}`),
				WHO: 'owner',
				WHY: 'Mending the shop copy',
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

test('traffic-copy: the named server, through the job’s own config or its /servers folder; the reason never logged', () => {
	const r = runner();
	const own = r.run('traffic-copy.sh', ['production', 'saha-textile-production', 'saha-textile-api-2', 'out'], {
		SSH_DIR: r.sshDir,
	});
	assert.equal(own.status, 0, own.stderr);
	assert.deepEqual(r.calls(), ['server|traffic saha-textile-api-2 out\nowner\nMending the shop copy\n']);
	assert.equal(
		own.stdout,
		'Taking saha-textile-api-2 on saha-textile-production out of traffic\ndone.\nsaha-textile-api-2 on saha-textile-production is out of traffic.\n',
	);
	const back = r.run('traffic-copy.sh', ['production', 'saha-textile-production', 'saha-textile-api-2', 'in']);
	assert.equal(back.status, 0, back.stderr);
	assert.match(r.calls().at(-1) ?? '', /^saha-textile-production\|traffic saha-textile-api-2 in\n/);
	assert.match(back.stdout, /back into traffic\n[\s\S]*is back in traffic\.\n$/);
	const out = `${own.stdout}${own.stderr}${back.stdout}${back.stderr}`;
	assert.ok(!out.includes(MARK) && !out.includes('Mending'));
});

test('traffic-copy: several servers; refusals before anything is asked', () => {
	const r = runner({ layout: 'grouped' });
	assert.equal(r.run('traffic-copy.sh', ['production', 'web-1', 'saha-textile-storefront-1', 'out']).status, 0);
	assert.match(r.calls().at(-1) ?? '', /^web-1\|traffic saha-textile-storefront-1 out\n/);
	const asked = r.calls().length;
	const refusals = [
		[['production', 'Web 1', 'x-1', 'out'], {}, 'Name the server as the layout names it.'],
		[['production', 'web-1', 'X', 'out'], {}, 'Name the copy as Docker names it, such as saha-textile-api-2.'],
		[['production', 'web-1', 'saha-textile-api-2', 'sideways'], {}, 'Say out or in.'],
		[['production', 'web-1', 'saha-textile-api-2', 'out'], { WHO: '' }, 'WHO is the GitHub login that started it.'],
		[
			['production', 'web-1', 'saha-textile-api-2', 'out'],
			{ WHY: 'no' },
			'Say why in one line of 3 to 200 characters.',
		],
		[
			['production', 'web-1', 'saha-textile-api-2', 'out'],
			{ REQUEST: 'nope' },
			"The request is the Release Console's own 12-character id.",
		],
	];
	for (const [args, env, words] of refusals) {
		assert.equal(r.run('traffic-copy.sh', args, env).stderr, `FAILED: ${words}\n`, words);
	}
	assert.match(r.run('traffic-copy.sh', []).stderr, /Usage: traffic-copy\.sh/);
	assert.match(
		r.run('traffic-copy.sh', ['production', 'web-9', 'saha-textile-api-2', 'out']).stderr,
		/The production layout has no server web-9\./,
	);
	assert.equal(r.calls().length, asked);
	writeFileSync(join(r.dir, 'fail'), '');
	assert.match(
		r.run('traffic-copy.sh', ['production', 'app-1', 'saha-textile-api-2', 'in']).stderr,
		/app-1 did not take saha-textile-api-2 back into traffic\./,
	);
	assert.match(
		r.run('traffic-copy.sh', ['production', 'app-1', 'saha-textile-api-2', 'out']).stderr,
		/app-1 did not take saha-textile-api-2 out of traffic\./,
	);
	const folders = JSON.parse(readFileSync(join(r.dir, 'folders.json'), 'utf8'));
	delete folders['/servers/app-1'].SSH_HOST;
	writeFileSync(join(r.dir, 'folders.json'), JSON.stringify(folders));
	assert.match(
		r.run('traffic-copy.sh', ['production', 'app-1', 'saha-textile-api-2', 'out']).stderr,
		/\/servers\/app-1 in Infisical does not say how to reach it/,
	);
});

test('rotate-server.sh: asks the server its address, keeps it out of the log, then changes the records', () => {
	const r = runner({ layout: 'grouped', folders: { '/infrastructure': {}, '/api': {}, '/deployment': {} } });
	const run = r.run('rotate-server.sh', ['production', 'web-1', 'out']);
	assert.equal(run.status, 1);
	assert.equal(
		`${run.stdout}${run.stderr}`,
		"Taking web-1 out of Cloudflare's rotation\nFAILED: /infrastructure in Infisical has no CLOUDFLARE_DNS_TOKEN.\n",
	);
	assert.deepEqual(r.calls(), ['web-1|address\n']);
	assert.ok(!`${run.stdout}${run.stderr}`.includes(ADDRESS));
	const refusals = [
		[['tools', 'web-1', 'out'], {}, 'Name the environment: production, staging or development.'],
		[['production', 'Web', 'out'], {}, 'Name the server as the layout names it.'],
		[['production', 'web-1', 'up'], {}, 'Say out or in.'],
		[['production', 'web-1', 'in'], { WHO: '' }, 'WHO is the GitHub login that started it.'],
		[['production', 'web-1', 'in'], { WHY: '' }, 'Say why in one line of 3 to 200 characters.'],
		[['production', 'web-1', 'in'], { REQUEST: 'x' }, "The request is the Release Console's own 12-character id."],
	];
	for (const [args, env, words] of refusals) {
		assert.equal(r.run('rotate-server.sh', args, env).stderr, `FAILED: ${words}\n`, words);
	}
	assert.match(r.run('rotate-server.sh', []).stderr, /Usage: rotate-server\.sh/);
	assert.match(r.run('rotate-server.sh', ['production', 'web-9', 'in']).stderr, /has no server web-9\./);
	writeFileSync(join(r.dir, 'fail'), '');
	assert.match(r.run('rotate-server.sh', ['production', 'web-1', 'in']).stdout, /back into Cloudflare's rotation/);
	assert.match(
		r.run('rotate-server.sh', ['production', 'web-1', 'in']).stderr,
		/web-1 did not say its public address\./,
	);
	const one = runner();
	assert.match(
		one.run('rotate-server.sh', ['production', 'saha-textile-production', 'out'], { SSH_DIR: one.sshDir }).stderr,
		/no CLOUDFLARE_DNS_TOKEN/,
	);
	assert.deepEqual(one.calls(), ['server|address\n']);
	delete JSON.parse(readFileSync(join(r.dir, 'folders.json'), 'utf8'))['/servers/web-1'];
	const folders = JSON.parse(readFileSync(join(r.dir, 'folders.json'), 'utf8'));
	delete folders['/servers/web-1'].SSH_HOST;
	writeFileSync(join(r.dir, 'folders.json'), JSON.stringify(folders));
	assert.match(r.run('rotate-server.sh', ['production', 'web-1', 'in']).stderr, /does not say how to reach it/);
});

test('receive-release `address`: the droplet’s own public address, or a refusal', () => {
	const dir = mkdtempSync(join(tmpdir(), 'address-'));
	const bin = join(dir, 'bin');
	mkdirSync(bin);
	writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n');
	chmodSync(join(bin, 'id'), 0o755);
	const answer = join(dir, 'answer');
	const ask = (line) =>
		spawnSync('bash', [join(ROOT, 'docker/production/bin/receive-release.sh')], {
			encoding: 'utf8',
			input: `${line}\n`,
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				SAHA_TEXTILE_ROOT: join(dir, 'root'),
				METADATA_URL: `file://${answer}`,
			},
		});
	writeFileSync(answer, ADDRESS);
	assert.equal(ask('address').stdout, `${ADDRESS}\n`);
	writeFileSync(answer, 'not an address');
	assert.match(ask('address').stderr, /This server does not know its public address\./);
	spawnSync('rm', [answer]);
	assert.match(ask('address').stderr, /This server does not know its public address\./);
	assert.match(ask('address extra').stderr, /not valid/);
});

/** Cloudflare's DNS records for the stand-in zone, and every call made to it. */
function zone(records) {
	const calls = [];
	let next = records.length;
	const request = async (url, init = {}) => {
		const method = init.method ?? 'GET';
		calls.push(`${method} ${url.replace(CLOUDFLARE_API, '')}`);
		assert.equal(init.headers?.Authorization, 'Bearer dns-token');
		if (method === 'GET') return { ok: true, status: 200, json: async () => ({ success: true, result: records }) };
		if (method === 'DELETE') {
			const id = url.split('/').at(-1);
			records.splice(
				records.findIndex((record) => record.id === id),
				1,
			);
			return { ok: true, status: 200, json: async () => ({ success: true, result: { id } }) };
		}
		const body = JSON.parse(init.body ?? '{}');
		records.push({ id: `r${(next += 1)}`, ...body });
		return { ok: true, status: 200, json: async () => ({ success: true, result: body }) };
	};
	return { records, calls, request };
}
const WEB_2 = '198.51.100.2';
const twoServers = () => [
	{ id: 'r1', name: 'sahatextile.com', content: ADDRESS, proxied: true },
	{ id: 'r2', name: 'sahatextile.com', content: WEB_2, proxied: true },
	{ id: 'r3', name: 'admin.sahatextile.com', content: ADDRESS, proxied: true },
	{ id: 'r4', name: 'admin.sahatextile.com', content: WEB_2, proxied: true },
	{ id: 'r5', name: 'api.sahatextile.com', content: WEB_2, proxied: false },
];
const NAMES = ['sahatextile.com', 'admin.sahatextile.com', 'api.sahatextile.com'];

test('rotate: out removes the server’s address from each name; never the last address; in puts it back as the others are', async () => {
	const z = zone(twoServers());
	const base = {
		zone: 'zone-1',
		token: 'dns-token',
		server: 'web-1',
		address: ADDRESS,
		names: NAMES,
		request: z.request,
	};
	assert.deepEqual(await rotate({ ...base, direction: 'out' }), [
		'sahatextile.com: web-1 taken out; 1 address left.',
		'admin.sahatextile.com: web-1 taken out; 1 address left.',
	]);
	assert.deepEqual(z.calls, [
		'GET /zones/zone-1/dns_records?type=A&per_page=5000',
		'DELETE /zones/zone-1/dns_records/r1',
		'DELETE /zones/zone-1/dns_records/r3',
	]);
	assert.deepEqual(await rotate({ ...base, direction: 'out' }), [
		'web-1 holds none of sahatextile.com, admin.sahatextile.com, api.sahatextile.com: nothing to take out.',
	]);
	assert.deepEqual(await rotate({ ...base, direction: 'in' }), [
		'sahatextile.com: web-1 put back; 2 addresses.',
		'admin.sahatextile.com: web-1 put back; 2 addresses.',
		'api.sahatextile.com: web-1 put back; 2 addresses.',
	]);
	assert.equal(
		z.records.find((record) => record.name === 'api.sahatextile.com' && record.content === ADDRESS)?.proxied,
		false,
	);
	assert.deepEqual(
		await rotate({ ...base, direction: 'in' }),
		NAMES.map((name) => `${name}: web-1 is in already.`),
	);
	// Three servers behind a name: two left after one goes.
	const three = zone([
		...twoServers(),
		{ id: 'r6', name: 'sahatextile.com', content: '198.51.100.3', proxied: true },
	]);
	assert.match((await rotate({ ...base, request: three.request, direction: 'out' }))[0], /2 addresses left\./);
	// The last address of any name: nothing is changed.
	const alone = zone([
		{ id: 'r1', name: 'sahatextile.com', content: ADDRESS, proxied: true },
		{ id: 'r2', name: 'admin.sahatextile.com', content: ADDRESS, proxied: true },
		{ id: 'r3', name: 'admin.sahatextile.com', content: WEB_2, proxied: true },
	]);
	await assert.rejects(rotate({ ...base, request: alone.request, direction: 'out' }), {
		message: 'web-1 holds the last address of sahatextile.com: nothing was changed.',
	});
	assert.deepEqual(alone.calls, ['GET /zones/zone-1/dns_records?type=A&per_page=5000']);
	// A name with no record yet is added proxied.
	const empty = zone([]);
	await rotate({ ...base, names: ['sahatextile.com'], request: empty.request, direction: 'in' });
	assert.equal(empty.records[0].proxied, true);
	// Cloudflare refuses: the step and the status, never the token.
	const refused = async () => ({ ok: false, status: 403, json: async () => ({ success: false }) });
	await assert.rejects(rotate({ ...base, request: refused, direction: 'out' }), {
		message: 'Cloudflare refused the list of A records (403).',
	});
	const garbled = async () => ({ ok: false, status: 502, json: async () => Promise.reject(new Error('not JSON')) });
	await assert.rejects(rotate({ ...base, request: garbled, direction: 'in' }), RotationError);
});

test('rotate-server.mjs: the server’s public names from the layout; every setting checked; prints names only', async () => {
	const deployment = new Map([
		['STOREFRONT_HOST', 'sahatextile.com'],
		['ADMIN_HOST', 'admin.sahatextile.com'],
		['API_HOST', 'api.sahatextile.com'],
	]);
	// In the order of the server's parts (the API, then the shop, then the admin on today's one server).
	assert.deepEqual(serverNames('production', 'saha-textile-production', deployment, ROOT), [
		'api.sahatextile.com',
		'sahatextile.com',
		'admin.sahatextile.com',
	]);
	assert.throws(() => serverNames('production', 'web-9', deployment, ROOT), /has no server web-9/);
	assert.throws(() => serverNames('production', 'saha-textile-production', new Map(), ROOT), /serves no public name/);
	const broken = mkdtempSync(join(tmpdir(), 'rotation-layout-'));
	mkdirSync(join(broken, 'docker/production/layouts'), { recursive: true });
	writeFileSync(join(broken, 'docker/production/layouts/production.yaml'), 'version: 2\n');
	assert.throws(() => serverNames('production', 'x', deployment, broken), /layout file is not valid/);
	const folders = {
		infrastructure: new Map([['CLOUDFLARE_DNS_TOKEN', 'dns-token']]),
		api: new Map([['CLOUDFLARE_ZONE_ID', 'zone-1']]),
		deployment,
	};
	const lines = { out: [], err: [] };
	const z = zone(
		twoServers().map((record) => ({ ...record, content: record.content === ADDRESS ? WEB_2 : ADDRESS })),
	);
	const io = {
		stdout: (line) => lines.out.push(line),
		stderr: (line) => lines.err.push(line),
		env: { SERVER_ADDRESS: WEB_2 },
		read: (_environment, folder) => folders[folder] ?? null,
		request: z.request,
		root: ROOT,
	};
	assert.equal(await main(['production', 'saha-textile-production', 'out'], io), 0, lines.err.join('\n'));
	assert.equal(lines.out.length, 2, 'the shop and the admin; the API name holds only the other address');
	assert.ok(!lines.out.join(' ').includes(WEB_2), 'never the address');
	const refused = async (argv, change = {}) => {
		lines.err.length = 0;
		assert.equal(await main(argv, { ...io, ...change }), 1);
		return lines.err.join('\n');
	};
	assert.match(await refused(['tools', 'x', 'out']), /Usage: rotate-server\.mjs/);
	assert.match(await refused([]), /Usage/);
	assert.match(await refused(['production', 'x', 'up']), /Say out or in\./);
	assert.match(await refused(['production', 'web-1', 'in'], { env: {} }), /web-1 did not say its public address\./);
	assert.match(await refused(['production', 'web-1', 'in'], { read: () => null }), /no CLOUDFLARE_DNS_TOKEN/);
	assert.match(
		await refused(['production', 'web-1', 'in'], {
			read: (_e, f) => (f === 'infrastructure' ? folders.infrastructure : null),
		}),
		/no CLOUDFLARE_ZONE_ID/,
	);
	assert.match(
		await refused(['production', 'saha-textile-production', 'in'], {
			read: (_e, f) => (f === 'deployment' ? null : folders[f]),
		}),
		/serves no public name/,
	);
	await assert.rejects(
		main(['production', 'saha-textile-production', 'in'], {
			...io,
			request: async () => {
				throw new TypeError('offline');
			},
		}),
		TypeError,
	);
	// Run as a command: its lines on standard output and standard error, its exit code.
	const usage = spawnSync('node', [join(ROOT, 'scripts/deploy/rotate-server.mjs')], { encoding: 'utf8' });
	assert.equal(usage.status, 1);
	assert.match(usage.stderr, /^FAILED: Usage: rotate-server\.mjs/);
	const offline = mkdtempSync(join(tmpdir(), 'rotation-command-'));
	writeFileSync(
		join(offline, 'infisical'),
		'#!/bin/sh\necho \'[{"key":"CLOUDFLARE_DNS_TOKEN","value":"t"},{"key":"CLOUDFLARE_ZONE_ID","value":"z"},{"key":"STOREFRONT_HOST","value":"sahatextile.com"}]\'\n',
	);
	chmodSync(join(offline, 'infisical'), 0o755);
	const named = spawnSync(
		'node',
		[
			'--input-type=module',
			'-e',
			`globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true, result: [] }) }); process.argv[1] = ${JSON.stringify(join(ROOT, 'scripts/deploy/rotate-server.mjs'))}; process.argv.push('production', 'saha-textile-production', 'out'); await import(${JSON.stringify(join(ROOT, 'scripts/deploy/rotate-server.mjs'))});`,
		],
		{ encoding: 'utf8', env: { ...process.env, SERVER_ADDRESS: ADDRESS, PATH: `${offline}:${process.env.PATH}` } },
	);
	assert.equal(named.status, 0, named.stderr);
	assert.match(named.stdout, /saha-textile-production holds none of /);
});

/** The steps of a workflow, in order: each step's name and its text (its lines, whitespace squeezed). */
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

for (const [file, title, job, last, script, inputs] of [
	[
		'traffic.yml',
		'Traffic',
		'Traffic on',
		"Change the copy's traffic on its server",
		'bash scripts/deploy/traffic-copy.sh "$TIER" "$SERVER" "$COPY" "$DIRECTION"',
		['environment', 'server', 'copy', 'direction', 'reason', 'request'],
	],
	[
		'rotation.yml',
		'Rotation',
		'Rotation on',
		"Change the server's place in Cloudflare's rotation",
		'bash scripts/deploy/rotate-server.sh "$TIER" "$SERVER" "$DIRECTION"',
		['environment', 'server', 'direction', 'reason', 'request'],
	],
]) {
	test(`${file}: the console’s names, one queue per environment, the environment’s approval, the restart job’s way in`, () => {
		const text = readFileSync(join(ROOT, '.github/workflows', file), 'utf8');
		assert.match(text, new RegExp(`^name: ${title}\\n`));
		const runName =
			/run-name: >-\n((?: {2}.*\n)+)/
				.exec(text)?.[1]
				.replace(/\n {2}/g, ' ')
				.trim() ?? '';
		const words =
			title === 'Traffic'
				? 'Traffic ${{ inputs.environment }} · ${{ inputs.copy }} ${{ inputs.direction }} on ${{ inputs.server }}${{'
				: 'Rotation ${{ inputs.environment }} · ${{ inputs.server }} ${{ inputs.direction }}${{ inputs.request &&';
		assert.ok(runName.startsWith(words.replace(/^ {2}/, '')), runName);
		assert.match(
			runName,
			/format\(' · request \{0\}', inputs\.request\) \|\| '' \}\} · \$\{\{ github\.ref_name \}\}$/,
		);
		assert.doesNotMatch(runName, /reason/);
		for (const input of inputs) assert.match(text, new RegExp(`\\n {6}${input}:\\n`), input);
		assert.match(text, /\n {6}direction:\n(?: {8}.*\n)*? {8}options: \[out, in\]\n/);
		assert.match(text, /\n {6}reason:\n(?: {8}.*\n)*? {8}required: true\n/);
		const group = title.toLowerCase();
		assert.match(
			text,
			new RegExp(
				`\\nconcurrency:\\n {2}group: ${group}-\\$\\{\\{ inputs\\.environment \\}\\}\\n {2}cancel-in-progress: false\\n`,
			),
		);
		assert.match(text, /\n {4}environment: \$\{\{ inputs\.environment \}\}\n/);
		assert.match(text, new RegExp(`\\n {4}name: ${job} \\$\\{\\{ inputs\\.environment \\}\\}\\n`));
		assert.match(text, /\n {6}WHY: \$\{\{ inputs\.reason \}\}\n/);
		assert.equal(text.match(/inputs\.reason/g)?.length, 1);
		const all = steps(text);
		const order = [
			'Checkout',
			'Check the change',
			'Install the Infisical CLI',
			"Sign in to Infisical as this environment's deploy identity",
			'Install cloudflared',
			'Open the way to the server',
			last,
			'Remove the keys from the runner',
		];
		const at = order.map((name) => all.findIndex((step) => step.name === name));
		assert.ok(
			at.every((i) => i >= 0),
			`missing: ${order.filter((_, n) => at[n] < 0).join(', ')}`,
		);
		assert.deepEqual(
			[...at].sort((a, b) => a - b),
			at,
			'in this order',
		);
		assert.ok(all[at[6]].text.includes(script), script);
		assert.match(all[at[1]].text, /#WHY} >= 3 && \$\{#WHY} <= 200/);
		const deploy = readFileSync(join(ROOT, '.github/workflows/deploy.yml'), 'utf8');
		const restart = steps(deploy.slice(deploy.indexOf('\n  restart:\n')));
		for (const name of order.slice(2, 6)) {
			assert.equal(
				all.find((step) => step.name === name)?.text,
				restart.find((step) => step.name === name)?.text,
				name,
			);
		}
	});
}
