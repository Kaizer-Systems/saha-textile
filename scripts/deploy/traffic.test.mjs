/**
 * Taking one copy out of traffic and putting it back (scaler design §3; droplet brief Part 6, dialog 1):
 * receive-release.sh's `traffic`, bin/traffic.sh, and status/traffic.json honoured by every list of copies lib.sh
 * writes (a deploy's, a restart's, a scale's), so a copy a person holds out stays out until a person puts it back.
 * Docker is a stand-in that keeps its containers in a file.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const ID = '20261216-130000-0123abcd';

/** The stand-in: containers in state.json; every call logged; each edge reload records the lists it read. */
const DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = process.env.STAND_IN;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'docker.log'), 'docker ' + args.join(' ') + '\\n');
const file = path.join(dir, 'state.json');
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const flag = (name) => fs.existsSync(path.join(dir, name));
const byId = (id) => state.containers.find((c) => c.id === id);
const filter = (key) => { const at = args.findIndex((a, i) => args[i - 1] === '--filter' && a.startsWith(key)); return at < 0 ? null : args[at].slice(key.length); };
if (args[0] === 'compose') {
	const [command, ...rest] = args.slice(args.indexOf('--file') + 2);
	const service = rest.at(-1);
	if (command === 'config') console.log(state.services.join('\\n'));
	else if (command === 'ps') { const ids = state.containers.filter((c) => c.service === service && c.running).map((c) => c.id); if (ids.length) console.log(ids.join('\\n')); }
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
	let list = state.containers.filter((c) => args.includes('--all') || c.running);
	if (name) list = list.filter((c) => new RegExp(name).test(c.name));
	if (service) list = list.filter((c) => c.service === service);
	const out = list.map((c) => (args.includes('--quiet') ? c.id : c.name));
	if (out.length) console.log(out.reverse().join('\\n'));
	process.exit(0);
}
if (args[0] === 'inspect') {
	const c = byId(args.at(-1));
	if (!c) process.exit(1);
	if (args[2] === '{{.Name}}') console.log('/' + c.name);
	else if (args[2] === '{{.State.Running}}') console.log(String(c.running));
	else console.log('healthy');
	process.exit(0);
}
if (args[0] === 'exec') {
	const c = byId(args[1]);
	const url = args.at(-1);
	if (url.includes('/control/')) process.exit(flag('switch-refused') ? 1 : 0);
	process.exit(flag('not-ready-' + c.name) ? 1 : 0);
}
if (args[0] === 'stop') { for (const id of args.slice(1)) byId(id).running = false; save(); }
if (args[0] === 'rm') { const ids = args.slice(1).filter((a) => a !== '--force'); state.containers = state.containers.filter((c) => !ids.includes(c.id)); save(); }
process.exit(0);
`;

/** A server with a live release, these services and running copies. */
function server({ services = ['api', 'worker', 'storefront', 'admin', 'edge'], copies = {} } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'traffic-'));
	const root = join(dir, 'root');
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
		'include /etc/nginx/snippets/upstreams/api.conf;\n',
	);
	writeFileSync(join(bin, 'docker'), DOCKER);
	writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n');
	writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
	for (const name of ['docker', 'id', 'sleep']) chmodSync(join(bin, name), 0o755);
	const state = { services, containers: [] };
	for (const [service, count] of Object.entries({ edge: services.includes('edge') ? 1 : 0, ...copies })) {
		for (let n = 1; n <= count; n += 1) {
			state.containers.push({
				id: `${service}0000${n}`,
				name: `saha-textile-${service}-${n}`,
				service,
				running: true,
			});
		}
	}
	writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		SAHA_TEXTILE_ROOT: root,
		STAND_IN: dir,
		HEALTH_TIMEOUT: '3',
	};
	const receive = (lines) =>
		spawnSync('bash', [join(BIN, 'receive-release.sh')], { encoding: 'utf8', input: `${lines.join('\n')}\n`, env });
	const traffic = (...args) =>
		spawnSync('bash', [join(release, 'bin', 'traffic.sh'), ...args], { encoding: 'utf8', env });
	const sh = (script) =>
		spawnSync('bash', ['-c', `source "${join(BIN, 'lib.sh')}"\n${script}`], { encoding: 'utf8', env });
	const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
	const list = (service) =>
		readFileSync(join(root, 'edge', 'snippets', 'upstreams', `${service}.conf`), 'utf8')
			.split('\n')
			.slice(1)
			.join('\n');
	const held = () => JSON.parse(readFileSync(join(root, 'status', 'traffic.json'), 'utf8')).copies;
	return { dir, root, release, receive, traffic, sh, read, list, held };
}

const UP = (name, port) => `server ${name}:${port} resolve max_fails=3 fail_timeout=10s;\n`;
const DOWN = (name, port) => `server ${name}:${port} resolve down;\n`;

test('a person takes a copy out: it stays out through a deploy’s, a restart’s and the scaler’s lists', () => {
	const s = server({ copies: { api: 2 } });
	const out = s.receive(['traffic saha-textile-api-2 out', 'owner', 'Looking at a slow copy']);
	assert.equal(out.status, 0, out.stderr);
	assert.equal(out.stdout, 'saha-textile-api-2 is out of traffic.\n');
	assert.equal(s.read('reloads.log'), `${UP('saha-textile-api-1', 4000)}${DOWN('saha-textile-api-2', 4000)}--\n`);
	const entry = s.held()['saha-textile-api-2'];
	assert.deepEqual(
		{ ...entry, since: 'x' },
		{ service: 'api', by: 'owner', kind: 'held', reason: 'Looking at a slow copy', since: 'x' },
	);
	assert.equal(
		s.receive(['traffic saha-textile-api-2 out', 'owner', 'again please']).stdout,
		'saha-textile-api-2 is out of traffic already.\n',
	);
	// The other copy is the last one taking traffic.
	assert.equal(
		s.receive(['traffic saha-textile-api-1 out', 'scaler', 'failing its checks']).stderr,
		'FAILED: saha-textile-api-1 is the last api copy taking traffic: it stays in.\n',
	);
	// A deploy's or a restart's list by name keeps it down, one line per copy.
	assert.equal(s.sh('write_upstream api').status, 0);
	assert.equal(s.list('api'), `${UP('saha-textile-api-1', 4000)}${DOWN('saha-textile-api-2', 4000)}`);
	// A list that names copies keeps it down whatever it says.
	assert.equal(s.sh('write_upstream api saha-textile-api-1 saha-textile-api-2').status, 0);
	assert.equal(s.list('api'), `${UP('saha-textile-api-1', 4000)}${DOWN('saha-textile-api-2', 4000)}`);
	// A restart of the copy still in traffic does not take it out: no other copy would answer.
	const before = s.read('reloads.log');
	assert.equal(s.sh(`take_out_of_traffic "${s.release}" api api00001`).status, 0);
	assert.equal(s.read('reloads.log'), before);
	// Other services' lists are untouched by it.
	assert.equal(s.sh('write_upstream storefront').status, 0);
	assert.equal(s.list('storefront'), UP('storefront', 4200));
	// Once the copy is gone (a deploy replaced it), its entry goes and the list names the service again.
	const state = JSON.parse(s.read('state.json'));
	state.containers = state.containers.filter((c) => c.name !== 'saha-textile-api-2');
	writeFileSync(join(s.dir, 'state.json'), JSON.stringify(state));
	assert.equal(s.sh('write_upstream api').status, 0);
	assert.equal(s.list('api'), UP('api', 4000));
	assert.deepEqual(s.held(), {});
});

test('back in: a person’s copy is checked twice first; one that fails stays out, held now by the scaler', () => {
	const s = server({ copies: { storefront: 3 } });
	assert.equal(s.receive(['traffic saha-textile-storefront-3 out', 'owner', 'a closer look']).status, 0);
	writeFileSync(join(s.dir, 'not-ready-saha-textile-storefront-3'), '');
	const failing = s.receive(['traffic saha-textile-storefront-3 in', 'owner', 'done looking']);
	assert.equal(failing.status, 0, failing.stderr);
	assert.equal(
		failing.stdout,
		'saha-textile-storefront-3 fails its checks: it stays out and comes back by itself once healthy.\n',
	);
	assert.deepEqual(
		{ ...s.held()['saha-textile-storefront-3'], since: 'x' },
		{
			service: 'storefront',
			by: 'scaler',
			kind: 'failing',
			reason: 'Put back by owner, but its checks fail: it comes back by itself once healthy.',
			since: 'x',
		},
	);
	assert.match(
		s.read('docker.log'),
		/docker exec storefront00003 wget -q -O \/dev\/null -T 2 http:\/\/127\.0\.0\.1:4200\/health\/ready/,
	);
	rmSync(join(s.dir, 'not-ready-saha-textile-storefront-3'));
	const back = s.receive(['traffic saha-textile-storefront-3 in', 'owner', 'done looking']);
	assert.equal(back.stdout, 'saha-textile-storefront-3 is back in traffic.\n');
	assert.equal(s.list('storefront'), UP('storefront', 4200));
	assert.deepEqual(s.held(), {});
	assert.equal(
		s.receive(['traffic saha-textile-storefront-3 in', 'owner', 'once more']).stdout,
		'saha-textile-storefront-3 is in traffic already.\n',
	);
	// The scaler's own `in` comes after its own passing checks: none here.
	assert.equal(s.receive(['traffic saha-textile-storefront-2 out', 'scaler', 'three failed checks']).status, 0);
	assert.equal(s.held()['saha-textile-storefront-2'].kind, 'failing');
	const calls = s.read('docker.log').split('\n').length;
	assert.equal(
		s.receive(['traffic saha-textile-storefront-2 in', 'scaler', 'two passing checks']).stdout,
		'saha-textile-storefront-2 is back in traffic.\n',
	);
	assert.doesNotMatch(s.read('docker.log').split('\n').slice(calls).join('\n'), /4200\/health\/ready/);
});

test('the worker stops taking jobs on its own switch, and takes them again', () => {
	const s = server({ copies: { worker: 2 } });
	assert.equal(
		s.receive(['traffic saha-textile-worker-2 out', 'owner', 'a stuck encode']).stdout,
		'saha-textile-worker-2 is out of traffic.\n',
	);
	assert.match(
		s.read('docker.log'),
		/docker exec worker00002 wget -q -O \/dev\/null -T 5 --post-data= http:\/\/127\.0\.0\.1:4001\/control\/hold/,
	);
	assert.equal(s.read('reloads.log'), '');
	assert.equal(
		s.receive(['traffic saha-textile-worker-2 in', 'owner', 'all clear']).stdout,
		'saha-textile-worker-2 is back in traffic.\n',
	);
	assert.match(
		s.read('docker.log'),
		/http:\/\/127\.0\.0\.1:4001\/health\/ready[\s\S]*http:\/\/127\.0\.0\.1:4001\/control\/resume/,
	);
	writeFileSync(join(s.dir, 'switch-refused'), '');
	assert.match(
		s.receive(['traffic saha-textile-worker-1 out', 'owner', 'a stuck encode']).stdout,
		/^The worker did not answer its hold:/,
	);
	assert.match(
		s.receive(['traffic saha-textile-worker-1 in', 'scaler', 'healthy again']).stdout,
		/^The worker did not answer its resume:/,
	);
	// An admin copy on a server whose edge does not run: marked, nothing to reload.
	const bare = server({ services: ['admin'], copies: { admin: 2 } });
	assert.equal(
		bare.receive(['traffic saha-textile-admin-1 out', 'owner', 'a look']).stdout,
		'saha-textile-admin-1 is out of traffic.\n',
	);
	assert.equal(
		bare.receive(['traffic saha-textile-admin-1 in', 'scaler', 'healthy']).stdout,
		'saha-textile-admin-1 is back in traffic.\n',
	);
	assert.equal(bare.read('reloads.log'), '');
});

test('the request is checked on the server, and never runs while something else changes it', () => {
	const s = server({ services: ['api', 'storefront', 'edge'], copies: { api: 2 } });
	const refusals = [
		[['traffic Api-2 out', 'owner', 'why not'], 'Name the copy as Docker names it, such as saha-textile-api-2.'],
		[['traffic saha-textile-api-2 off', 'owner', 'why not'], 'Say out or in.'],
		[['traffic saha-textile-api-2 out'], 'Say who asks for the change.'],
		[['traffic saha-textile-api-2 out', 'owner'], 'Say why.'],
		[['traffic saha-textile-api-2 out', 'no one', 'why not'], 'Who asks is a GitHub login or the scaler.'],
		[['traffic saha-textile-api-2 out', 'owner', 'no'], 'Why is one line of 3 to 200 characters.'],
	];
	for (const [lines, words] of refusals) assert.equal(s.receive(lines).stderr, `FAILED: ${words}\n`, lines.join('|'));
	writeFileSync(join(s.root, 'deploying'), `${ID}\n`);
	assert.match(
		s.receive(['traffic saha-textile-api-2 out', 'owner', 'why not']).stderr,
		/A release is being deployed to this server: take a copy out of traffic once it is live/,
	);
	rmSync(join(s.root, 'deploying'));
	mkdirSync(join(s.root, 'change.lock'));
	writeFileSync(join(s.root, 'change.lock', 'pid'), `${process.pid}\n`);
	assert.match(
		s.receive(['traffic saha-textile-api-2 out', 'owner', 'why not']).stderr,
		/another change is running on this server: take a copy out of traffic once it has finished/,
	);
	rmSync(join(s.root, 'change.lock'), { recursive: true });
	// bin/traffic.sh's own refusals.
	const refused = (...args) => s.traffic(...args).stderr;
	assert.match(refused('api-2', 'out', s.release, 'owner', 'why'), /Name the copy as Docker names it/);
	assert.match(refused('saha-textile-api-2', 'sideways', s.release, 'owner', 'why'), /Say out or in/);
	assert.match(refused('saha-textile-api-2', 'out', s.release, '', 'why'), /Say who asks for the change and why/);
	assert.match(refused('saha-textile-edge-1', 'out', s.release, 'owner', 'why'), /edge copies do not leave traffic/);
	assert.match(
		refused('saha-textile-worker-1', 'out', s.release, 'owner', 'why'),
		/worker does not run on this server/,
	);
	assert.match(refused('saha-textile-api-7', 'out', s.release, 'owner', 'why'), /No saha-textile-api-7 here/);
	const state = JSON.parse(s.read('state.json'));
	state.containers.find((c) => c.name === 'saha-textile-api-1').running = false;
	writeFileSync(join(s.dir, 'state.json'), JSON.stringify(state));
	assert.match(refused('saha-textile-api-1', 'out', s.release, 'owner', 'why'), /saha-textile-api-1 is not running/);
	// A release from before traffic changes, and a server with nothing live.
	rmSync(join(s.release, 'bin', 'traffic.sh'));
	assert.match(
		s.receive(['traffic saha-textile-api-2 out', 'owner', 'why not']).stderr,
		/The live release cannot take a copy out of traffic yet: deploy first/,
	);
	rmSync(join(s.root, 'current'));
	assert.match(s.receive(['traffic saha-textile-api-2 out', 'owner', 'why not']).stderr, /Nothing runs here/);
});

test('status/traffic.json: entries of containers that are gone, and a file that is not JSON, are dropped', () => {
	const s = server({ copies: { api: 2 } });
	mkdirSync(join(s.root, 'status'));
	writeFileSync(join(s.root, 'status', 'traffic.json'), 'not json');
	assert.equal(s.sh('traffic_held').stdout, '');
	assert.deepEqual(s.held(), {});
	writeFileSync(
		join(s.root, 'status', 'traffic.json'),
		JSON.stringify({
			copies: { 'saha-textile-api-9': { service: 'api' }, 'saha-textile-api-1': { service: 'api' }, odd: 3 },
		}),
	);
	assert.equal(s.sh('traffic_held').stdout, 'saha-textile-api-1 api\n');
	assert.deepEqual(Object.keys(s.held()), ['saha-textile-api-1']);
	// Nothing changes, nothing is written again.
	assert.equal(s.sh('traffic_held').stdout, 'saha-textile-api-1 api\n');
	assert.equal(s.sh('traffic_forget saha-textile-api-1; traffic_held').stdout, '');
	writeFileSync(join(s.root, 'status', 'traffic.json'), JSON.stringify({ copies: [] }));
	assert.equal(s.sh('traffic_held').stdout, '');
	assert.equal(
		s.sh('traffic_record saha-textile-api-2 api owner held "a look"; traffic_held').stdout,
		'saha-textile-api-2 api\n',
	);
	rmSync(join(s.root, 'status', 'traffic.json'));
	assert.equal(s.sh('traffic_forget saha-textile-api-2').status, 0);
	writeFileSync(join(s.root, 'status', 'traffic.json'), '[]');
	assert.equal(
		s.sh('traffic_record saha-textile-api-2 api owner held "a look"; traffic_held').stdout,
		'saha-textile-api-2 api\n',
	);
	// A service with no ready address is never ready.
	assert.equal(s.sh('copy_ready api00001 edge || echo no').stdout, 'no\n');
});
