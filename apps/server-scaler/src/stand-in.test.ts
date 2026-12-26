import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { scalerTrafficSchema } from '@saha-textile/release-console-contracts/scaler';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EdgeFigures } from './edge.js';
import { diskIo } from './io.js';
import { OpsReader } from './ops.js';
import { Scaler } from './scaler.js';
import { pathsOf } from './settings.js';
import { SystemReader } from './system.js';

/**
 * The whole scaler on a stand-in server (scaler design §6): the decider (this workspace), the host helper
 * (scaler-host.sh), and receive-release.sh, bin/traffic.sh and lib.sh as they ship, with Docker a stand-in that keeps
 * its containers in a file and records every edge reload with the lists it read. The copies' ready addresses are
 * answered in process, so a test can make one fail.
 */
const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docker/production/bin');
const ID = '20261216-140000-0123abcd';

const DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = process.env.STAND_IN;
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
const byId = (id) => state.containers.find((c) => c.id === id || c.id.startsWith(id));
const filter = (key) => { const at = args.findIndex((a, i) => args[i - 1] === '--filter' && a.startsWith(key)); return at < 0 ? null : args[at].slice(key.length); };
if (args[0] === 'compose') {
	const [command, ...rest] = args.slice(args.indexOf('--file') + 2);
	const service = rest.at(-1);
	if (command === 'config') console.log(state.services.join('\\n'));
	else if (command === 'ps') { const ids = state.containers.filter((c) => c.service === service).map((c) => c.id); if (ids.length) console.log(ids.join('\\n')); }
	else if (command === 'exec') {
		const lists = path.join(process.env.SAHA_TEXTILE_ROOT, 'edge/snippets/upstreams');
		const read = fs.readdirSync(lists).filter((name) => !name.includes('backup')).sort()
			.map((name) => fs.readFileSync(path.join(lists, name), 'utf8').split('\\n').slice(1).join('\\n')).join('');
		fs.appendFileSync(path.join(dir, 'reloads.log'), read + '--\\n');
	}
	process.exit(0);
}
if (args[0] === 'ps') {
	const name = filter('name=');
	const service = filter('label=com.docker.compose.service=');
	let list = state.containers;
	if (name) list = list.filter((c) => new RegExp(name).test(c.name));
	if (service) list = list.filter((c) => c.service === service);
	const out = list.map((c) => (args.includes('--quiet') ? c.id : c.name));
	if (out.length) console.log(out.join('\\n'));
	process.exit(0);
}
if (args[0] === 'inspect' && args[2] === '{{json .}}') {
	for (const id of args.slice(3)) {
		const c = byId(id);
		console.log(JSON.stringify({ Id: c.id, Name: '/' + c.name, State: { StartedAt: 't', Running: true },
			Config: { Labels: { 'com.docker.compose.service': c.service, 'com.docker.compose.container-number': String(c.number) } },
			NetworkSettings: { Networks: { 'saha-textile_private': { IPAddress: c.address } } } }));
	}
	process.exit(0);
}
if (args[0] === 'inspect') {
	const c = byId(args.at(-1));
	if (args[2] === '{{.Name}}') console.log('/' + c.name);
	else if (args[2] === '{{.State.Running}}') console.log('true');
	process.exit(0);
}
process.exit(0);
`;

let dir = '';
let root = '';
let failing: Set<string>;
let now = Date.parse('2026-12-16T06:00:00Z');

/** Docker's ids are 64 hex characters: one letter per copy here. */
const container = (service: string, number: number, address: string, letter: string) => ({
	id: letter.repeat(64),
	name: `saha-textile-${service}-${number}`,
	service,
	number,
	address,
});

function server(): { scaler: Scaler; helper: () => string; env: NodeJS.ProcessEnv } {
	dir = mkdtempSync(join(tmpdir(), 'saha-textile-scaler-stand-in-'));
	root = join(dir, 'root');
	const bin = join(dir, 'bin');
	const release = join(root, 'releases', ID);
	mkdirSync(join(release, 'layout'), { recursive: true });
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\nEDGE_PORT=443\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	spawnSync('ln', ['-s', release, join(root, 'current')]);
	mkdirSync(join(root, 'edge', 'templates'), { recursive: true });
	writeFileSync(
		join(root, 'edge', 'templates', 'default.conf.template'),
		'include /etc/nginx/snippets/upstreams/storefront.conf;\n',
	);
	for (const folder of ['requests', 'out', 'host']) mkdirSync(join(root, 'scaler', folder), { recursive: true });
	writeFileSync(join(bin, 'docker'), DOCKER);
	writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n');
	writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
	for (const name of ['docker', 'id', 'sleep']) chmodSync(join(bin, name), 0o755);
	writeFileSync(
		join(dir, 'state.json'),
		JSON.stringify({
			services: ['storefront', 'edge'],
			containers: [
				container('storefront', 1, '10.0.0.1', 'a'),
				container('storefront', 2, '10.0.0.2', 'b'),
				container('edge', 1, '10.0.0.9', 'c'),
			],
		}),
	);
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH ?? ''}`,
		SAHA_TEXTILE_ROOT: root,
		STAND_IN: dir,
		RECEIVE_RELEASE: join(BIN, 'receive-release.sh'),
		CGROUP_ROOT: join(dir, 'cgroup'),
		RECHECK_SECONDS: '0',
	};
	const paths = pathsOf({ SCALER_DIR: join(root, 'scaler'), STATUS_DIR: join(root, 'status') });
	const answer: typeof fetch = async (input) => {
		const url = new URL(String(input));
		return failing.has(url.hostname) ? new Response('draining', { status: 503 }) : new Response('ok');
	};
	const scaler = new Scaler({
		paths,
		io: diskIo,
		fetch: answer,
		now: () => now,
		system: new SystemReader(join(dir, 'proc'), join(dir, 'cgroup')),
		edge: new EdgeFigures(),
		ops: new OpsReader('http://api:4000', undefined, answer, async () => null),
		watch: null,
		edgeStatusUrl: 'http://edge:8090/edge-status',
		log: () => undefined,
	});
	const helper = () => {
		const run = spawnSync('bash', [join(BIN, 'scaler-host.sh'), '--once'], { encoding: 'utf8', env });
		expect(run.status, run.stderr).toBe(0);
		return run.stdout;
	};
	return { scaler, helper, env };
}

const checks = async (scaler: Scaler, times: number) => {
	for (let i = 0; i < times; i++) {
		await scaler.checkTick();
		now += 5_000;
	}
};
const list = () =>
	readFileSync(join(root, 'edge', 'snippets', 'upstreams', 'storefront.conf'), 'utf8')
		.split('\n')
		.slice(1)
		.join('\n');
const out = () =>
	existsSync(join(root, 'status', 'traffic.json'))
		? scalerTrafficSchema.parse(JSON.parse(readFileSync(join(root, 'status', 'traffic.json'), 'utf8'))).copies
		: {};
const state = () => JSON.parse(readFileSync(join(root, 'scaler', 'out', 'state.json'), 'utf8'));

beforeEach(() => {
	failing = new Set();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Each check spawns the host helper and its scripts: a busy machine can take seconds over them.
/** Another change on the server: a process that holds its lock as the scripts take it (bin/lib.sh), until killed. */
async function holdServer(serverRoot: string): Promise<{ kill(): Promise<void> }> {
	const child = spawn(
		'bash',
		['-c', 'source "$1" && hold_server 0 && echo held && exec cat >/dev/null', 'hold', join(BIN, 'lib.sh')],
		{
			env: { ...process.env, SAHA_TEXTILE_ROOT: serverRoot },
			stdio: ['pipe', 'pipe', 'inherit'],
		},
	);
	await once(child.stdout, 'data');
	return {
		async kill() {
			child.kill('SIGKILL');
			await once(child, 'exit');
		},
	};
}

describe('the scaler on a stand-in server', { timeout: 60_000 }, () => {
	it('takes a failing copy out of the edge’s list within three checks, and puts it back after two passing ones', async () => {
		const { scaler, helper } = server();
		helper();
		failing.add('10.0.0.2');
		await checks(scaler, 3);
		expect(helper()).toMatch(/traffic saha-textile-storefront-2 out -> exit 0/);
		expect(out()['saha-textile-storefront-2']).toMatchObject({ by: 'scaler', kind: 'failing' });
		expect(list()).toBe(
			'server saha-textile-storefront-1:4200 resolve max_fails=3 fail_timeout=10s;\nserver saha-textile-storefront-2:4200 resolve down;\n',
		);
		expect(readFileSync(join(dir, 'reloads.log'), 'utf8')).toContain('saha-textile-storefront-2:4200 resolve down');
		failing.clear();
		await checks(scaler, 2);
		expect(helper()).toMatch(/traffic saha-textile-storefront-2 in -> exit 0/);
		expect(out()).toEqual({});
		expect(list()).toBe('server storefront:4200 resolve max_fails=3 fail_timeout=10s;\n');
		await checks(scaler, 1);
		expect(state().copies.map((copy: { traffic: string }) => copy.traffic)).toEqual(['in', 'in']);
	});

	it('leaves a copy a person held out, through its own checks and a deploy’s list, and never the last copy', async () => {
		const { scaler, helper, env } = server();
		helper();
		const held = spawnSync('bash', [join(BIN, 'receive-release.sh')], {
			encoding: 'utf8',
			input: 'traffic saha-textile-storefront-2 out\nowner\nheld for a look\n',
			env,
		});
		expect(held.status, held.stderr).toBe(0);
		await checks(scaler, 3);
		helper();
		expect(out()['saha-textile-storefront-2']).toMatchObject({ by: 'owner', kind: 'held' });
		const deploy = spawnSync(
			'bash',
			['-c', `source "${join(BIN, 'lib.sh')}"\nback_in_traffic "${join(root, 'current')}" storefront`],
			{
				encoding: 'utf8',
				env,
			},
		);
		expect(deploy.status, deploy.stderr).toBe(0);
		expect(list()).toContain('saha-textile-storefront-2:4200 resolve down');
		// The one copy left in traffic fails: it stays in, a crowd must never empty the pool.
		failing.add('10.0.0.1');
		await checks(scaler, 4);
		expect(helper()).toBe('');
		expect(list()).toContain('saha-textile-storefront-1:4200 resolve max_fails=3');
		expect(state().copies[0]).toMatchObject({ name: 'saha-textile-storefront-1', fails: 4, traffic: 'in' });
	});

	it('passes a refusal back to the decider, which warns about it', async () => {
		const { scaler, helper, env } = server();
		helper();
		failing.add('10.0.0.2');
		await checks(scaler, 3);
		// A change holds the server's lock: the request is refused, and asked again once it is free.
		const holder = await holdServer(root);
		helper();
		await checks(scaler, 1);
		expect(state().alerts[0]).toMatchObject({ kind: 'refused', part: 'shop' });
		// While the lock is held the host helper says the server is busy, so nothing more is asked; once free, again.
		expect(JSON.parse(readFileSync(join(root, 'scaler', 'host', 'copies.json'), 'utf8')).busy).toBe(true);
		await holder.kill();
		helper();
		await checks(scaler, 1);
		helper();
		expect(out()['saha-textile-storefront-2']).toMatchObject({ kind: 'failing' });
		expect(env.RECEIVE_RELEASE).toBe(join(BIN, 'receive-release.sh'));
	});
});
