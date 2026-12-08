import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	COMMANDS,
	InspectError,
	addressesOf,
	commandList,
	coreShares,
	coreTicks,
	dfBytes,
	dockerDf,
	factsOf,
	linksOf,
	mongoReport,
	tcpAddress,
	terminal,
	topOf,
} from './inspect.mjs';

test('only saha-textile containers and saha_textile databases are ever named', async () => {
	await assert.rejects(topOf('postgres'), InspectError);
	await assert.rejects(factsOf('saha-textile-x; rm -rf /'), InspectError);
	await assert.rejects(mongoReport('saha-textile-mongo', 'admin'), InspectError);
	await assert.rejects(mongoReport('saha-textile-mongo', 'saha_textile_local"; db.dropDatabase()'), InspectError);
});

test('the terminal runs only its fixed commands', async () => {
	await assert.rejects(terminal('saha-textile-mongo', 'rm -rf /'), InspectError);
	await assert.rejects(terminal('saha-textile-mongo', 'disk-free; reboot'), InspectError);
	assert.ok(commandList().every((c) => c.id in COMMANDS));
	// No command takes text from the caller: each builds its own arguments from the container name only.
	for (const c of Object.values(COMMANDS)) assert.ok(!c.args('saha-textile-x').some((a) => /\$\{|undefined/.test(a)));
	// The environment command prints names, never values.
	assert.match(COMMANDS['env-names'].args('saha-textile-x').join(' '), /cut -d= -f1/);
});

test("each core's busy share, from two readings of /proc/stat", () => {
	const a = coreTicks('cpu  9 9 9 9\ncpu0 100 0 100 700 100 0 0 0 0 0\ncpu1 50 0 50 900 0 0 0 0\nintr 1');
	const b = coreTicks('cpu0 150 0 150 750 150 0 0 0 0 0\ncpu1 50 0 50 1000 0 0 0 0');
	assert.deepEqual(a, [
		[200, 1000],
		[100, 1000],
	]);
	assert.deepEqual(coreShares(a, b), [50, 0]);
	// A core missing from the first reading, or one that did not move, reads 0.
	assert.deepEqual(coreShares([], b), [0, 0]);
});

test('what Docker keeps on the disk, by kind', () => {
	assert.equal(dfBytes('9.3GB'), 9_300_000_000);
	assert.equal(dfBytes('512kB'), 512_000);
	assert.equal(dfBytes('0B'), 0);
	assert.equal(dfBytes('nonsense'), 0);
	assert.deepEqual(
		dockerDf(
			[
				'{"Type":"Images","Size":"9.3GB"}',
				'{"Type":"Containers","Size":"120MB"}',
				'not json',
				'{"Type":"Local Volumes","Size":"1.5GB"}',
				'{"Type":"Build Cache","Size":"2GB"}',
				'{"Type":"Other","Size":"1GB"}',
			].join('\n'),
		),
		{ images: 9_300_000_000, containers: 120_000_000, volumes: 1_500_000_000, buildCache: 2_000_000_000 },
	);
});

test('who calls whom: each connection once, by the listening port it reached', () => {
	assert.deepEqual(tcpAddress('0100007F:1F90'), ['127.0.0.1', 8080]);
	assert.deepEqual(tcpAddress('0000000000000000FFFF00000200A8C0:0050'), ['192.168.0.2', 80]);
	assert.equal(tcpAddress('20010DB8000000000000000000000001:0050'), null);
	// api 172.30.0.2 (listens 4000) calls mongo 172.30.0.3 (listens 27017) twice; edge .4 calls api once.
	const hex = (ip, port) =>
		ip
			.split('.')
			.reverse()
			.map((n) => Number(n).toString(16).padStart(2, '0'))
			.join('')
			.toUpperCase() +
		':' +
		port.toString(16).toUpperCase().padStart(4, '0');
	const head = '  sl  local_address rem_address   st tx_queue rx_queue';
	const row = (i, l, r, st) => `${i}: ${l} ${r} ${st} 00000000:00000000 00:00000000 00000000 0 0 1`;
	const api = [
		head,
		row(0, hex('0.0.0.0', 4000), hex('0.0.0.0', 0), '0A'),
		row(1, hex('172.30.0.2', 41000), hex('172.30.0.3', 27017), '01'),
		row(2, hex('172.30.0.2', 41001), hex('172.30.0.3', 27017), '01'),
		row(3, hex('172.30.0.2', 4000), hex('172.30.0.4', 50000), '01'),
		row(4, hex('172.30.0.2', 41002), hex('172.30.0.9', 443), '01'),
		row(5, hex('172.30.0.2', 41003), hex('172.30.0.3', 9999), '01'),
		row(6, hex('172.30.0.2', 41004), hex('172.30.0.2', 4000), '01'),
		row(7, hex('172.30.0.2', 41005), hex('172.30.0.3', 27017), '06'),
	].join('\n');
	const mongo = [
		head,
		row(0, hex('0.0.0.0', 27017), hex('0.0.0.0', 0), '0A'),
		row(1, hex('172.30.0.3', 27017), hex('172.30.0.2', 41000), '01'),
		'garbage line',
	].join('\n');
	const edge = [head, row(0, hex('172.30.0.4', 50000), hex('172.30.0.2', 4000), '01')].join('\n');
	const ips = addressesOf(
		'/saha-textile-api 172.30.0.2 \n/saha-textile-mongo 172.30.0.3\n/saha-textile-edge 172.30.0.4 10.0.0.4\n\n',
	);
	assert.equal(ips.get('10.0.0.4'), 'saha-textile-edge');
	assert.deepEqual(
		linksOf(
			[
				{ name: 'saha-textile-mongo', text: mongo },
				{ name: 'saha-textile-api', text: api },
				{ name: 'saha-textile-edge', text: edge },
			],
			ips,
		),
		[
			{ from: 'saha-textile-api', to: 'saha-textile-mongo', port: 27017, connections: 2 },
			{ from: 'saha-textile-edge', to: 'saha-textile-api', port: 4000, connections: 1 },
		],
	);
	// Only the server's end is readable: the call still counts, in the right direction.
	assert.deepEqual(linksOf([{ name: 'saha-textile-mongo', text: mongo }], ips), [
		{ from: 'saha-textile-api', to: 'saha-textile-mongo', port: 27017, connections: 1 },
	]);
});
