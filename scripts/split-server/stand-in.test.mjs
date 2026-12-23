import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	EDGE,
	LAN,
	PUBLIC,
	REGISTRY,
	SERVER_IMAGE,
	SERVER_CPUS,
	SERVER_MEMORY,
	inServer,
	joinLanArgs,
	lanArgs,
	leaveLanArgs,
	mirrorArgs,
	mirrorLanArgs,
	publicArgs,
	registryArgs,
	registryLanArgs,
	serverArgs,
	serverCpuset,
	serverOfMember,
	standIns,
	waveArgs,
	waveOrder,
	writePrivateFolder,
} from './stand-in.mjs';

const [a, b, c] = standIns(['split-a', 'split-b', 'split-c']);

test('each layout server becomes a stand-in with its own container, address, edge port and Docker volume', () => {
	assert.deepEqual(a, {
		name: 'split-a',
		index: 0,
		container: 'saha-textile-split-a',
		address: '10.77.0.11',
		edgePort: 9451,
		volume: 'saha-textile-split-a-docker',
	});
	assert.equal(c.address, '10.77.0.13');
	assert.equal(c.edgePort, 9453);
	assert.equal(standIns(['db-one'])[0].container, 'saha-textile-split-db-one');
});

test('a layout with no server, too many, or a name a layout would refuse is refused', () => {
	assert.throws(() => standIns([]), /names no server/);
	assert.throws(() => standIns(Array.from({ length: 201 }, (_, index) => `s${index}`)), /at most 200/);
	assert.throws(() => standIns(['Split_A']), /not a server name/);
});

test('the network, the registry and each server are started with fixed names and loopback-only ports', () => {
	assert.deepEqual(lanArgs(), ['network', 'create', '--internal', '--subnet', LAN.subnet, LAN.name]);
	assert.deepEqual(publicArgs(), ['network', 'create', '--subnet', '10.78.0.0/24', PUBLIC.name]);
	assert.ok(registryArgs().includes(`127.0.0.1:${REGISTRY.hostPort}:${REGISTRY.port}`));
	assert.deepEqual(registryLanArgs(), [
		'network',
		'connect',
		'--alias',
		REGISTRY.alias,
		LAN.name,
		REGISTRY.container,
	]);
	const args = serverArgs(b);
	assert.ok(args.includes('--privileged'));
	assert.equal(args[args.indexOf('--restart') + 1], 'on-failure:5');
	assert.equal(args[args.indexOf('--tmpfs') + 1], '/run');
	assert.equal(args[args.indexOf('--memory') + 1], SERVER_MEMORY);
	assert.equal(args[args.indexOf('--memory-swap') + 1], SERVER_MEMORY);
	assert.equal(args[args.indexOf('--network') + 1], 'saha-textile-split-public');
	assert.ok(args.includes(`127.0.0.1:9452:${EDGE.port}`));
	assert.ok(args.includes('saha-textile-split-b-docker:/var/lib/docker'));
	assert.equal(args.at(-3), SERVER_IMAGE);
	assert.equal(args.at(-2), `--insecure-registry=${REGISTRY.alias}:${REGISTRY.port}`);
	assert.equal(args.at(-1), '--registry-mirror=http://mirror.split.test:5000');
	assert.ok(mirrorArgs().includes('REGISTRY_PROXY_REMOTEURL=https://registry-1.docker.io'));
	assert.deepEqual(mirrorLanArgs(), [
		'network',
		'connect',
		'--alias',
		'mirror.split.test',
		LAN.name,
		'saha-textile-split-mirror',
	]);
});

test('a server joins the network at its own address and is cut off by name', () => {
	assert.deepEqual(joinLanArgs(a), ['network', 'connect', '--ip', '10.77.0.11', LAN.name, 'saha-textile-split-a']);
	assert.deepEqual(leaveLanArgs(a), ['network', 'disconnect', '--force', LAN.name, 'saha-textile-split-a']);
});

test('commands run inside a server, with standard input or in the background when asked', () => {
	assert.deepEqual(inServer(a, ['docker', 'ps']), ['exec', 'saha-textile-split-a', 'docker', 'ps']);
	assert.deepEqual(inServer(a, ['sh'], { input: true }), ['exec', '--interactive', 'saha-textile-split-a', 'sh']);
	assert.deepEqual(inServer(a, ['sh'], { detach: true }), ['exec', '--detach', 'saha-textile-split-a', 'sh']);
});

test('a wave runs the release folder own deploy-wave.sh with the server root, and only the waves the run sends', () => {
	assert.deepEqual(waveArgs(a, '20261219-000000-abcdef01', 'data'), [
		'exec',
		'saha-textile-split-a',
		'env',
		'SAHA_TEXTILE_ROOT=/opt/saha-textile',
		'bash',
		'/opt/saha-textile/releases/20261219-000000-abcdef01/bin/deploy-wave.sh',
		'data',
		'/opt/saha-textile/releases/20261219-000000-abcdef01',
	]);
	assert.throws(() => waveArgs(a, 'x', 'undo'), /not a wave the run sends/);
});

test('the waves follow waves.txt in order, leave retirements out, and end with every server going live', () => {
	assert.deepEqual(waveOrder('data split-a\nsteps split-a\n\nretire old-1\napps split-b\n', ['split-a', 'split-b']), [
		['data', 'split-a'],
		['steps', 'split-a'],
		['apps', 'split-b'],
		['live', 'split-a'],
		['live', 'split-b'],
	]);
	assert.throws(() => waveOrder('data\n', []), /no server: data/);
});

test('the stand-in Infisical folder holds each private address, the authority and names-only facts, 0600', () => {
	const dir = mkdtempSync(join(tmpdir(), 'split-private-'));
	try {
		writePrivateFolder(join(dir, 'private'), [a, b], { cert: 'CERT', key: 'KEY' });
		const values = JSON.parse(readFileSync(join(dir, 'private', 'servers.json'), 'utf8'));
		assert.deepEqual(values, {
			servers: { 'split-a': { PRIVATE_IP: '10.77.0.11' }, 'split-b': { PRIVATE_IP: '10.77.0.12' } },
			tls: { CA_CERT: 'CERT', CA_KEY: 'KEY' },
			agent: null,
		});
		assert.equal(statSync(join(dir, 'private', 'servers.json')).mode & 0o777, 0o600);
		const facts = JSON.parse(readFileSync(join(dir, 'private', 'facts.json'), 'utf8'));
		assert.deepEqual(facts.servers['split-b'], { folder: true, address: true });
		assert.equal(readFileSync(join(dir, 'private', 'status', 'split-a.txt'), 'utf8'), 'reachable\n');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('a database member host names its server, or none', () => {
	assert.equal(serverOfMember('split-b.mongo.staging.internal:27018', [a, b, c]), b);
	assert.equal(serverOfMember('other.mongo.staging.internal:27017', [a, b, c]), null);
});

test("each stand-in server's memory is the size the layout gives every server", () => {
	const layout = readFileSync(join(import.meta.dirname, '../../docker/split-server/layout.yaml'), 'utf8');
	const sizes = [...layout.matchAll(/size: (s-\d+vcpu-(\d+)gb)/g)];
	assert.equal(sizes.length, 3);
	for (const [, , gb] of sizes) assert.equal(`${gb}g`, SERVER_MEMORY);
});

test('each server is pinned to its own pair of CPUs, round again when they run out, or to none on a small machine', () => {
	assert.equal(SERVER_CPUS, 2);
	assert.deepEqual(
		[a, b, c].map((server) => serverCpuset(server, 16)),
		['0,1', '2,3', '4,5'],
	);
	assert.deepEqual(
		[a, b, c].map((server) => serverCpuset(server, 4)),
		['0,1', '2,3', '0,1'],
	);
	assert.equal(serverCpuset(a, 1), '');
	assert.equal(serverCpuset(a, Number.NaN), '');
	const pinned = serverArgs(c, 4);
	assert.equal(pinned[pinned.indexOf('--cpuset-cpus') + 1], '0,1');
	assert.ok(!serverArgs(c).includes('--cpuset-cpus'));
});
