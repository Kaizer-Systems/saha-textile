/**
 * Swaps that never drop a request (droplet brief F-DRAIN, R2-A): bin/lib.sh starts the new copies, waits until they
 * are ready (the API's /health/ready, not only alive), takes the old copies out of the edge's traffic with a graceful
 * reload, stops them within their own grace, then puts the list back by name. The worker is swapped the same way.
 * Docker is a stand-in that keeps its containers in a file.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const LIB = join(ROOT, 'docker/production/bin/lib.sh');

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
const byId = (id) => state.containers.find((c) => c.id === id || c.id.startsWith(id));
const running = (service) => state.containers.filter((c) => c.service === service && c.running);
const add = (service) => {
	state.number[service] = (state.number[service] || 0) + 1;
	const n = state.number[service];
	state.containers.push({ id: service + '0000' + n, name: 'saha-textile-' + service + '-' + n, service, running: true });
};
if (args[0] === 'compose') {
	const [command, ...rest] = args.slice(args.indexOf('--file') + 2);
	const service = rest.at(-1);
	if (command === 'config') console.log(state.services.join('\\n'));
	else if (command === 'ps') { const ids = running(service).map((c) => c.id); if (ids.length) console.log(ids.join('\\n')); }
	else if (command === 'up') {
		const scale = rest[rest.indexOf('--scale') + 1];
		const target = rest.includes('--scale') ? Number(scale.split('=')[1]) : 1;
		while (running(service).length < target) add(service);
		save();
	} else if (command === 'exec') {
		const lists = path.join(process.env.SAHA_TEXTILE_ROOT, 'edge/snippets/upstreams');
		const read = fs.readdirSync(lists).filter((name) => !name.includes('backup')).sort()
			.map((name) => fs.readFileSync(path.join(lists, name), 'utf8').split('\\n').slice(1).join('\\n')).join('');
		fs.appendFileSync(path.join(dir, 'reloads.log'), read + '--\\n');
		if (flag('reload-refused')) process.exit(1);
	}
	process.exit(0);
}
if (args[0] === 'inspect') {
	const c = byId(args.at(-1));
	if (!c) process.exit(1);
	if (args[2] === '{{.Name}}') console.log('/' + c.name);
	else console.log(flag('unhealthy-' + c.name) ? 'unhealthy' : c.service === 'worker' ? 'running' : 'healthy');
	process.exit(0);
}
if (args[0] === 'exec') process.exit(flag('not-ready-' + byId(args[1]).name) ? 1 : 0);
if (args[0] === 'stop') { for (const id of args.slice(1)) byId(id).running = false; save(); }
if (args[0] === 'rm') { const ids = args.slice(1).filter((a) => a !== '--force'); state.containers = state.containers.filter((c) => !ids.includes(c.id)); save(); }
process.exit(0);
`;

/** A server with these services and running copies, its live edge settings reading the lists or not. */
function server({ services = ['api', 'worker', 'storefront', 'admin', 'edge'], copies = {}, lists = true } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'edge-swap-'));
	const root = join(dir, 'root');
	const bin = join(dir, 'bin');
	const release = join(root, 'releases', 'r1');
	mkdirSync(release, { recursive: true });
	mkdirSync(bin);
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\nEDGE_PORT=443\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(join(bin, 'docker'), DOCKER);
	chmodSync(join(bin, 'docker'), 0o755);
	writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
	chmodSync(join(bin, 'sleep'), 0o755);
	const state = { services, containers: [], number: {} };
	for (const [service, count] of Object.entries({ edge: services.includes('edge') ? 1 : 0, ...copies })) {
		for (let n = 1; n <= count; n += 1) {
			state.number[service] = n;
			state.containers.push({
				id: `${service}0000${n}`,
				name: `saha-textile-${service}-${n}`,
				service,
				running: true,
			});
		}
	}
	writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
	if (lists) {
		mkdirSync(join(root, 'edge', 'templates'), { recursive: true });
		writeFileSync(
			join(root, 'edge', 'templates', 'default.conf.template'),
			'include /etc/nginx/snippets/upstreams/api.conf;\n',
		);
	}
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		SAHA_TEXTILE_ROOT: root,
		STAND_IN: dir,
		HEALTH_TIMEOUT: '3',
	};
	const sh = (script) => spawnSync('bash', ['-c', `source "${LIB}"\n${script}`], { encoding: 'utf8', env });
	const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
	const list = (service) => readFileSync(join(root, 'edge', 'snippets', 'upstreams', `${service}.conf`), 'utf8');
	const containers = () => JSON.parse(read('state.json')).containers;
	return { dir, root, release, sh, read, list, containers };
}

test('a swap: the new copies ready first, the old ones out of traffic, stopped within their own grace', () => {
	const s = server({ copies: { api: 2 } });
	const swapped = s.sh(`swap_in "${s.release}" api`);
	assert.equal(swapped.status, 0, swapped.stderr);
	const log = s.read('docker.log');
	assert.match(log, /up --detach --no-deps --no-recreate --scale api=4 api/);
	// Ready means /health/ready answered, inside each new copy.
	assert.match(log, /docker exec api00003 wget -q -O \/dev\/null -T 5 http:\/\/127\.0\.0\.1:4000\/health\/ready/);
	assert.match(log, /docker exec api00004 wget/);
	// The first reload took the old copies out; the second put the list back by name once they had gone.
	const reloads = s.read('reloads.log').split('--\n');
	assert.equal(
		reloads[0],
		[
			'server saha-textile-api-1:4000 resolve down;',
			'server saha-textile-api-2:4000 resolve down;',
			'server saha-textile-api-3:4000 resolve max_fails=3 fail_timeout=10s;',
			'server saha-textile-api-4:4000 resolve max_fails=3 fail_timeout=10s;',
			'',
		].join('\n'),
	);
	assert.equal(reloads[1], 'server api:4000 resolve max_fails=3 fail_timeout=10s;\n');
	assert.match(s.list('api'), /^server api:4000 resolve max_fails=3 fail_timeout=10s;$/m);
	// The old copies stop with no --time: Docker gives each its stop_grace_period.
	assert.match(log, /^docker stop api00001$/m);
	assert.match(log, /^docker stop api00002$/m);
	assert.doesNotMatch(log, /--time/);
	assert.ok(
		log.indexOf('docker stop api00001') > log.indexOf('compose') &&
			log.lastIndexOf('exec -T edge') > log.indexOf('docker stop api00002'),
	);
	assert.deepEqual(
		s.containers().map((c) => c.name),
		['saha-textile-edge-1', 'saha-textile-api-3', 'saha-textile-api-4'],
	);
});

test('the worker is swapped the same way: a new copy takes jobs before the old one finishes and stops', () => {
	const s = server({ services: ['worker', 'edge'], copies: { worker: 1 } });
	const swapped = s.sh(`swap_apps "${s.release}" no-edge`);
	assert.equal(swapped.status, 0, swapped.stderr);
	const log = s.read('docker.log');
	assert.match(log, /--no-recreate --scale worker=2 worker/);
	assert.match(log, /^docker stop worker00001$/m);
	assert.doesNotMatch(log, /force-recreate worker/);
	// Nobody reaches the worker through the edge: no list, no reload.
	assert.equal(s.read('reloads.log'), '');
	assert.deepEqual(
		s.containers().map((c) => c.name),
		['saha-textile-edge-1', 'saha-textile-worker-2'],
	);
});

test('a new copy that never gets ready is removed, and the old ones keep serving untouched', () => {
	const s = server({ copies: { api: 1 } });
	writeFileSync(join(s.dir, 'not-ready-saha-textile-api-2'), '');
	const swapped = s.sh(`swap_in "${s.release}" api || echo refused`);
	assert.equal(swapped.stdout, 'refused\n');
	assert.match(s.read('docker.log'), /docker rm --force api00002/);
	assert.equal(s.read('reloads.log'), '');
	assert.deepEqual(
		s.containers().map((c) => c.name),
		['saha-textile-edge-1', 'saha-textile-api-1'],
	);
	// Unhealthy is refused at once; a first start has nothing to swap.
	writeFileSync(join(s.dir, 'unhealthy-saha-textile-api-3'), '');
	assert.equal(s.sh(`swap_in "${s.release}" api || echo refused`).stdout, 'refused\n');
	const first = server({ copies: {} });
	assert.equal(first.sh(`swap_in "${first.release}" storefront`).status, 0);
	assert.match(first.read('docker.log'), /up --detach --no-deps --wait --wait-timeout 3 storefront/);
});

test('the edge is left alone where it does not front a part, does not run, or does not read the lists yet', () => {
	// Before the first release with the lists is live, a swap writes them but reloads nothing.
	const early = server({ copies: { storefront: 1 }, lists: false });
	assert.equal(early.sh(`swap_in "${early.release}" storefront`).status, 0);
	assert.equal(early.read('reloads.log'), '');
	assert.match(early.list('storefront'), /^server storefront:4200 resolve/m);
	// A server with no edge (an API server of a layout): no lists at all.
	const bare = server({ services: ['api'], copies: { api: 1 }, lists: false });
	assert.equal(bare.sh(`swap_in "${bare.release}" api`).status, 0);
	assert.ok(!existsSync(join(bare.root, 'edge')));
	// The edge's service is there but not running.
	const stopped = server({ copies: { admin: 1 } });
	const state = JSON.parse(stopped.read('state.json'));
	state.containers[0].running = false;
	writeFileSync(join(stopped.dir, 'state.json'), JSON.stringify(state));
	assert.equal(stopped.sh(`swap_in "${stopped.release}" admin`).status, 0);
	assert.equal(stopped.read('reloads.log'), '');
	// A refused reload keeps the edge's list and the swap goes on, with one warning.
	const refused = server({ copies: { api: 2 } });
	writeFileSync(join(refused.dir, 'reload-refused'), '');
	const swapped = refused.sh(`swap_in "${refused.release}" api`);
	assert.equal(swapped.status, 0, swapped.stderr);
	assert.match(swapped.stderr, /WARNING: The edge did not take its new list of copies; it keeps the one it has\./);
	assert.equal(refused.containers().length, 3);
});

test('a restart or a one-copy part: out of traffic only when another copy can take the requests', () => {
	const s = server({ copies: { api: 2, storefront: 1 } });
	assert.equal(s.sh(`take_out_of_traffic "${s.release}" api api00001`).status, 0);
	assert.equal(
		s.read('reloads.log'),
		'server saha-textile-api-1:4000 resolve down;\nserver saha-textile-api-2:4000 resolve max_fails=3 fail_timeout=10s;\n--\n',
	);
	assert.equal(s.sh(`back_in_traffic "${s.release}" api`).status, 0);
	assert.match(s.list('api'), /^server api:4000 resolve/m);
	// The only copy of the shop keeps its traffic: there is nowhere else to send it.
	const before = s.read('reloads.log');
	assert.equal(s.sh(`take_out_of_traffic "${s.release}" storefront storefront00001`).status, 0);
	assert.equal(s.read('reloads.log'), before);
	// A part the edge does not front, and a server with no edge.
	assert.equal(s.sh(`take_out_of_traffic "${s.release}" worker x; back_in_traffic "${s.release}" worker`).status, 0);
	assert.equal(s.read('reloads.log'), before);
	assert.equal(s.sh('edge_port worker; edge_port admin').stdout, '8080');
});

test('sync_edge puts every list back by name and writes the backup copies the layout gives (R3-E d)', () => {
	const s = server({ copies: { api: 2 } });
	mkdirSync(join(s.release, 'nginx'));
	mkdirSync(join(s.release, 'public'));
	for (const name of ['edge.conf.template', 'proxy.conf', 'tls-cloudflare.conf', 'edge-cloudflare.conf'])
		writeFileSync(join(s.release, 'nginx', name), `# ${name}\n`);
	writeFileSync(join(s.release, 'public', 'storefront.config.json'), '{}\n');
	assert.equal(s.sh(`write_upstream api saha-textile-api-2 saha-textile-api-1:down`).status, 0);
	writeFileSync(join(s.root, 'edge', 'snippets', 'upstreams', 'admin-backup.conf'), 'server old:8080 backup;\n');
	mkdirSync(join(s.release, 'layout'), { recursive: true });
	writeFileSync(
		join(s.release, 'layout', 'server.env'),
		'LAYOUT_SERVER=web-1\nEDGE_BACKUPS=api:api.production.internal:4000 storefront:shop.production.internal:4200\n',
	);
	const synced = s.sh(`sync_edge "${s.release}"`);
	assert.equal(synced.status, 0, synced.stderr);
	for (const [service, port] of [
		['storefront', 4200],
		['api', 4000],
		['admin', 8080],
	])
		assert.match(
			s.list(service),
			new RegExp(`^server ${service}:${port} resolve max_fails=3 fail_timeout=10s;$`, 'm'),
		);
	assert.equal(
		readFileSync(join(s.root, 'edge', 'snippets', 'upstreams', 'api-backup.conf'), 'utf8'),
		'server api.production.internal:4000 resolve backup max_fails=3 fail_timeout=10s;\n',
	);
	assert.equal(
		readFileSync(join(s.root, 'edge', 'snippets', 'upstreams', 'storefront-backup.conf'), 'utf8'),
		'server shop.production.internal:4200 resolve backup max_fails=3 fail_timeout=10s;\n',
	);
	assert.equal(
		readFileSync(join(s.root, 'edge', 'snippets', 'upstreams', 'admin-backup.conf'), 'utf8'),
		'',
		'a part on this server only: none',
	);
	// The link gets the same lists, for the other servers' connections to these copies.
	assert.equal(readFileSync(join(s.root, 'link', 'upstreams', 'api.conf'), 'utf8'), s.list('api'));
});
