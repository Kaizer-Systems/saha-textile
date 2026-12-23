/**
 * Scaling a part without a deploy (droplet brief SC4): receive-release.sh's `scale`, under the server's lock and only
 * when nothing else changes the server; bin/scale.sh's room check, its start and stop of copies through the edge, the
 * record in status/scale.json; and a deploy that keeps the recorded count, never fewer than the layout's own
 * (lib.sh swap_target). Docker is a stand-in that keeps its containers in a file; /proc is a folder of the test's own.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const ID = '20261216-120000-0123abcd';
const MB = 1024 * 1024;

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
const running = (service) => state.containers.filter((c) => c.service === service && c.running);
if (args[0] === 'compose') {
	const [command, ...rest] = args.slice(args.indexOf('--file') + 2);
	const service = rest.at(-1);
	if (command === 'config') console.log(state.services.join('\\n'));
	else if (command === 'ps') { const ids = running(service).map((c) => c.id); if (ids.length) console.log(ids.join('\\n')); }
	else if (command === 'up') {
		const target = Number(rest[rest.indexOf('--scale') + 1].split('=')[1]);
		while (running(service).length < target) {
			state.number[service] = (state.number[service] || 0) + 1;
			const n = state.number[service];
			state.containers.push({ id: service + '0000' + n, name: 'saha-textile-' + service + '-' + n, service, running: true, number: n, memory: state.memory[service] || 0 });
		}
		save();
	} else if (command === 'exec') {
		const lists = path.join(process.env.SAHA_TEXTILE_ROOT, 'edge/snippets/upstreams');
		const read = fs.readdirSync(lists).filter((name) => !name.includes('backup')).sort()
			.map((name) => fs.readFileSync(path.join(lists, name), 'utf8').split('\\n').slice(1).join('\\n')).join('');
		fs.appendFileSync(path.join(dir, 'reloads.log'), read + '--\\n');
	}
	process.exit(0);
}
if (args[0] === 'inspect') {
	const c = byId(args.at(-1));
	if (!c) process.exit(1);
	const format = args[2];
	if (format === '{{.Name}}') console.log('/' + c.name);
	else if (format === '{{.HostConfig.Memory}}') console.log(c.memory);
	else if (format.includes('container-number')) console.log(c.number);
	else console.log(flag('unhealthy-' + c.name) ? 'unhealthy' : 'healthy');
	process.exit(0);
}
if (args[0] === 'exec') process.exit(flag('not-ready-' + byId(args[1]).name) ? 1 : 0);
if (args[0] === 'stop') { for (const id of args.slice(1)) byId(id).running = false; save(); }
if (args[0] === 'rm') { const ids = args.slice(1).filter((a) => a !== '--force'); state.containers = state.containers.filter((c) => !ids.includes(c.id)); save(); }
process.exit(0);
`;

/**
 * A server with a live release: these services, these running copies, each part's memory ceiling, /proc saying this
 * many idle cores (of 4) and this much free memory.
 */
function server({
	services = ['api', 'worker', 'storefront', 'admin', 'edge'],
	copies = {},
	idle = 3.2,
	freeMb = 3200,
} = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'scale-'));
	const root = join(dir, 'root');
	const bin = join(dir, 'bin');
	const release = join(root, 'releases', ID);
	mkdirSync(join(release, 'layout'), { recursive: true });
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\nEDGE_PORT=443\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(
		join(release, 'layout', 'scaling.env'),
		'SCALE_IDLE_CORES=1\nSCALE_SPARE_MB=300\nSTANDING_STOREFRONT=2\nSTANDING_API=2\nSTANDING_ADMIN=1\nSTANDING_WORKER=1\n',
	);
	spawnSync('ln', ['-s', release, join(root, 'current')]);
	// The live edge reads the lists of copies, so a change reloads it.
	mkdirSync(join(root, 'edge', 'templates'), { recursive: true });
	writeFileSync(
		join(root, 'edge', 'templates', 'default.conf.template'),
		'include /etc/nginx/snippets/upstreams/api.conf;\n',
	);
	writeFileSync(join(bin, 'docker'), DOCKER);
	writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n');
	writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
	for (const name of ['docker', 'id', 'sleep']) chmodSync(join(bin, name), 0o755);
	const proc = join(dir, 'proc');
	mkdirSync(proc);
	const busy = Math.round((4 - idle) * 2500);
	writeFileSync(
		join(proc, 'stat'),
		`cpu  ${busy} 0 0 ${10_000 - busy} 0 0 0 0 0 0\ncpu0 1 0 0 1 0 0 0 0 0 0\ncpu1 1 0 0 1 0 0 0 0 0 0\ncpu2 1 0 0 1 0 0 0 0 0 0\ncpu3 1 0 0 1 0 0 0 0 0 0\nintr 0\n`,
	);
	writeFileSync(join(proc, 'meminfo'), `MemTotal:  8000000 kB\nMemAvailable: ${freeMb * 1024} kB\n`);
	const memory = { storefront: 640 * MB, api: 512 * MB, admin: 64 * MB, worker: 1024 * MB };
	const state = { services, containers: [], number: {}, memory };
	for (const [service, count] of Object.entries({ edge: services.includes('edge') ? 1 : 0, ...copies })) {
		for (let n = 1; n <= count; n += 1) {
			state.number[service] = n;
			state.containers.push({
				id: `${service}0000${n}`,
				name: `saha-textile-${service}-${n}`,
				service,
				running: true,
				number: n,
				memory: memory[service] ?? 0,
			});
		}
	}
	writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		SAHA_TEXTILE_ROOT: root,
		STAND_IN: dir,
		PROC_ROOT: proc,
		CPU_SAMPLE_SECONDS: '0',
		HEALTH_TIMEOUT: '3',
	};
	const receive = (lines) =>
		spawnSync('bash', [join(BIN, 'receive-release.sh')], { encoding: 'utf8', input: `${lines.join('\n')}\n`, env });
	const scale = (...args) =>
		spawnSync('bash', [join(release, 'bin', 'scale.sh'), ...args], { encoding: 'utf8', env });
	const sh = (script) =>
		spawnSync('bash', ['-c', `source "${join(BIN, 'lib.sh')}"\n${script}`], { encoding: 'utf8', env });
	const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
	const running = (service) =>
		JSON.parse(read('state.json'))
			.containers.filter((c) => c.service === service && c.running)
			.map((c) => c.name);
	const status = () => JSON.parse(readFileSync(join(root, 'status', 'scale.json'), 'utf8'));
	return { dir, root, release, receive, scale, sh, read, running, status };
}

test('scale up: the room first, then the new copy beside the others, ready, and the change recorded', () => {
	const s = server({ copies: { storefront: 2 } });
	const up = s.receive(['scale shop 3', 'owner', 'Sale evening, shop pages slow', '']);
	assert.equal(up.status, 0, up.stderr);
	assert.equal(
		up.stdout,
		'Room: 3.2 idle cores and 3200 MB free; 1 more shop copy needs 1 and 940 MB.\nStarting 1 more shop copy\nshop: 2 → 3 copies.\n',
	);
	assert.match(s.read('docker.log'), /up --detach --no-deps --no-recreate --scale storefront=3 storefront/);
	// The shop is ready when its own /health/ready answers inside the new copy.
	assert.match(
		s.read('docker.log'),
		/docker exec storefront00003 wget -q -O \/dev\/null -T 5 http:\/\/127\.0\.0\.1:4200\/health\/ready/,
	);
	assert.deepEqual(s.running('storefront'), [
		'saha-textile-storefront-1',
		'saha-textile-storefront-2',
		'saha-textile-storefront-3',
	]);
	// The edge's list names the service again, so the new copy takes visitors.
	assert.equal(s.read('reloads.log'), 'server storefront:4200 resolve max_fails=3 fail_timeout=10s;\n--\n');
	const status = s.status();
	assert.deepEqual(
		{ ...status.services.storefront, at: 'x' },
		{
			part: 'shop',
			copies: 3,
			from: 2,
			standing: 2,
			by: 'owner',
			why: 'Sale evening, shop pages slow',
			request: null,
			at: 'x',
		},
	);
	assert.match(status.services.storefront.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
	assert.equal(status.history.length, 1);
	// Two copies more at once, with the console's request.
	const api = s.receive(['scale api 4', 'owner', 'two more', 'abcdef012345']);
	assert.equal(api.status, 1, 'no API copy runs here');
	assert.match(api.stderr, /No api copy runs here: restart it first\./);
	const more = server({ copies: { api: 2 } });
	const two = more.receive(['scale api 4', 'owner', 'two more', 'abcdef012345']);
	assert.equal(two.status, 0, two.stderr);
	assert.match(two.stdout, /2 more api copies need 2 and 1624 MB\.\nStarting 2 more api copies\n/);
	// The API is ready when /health/ready answers inside each new copy.
	assert.match(
		more.read('docker.log'),
		/docker exec api00003 wget -q -O \/dev\/null -T 5 http:\/\/127\.0\.0\.1:4000\/health\/ready/,
	);
	assert.equal(more.status().services.api.request, 'abcdef012345');
	assert.equal(more.status().history.at(-1).service, 'api');
});

test('scale up is refused without room, with the figures; a copy that never gets ready is removed again', () => {
	const tight = server({ copies: { storefront: 2 }, freeMb: 800 });
	const refused = tight.receive(['scale shop 3', 'owner', 'more please', '']);
	assert.equal(refused.status, 1);
	assert.equal(
		refused.stderr,
		"FAILED: Not enough room for 1 more shop copy: 3.2 idle cores of 1 needed, 800 MB free of 940 MB needed (each copy's ceiling 640 MB plus 300 MB). Resize the server or scale another part down.\n",
	);
	assert.deepEqual(tight.running('storefront').length, 2);
	assert.ok(!existsSync(join(tight.root, 'status', 'scale.json')));
	const busy = server({ copies: { storefront: 2 }, idle: 0.4 });
	assert.match(
		busy.receive(['scale shop 4', 'owner', 'more please', '']).stderr,
		/2 more shop copies: 0\.4 idle cores of 2 needed/,
	);
	const sick = server({ copies: { api: 2 } });
	writeFileSync(join(sick.dir, 'not-ready-saha-textile-api-3'), '');
	const failed = sick.receive(['scale api 3', 'owner', 'more please', '']);
	assert.equal(failed.status, 1);
	assert.match(
		failed.stderr,
		/A new api copy did not get ready within 3 seconds: the new copies were removed and 2 keep serving\./,
	);
	assert.match(sick.read('docker.log'), /docker rm --force api00003/);
	assert.deepEqual(sick.running('api'), ['saha-textile-api-1', 'saha-textile-api-2']);
	// /proc that cannot be read.
	const blind = server({ copies: { storefront: 2 } });
	rmSync(join(blind.dir, 'proc', 'meminfo'));
	assert.match(
		blind.receive(['scale shop 3', 'owner', 'more please', '']).stderr,
		/The server's CPU and memory could not be read\./,
	);
});

test('scale down: the highest-numbered copies leave the edge’s traffic, then stop within their own grace', () => {
	const s = server({ copies: { api: 3 } });
	const down = s.receive(['scale api 1', 'owner', 'quiet night', '']);
	assert.equal(down.status, 0, down.stderr);
	assert.equal(down.stdout, 'Stopping 2 api copies once the edge stops sending them visitors\napi: 3 → 1 copies.\n');
	const [out, back] = s.read('reloads.log').split('--\n');
	assert.equal(
		out,
		'server saha-textile-api-1:4000 resolve max_fails=3 fail_timeout=10s;\nserver saha-textile-api-2:4000 resolve down;\nserver saha-textile-api-3:4000 resolve down;\n',
	);
	assert.equal(back, 'server api:4000 resolve max_fails=3 fail_timeout=10s;\n');
	const log = s.read('docker.log');
	assert.match(log, /^docker stop api00003$/m);
	assert.match(log, /^docker stop api00002$/m);
	assert.doesNotMatch(log, /--time/);
	assert.deepEqual(s.running('api'), ['saha-textile-api-1']);
	assert.deepEqual([s.status().services.api.copies, s.status().services.api.from], [1, 3]);
	// One copy down: the word is "copy".
	const one = server({ copies: { worker: 2 } });
	assert.match(one.receive(['scale worker 1', 'owner', 'quiet night', '']).stdout, /^Stopping 1 worker copy /);
	// Nothing to do.
	const same = server({ copies: { storefront: 2 } });
	assert.equal(
		same.receive(['scale shop 2', 'owner', 'just checking', '']).stdout,
		'shop already runs 2 copies: no change.\n',
	);
	assert.ok(!existsSync(join(same.root, 'status', 'scale.json')));
	const single = server({ copies: { admin: 1 } });
	assert.equal(
		single.scale('admin', '1', single.release, 'owner', 'check').stdout,
		'admin already runs 1 copy: no change.\n',
	);
	// A record a later step cannot read is replaced whole.
	mkdirSync(join(s.root, 'status'), { recursive: true });
	writeFileSync(join(s.root, 'status', 'scale.json'), '{not json');
	assert.equal(s.receive(['scale api 2', 'owner', 'back up', '']).status, 0);
	assert.equal(s.status().history.length, 1);
});

test('the request is checked on the server, and a scale never runs while something else changes it', () => {
	const s = server({ copies: { storefront: 2 } });
	const refusals = [
		[['scale Shop 3', 'owner', 'why not', ''], 'Name a part that runs in copies: shop, api, admin or worker.'],
		[['scale shop 5', 'owner', 'why not', ''], 'Copies are a whole number from 1 to 4.'],
		[['scale shop 3'], 'Say who asks for the change.'],
		[['scale shop 3', 'owner'], 'Say why.'],
		[['scale shop 3', 'not a login', 'why not', ''], 'Who asks is a GitHub login or the scaler.'],
		[['scale shop 3', 'owner', 'no', ''], 'Why is one line of 3 to 200 characters.'],
		[['scale shop 3', 'owner', 'tab\there', ''], 'Why is one line of 3 to 200 characters.'],
		[['scale shop 3', 'owner', 'x'.repeat(201), ''], 'Why is one line of 3 to 200 characters.'],
		[['scale shop 3', 'owner', 'why not', 'zz'], "The request is the Release Console's own 12-character id."],
	];
	for (const [lines, words] of refusals) assert.equal(s.receive(lines).stderr, `FAILED: ${words}\n`, lines.join('|'));
	// A bot's login is a login too; and a request line may be left off.
	assert.equal(s.receive(['scale shop 2', 'saha-textile-scaler[bot]', 'checking']).status, 0);
	// Being deployed, or another change holding the lock.
	writeFileSync(join(s.root, 'deploying'), `${ID}\n`);
	assert.match(
		s.receive(['scale shop 3', 'owner', 'why not', '']).stderr,
		/A release is being deployed to this server: scale once it is live/,
	);
	rmSync(join(s.root, 'deploying'));
	mkdirSync(join(s.root, 'change.lock'));
	writeFileSync(join(s.root, 'change.lock', 'pid'), `${process.pid}\n`);
	assert.match(
		s.receive(['scale shop 3', 'owner', 'why not', '']).stderr,
		/A deploy, a move, a restart or another change is running on this server: scale once it has finished/,
	);
	rmSync(join(s.root, 'change.lock'), { recursive: true });
	// A release from before scaling, and a server with nothing live.
	rmSync(join(s.release, 'bin', 'scale.sh'));
	assert.match(
		s.receive(['scale shop 3', 'owner', 'why not', '']).stderr,
		/The live release cannot scale yet: deploy first/,
	);
	rmSync(join(s.root, 'current'));
	assert.match(s.receive(['scale shop 3', 'owner', 'why not', '']).stderr, /Nothing runs here/);
});

test('bin/scale.sh: only the parts that run in copies here, from a release that knows its counts', () => {
	const s = server({ services: ['api', 'storefront', 'edge'], copies: { storefront: 2 } });
	const refused = (args) => s.scale(...args).stderr;
	assert.match(
		refused(['mongo', '3', s.release, 'owner', 'why']),
		/mongo's copies each run on a server of their own/,
	);
	assert.match(refused(['console', '2', s.release, 'owner', 'why']), /console runs one copy/);
	assert.match(refused(['cdn', '2', s.release, 'owner', 'why']), /Name a part that runs in copies/);
	assert.match(refused(['shop', 'x', s.release, 'owner', 'why']), /Copies are a whole number from 1 to 4/);
	assert.match(refused(['shop', '3', s.release, '', 'why']), /Say who asks for the change and why/);
	assert.match(refused(['admin', '2', s.release, 'owner', 'why']), /admin does not run on this server/);
	rmSync(join(s.release, 'layout', 'scaling.env'));
	assert.match(refused(['shop', '3', s.release, 'owner', 'why']), /The live release cannot scale yet: deploy first/);
});

test('a deploy keeps the recorded count, never fewer than the layout’s own', () => {
	const s = server({ copies: { storefront: 2, api: 2, worker: 1 } });
	const target = (service, running) => s.sh(`swap_target "${s.release}" ${service} ${running}`).stdout;
	// No record: the count running now, or the layout's own when higher.
	assert.equal(target('storefront', 2), '2');
	assert.equal(target('storefront', 1), '2');
	assert.equal(target('storefront', 3), '3');
	// A service no layout counts keeps what runs, and a first start of one has no count to give.
	assert.equal(target('portal', 1), '1');
	assert.equal(target('portal', 0), '');
	// A record wins over what runs, but never goes below the layout's own.
	mkdirSync(join(s.root, 'status'));
	writeFileSync(
		join(s.root, 'status', 'scale.json'),
		JSON.stringify({ services: { storefront: { copies: 3 }, api: { copies: 1 }, worker: { copies: 9 } } }),
	);
	assert.equal(target('storefront', 2), '3');
	assert.equal(target('api', 2), '2');
	// A count no scale could have written is ignored.
	assert.equal(target('worker', 1), '1');
	// The swap starts that many new copies beside the old ones.
	assert.equal(s.sh(`swap_in "${s.release}" storefront`).status, 0);
	assert.match(s.read('docker.log'), /--no-recreate --scale storefront=5 storefront/);
	assert.equal(s.running('storefront').length, 3);
	// A first start runs the count too.
	const fresh = server({ copies: {} });
	assert.equal(fresh.sh(`swap_in "${fresh.release}" api`).status, 0);
	assert.match(fresh.read('docker.log'), /up --detach --no-deps --wait --wait-timeout 3 --scale api=2 api/);
	// A record that is not JSON reads as none.
	writeFileSync(join(s.root, 'status', 'scale.json'), 'nonsense');
	assert.equal(target('storefront', 2), '2');
	// A release from before layout/scaling.env: what runs.
	rmSync(join(s.release, 'layout', 'scaling.env'));
	assert.equal(target('storefront', 1), '1');
});
