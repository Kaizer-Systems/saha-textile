import assert from 'node:assert/strict';
import test from 'node:test';

import {
	DRILLS,
	chosenDrills,
	containersOf,
	newPrimary,
	pick,
	primarySeenBy,
	serverNamed,
	serversToTake,
} from './drills.mjs';
import { standIns } from './stand-in.mjs';

const servers = standIns(['split-a', 'split-b', 'split-c']);
const members = [
	{ server: 'split-a', port: 27017 },
	{ server: 'split-b', port: 27018 },
	{ server: 'split-c', port: 27019 },
];

/**
 * A scripted docker: `containers[server][service]` lists ids; `primary(server, calls)` answers db.hello().primary, or
 * throws for a member that does not answer. Every call is recorded.
 */
function scripted({ containers = {}, primary = () => '' } = {}) {
	/** @type {string[][]} */
	const calls = [];
	const docker = (/** @type {string[]} */ args) => {
		calls.push(args);
		const server = servers.find((item) => item.container === args[1]);
		if (args[0] === 'exec' && args[2] === 'docker' && args[3] === 'ps') {
			const service = /service=(.+)$/.exec(args.at(-1) ?? '')?.[1] ?? '';
			return (containers[server?.name ?? '']?.[service] ?? []).join('\n');
		}
		if (args.includes('mongosh')) return primary(server?.name ?? '', calls);
		return '';
	};
	return { calls, docker };
}

/** @returns {import('./drills.mjs').DrillContext} */
function context(docker, overrides = {}) {
	return {
		docker,
		servers,
		members,
		redis: { main: 'split-a', copies: 1 },
		random: () => 0.99,
		sleep: async () => {},
		log: () => {},
		...overrides,
	};
}

const drill = (/** @type {string} */ id) => {
	const found = DRILLS.find((item) => item.id === id);
	assert.ok(found);
	return found;
};

test('pick takes an item by the random number, and refuses an empty list', () => {
	assert.equal(
		pick(['a', 'b', 'c'], () => 0),
		'a',
	);
	assert.equal(
		pick(['a', 'b', 'c'], () => 0.99),
		'c',
	);
	assert.equal(
		pick(['a', 'b'], () => 1),
		'b',
	);
	assert.throws(() => pick([], () => 0), /Nothing to pick/);
});

test("a service's containers inside a server, running or all", () => {
	const { calls, docker } = scripted({ containers: { 'split-b': { api: ['x1', 'x2'] } } });
	const ctx = context(docker);
	assert.deepEqual(containersOf(ctx, servers[1], 'api'), ['x1', 'x2']);
	assert.deepEqual(containersOf(ctx, servers[1], 'api', true), ['x1', 'x2']);
	assert.ok(calls[1].includes('--all'));
	assert.equal(serverNamed(ctx, 'split-c'), servers[2]);
	assert.throws(() => serverNamed(ctx, 'nope'), /No stand-in server is named nope/);
});

test("a whole server is never the Redis main's while Redis has no standby", () => {
	const { docker } = scripted();
	assert.deepEqual(
		serversToTake(context(docker)).map((server) => server.name),
		['split-b', 'split-c'],
	);
	assert.equal(serversToTake(context(docker, { redis: { main: 'split-a', copies: 2 } })).length, 3);
});

test("a member's view of the primary, or none when it has no database or does not answer", () => {
	const { docker } = scripted({
		containers: { 'split-a': { mongo: ['m1'] }, 'split-b': { mongo: ['m2'] } },
		primary: (server) => {
			if (server === 'split-b') throw new Error('no answer');
			return 'split-a.mongo.staging.internal:27017\n';
		},
	});
	const ctx = context(docker);
	assert.equal(primarySeenBy(ctx, members[0]), 'split-a.mongo.staging.internal:27017');
	assert.equal(primarySeenBy(ctx, members[1]), '');
	assert.equal(primarySeenBy(ctx, members[2]), '');
});

test('a new primary is the first other member naming another host, after waiting through an election', async () => {
	let asked = 0;
	const { docker } = scripted({
		containers: { 'split-b': { mongo: ['m2'] }, 'split-c': { mongo: ['m3'] } },
		primary: () => {
			asked += 1;
			if (asked <= 2) return '';
			if (asked === 3) return 'split-a.mongo.staging.internal:27017';
			return 'split-c.mongo.staging.internal:27019';
		},
	});
	assert.equal(
		await newPrimary(context(docker), 'split-a.mongo.staging.internal:27017', 10, 5),
		'split-c.mongo.staging.internal:27019',
	);
	const quiet = scripted({ containers: { 'split-b': { mongo: ['m2'] } } });
	await assert.rejects(newPrimary(context(quiet.docker), 'split-z.mongo.staging.internal:1', 4, 2), /No new primary/);
});

test('copies: three random API, worker or shop copies are killed and each started again', async () => {
	const { calls, docker } = scripted({
		containers: { 'split-b': { api: ['api-b'] }, 'split-c': { storefront: ['shop-c'], worker: ['worker-c'] } },
	});
	const logged = [];
	const acted = await drill('copies').act(context(docker, { random: () => 0, log: (line) => logged.push(line) }));
	const kills = calls.filter((args) => args.includes('kill'));
	const starts = calls.filter((args) => args.includes('start'));
	assert.equal(kills.length, 3);
	assert.equal(starts.length, 3);
	assert.deepEqual(kills[0], ['exec', 'saha-textile-split-b', 'docker', 'kill', 'api-b']);
	assert.equal(acted.target, '');
	assert.equal(acted.words, 'api on split-b, api on split-b, api on split-b');
	assert.equal(logged[0], 'killed a api copy on split-b');
	await acted.recover();
});

test("mongo-primary: the primary's member is stopped, a new one elected, and the member started again", async () => {
	let stopped = false;
	const { calls, docker } = scripted({
		containers: {
			'split-a': { mongo: ['m1'] },
			'split-b': { mongo: ['m2'] },
			'split-c': { mongo: ['m3'] },
		},
		primary: (server, recorded) => {
			stopped ||= recorded.some((args) => args.includes('stop'));
			if (!stopped) return server === 'split-a' ? '' : 'split-b.mongo.staging.internal:27018';
			return 'split-c.mongo.staging.internal:27019';
		},
	});
	const acted = await drill('mongo-primary').act(context(docker));
	assert.ok(calls.some((args) => args.join(' ') === 'exec saha-textile-split-b docker stop m2'));
	assert.equal(acted.target, 'split-b');
	assert.equal(acted.words, "split-b's member stopped; split-c leads");
	await acted.recover();
	assert.deepEqual(calls.at(-1), ['exec', 'saha-textile-split-b', 'docker', 'start', 'm2']);
});

test('mongo-primary: no primary, or a primary on no stand-in server, fails the drill', async () => {
	const none = scripted();
	await assert.rejects(drill('mongo-primary').act(context(none.docker)), /No database member names a primary/);
	const elsewhere = scripted({
		containers: { 'split-a': { mongo: ['m1'] } },
		primary: () => 'db-9.mongo.staging.internal:27017',
	});
	await assert.rejects(drill('mongo-primary').act(context(elsewhere.docker)), /on no stand-in server/);
});

test("redis-main waits for standbys; with them, the main's Redis is stopped and started again", async () => {
	const { calls, docker } = scripted({ containers: { 'split-a': { redis: ['r1'] } } });
	assert.match(drill('redis-main').pending?.(context(docker)) ?? '', /waits for Redis standbys/);
	const ctx = context(docker, { redis: { main: 'split-a', copies: 2 } });
	assert.equal(drill('redis-main').pending?.(ctx), null);
	const acted = await drill('redis-main').act(ctx);
	assert.deepEqual(calls.at(-1), ['exec', 'saha-textile-split-a', 'docker', 'stop', 'r1']);
	await acted.recover();
	assert.deepEqual(calls.at(-1), ['exec', 'saha-textile-split-a', 'docker', 'start', 'r1']);
	assert.equal(acted.target, 'split-a');
});

test('whole-server, freeze and cut-off act on a server that is not the Redis main, and put it right', async () => {
	for (const [id, act, back] of [
		['whole-server', ['stop', '--time', '30', 'saha-textile-split-c'], ['start', 'saha-textile-split-c']],
		['freeze', ['pause', 'saha-textile-split-c'], ['unpause', 'saha-textile-split-c']],
		[
			'cut-off',
			['network', 'disconnect', '--force', 'saha-textile-split-lan', 'saha-textile-split-c'],
			['network', 'connect', '--ip', '10.77.0.13', 'saha-textile-split-lan', 'saha-textile-split-c'],
		],
	]) {
		const { calls, docker } = scripted();
		const acted = await drill(String(id)).act(context(docker));
		assert.deepEqual(calls.at(-1), act);
		assert.equal(acted.target, 'split-c');
		await acted.recover();
		assert.deepEqual(calls.at(-1), back);
	}
});

test("edge: one server's edge is stopped and started", async () => {
	const { calls, docker } = scripted({ containers: { 'split-a': { edge: ['e1'] } } });
	const acted = await drill('edge').act(context(docker, { random: () => 0 }));
	assert.deepEqual(calls.at(-1), ['exec', 'saha-textile-split-a', 'docker', 'stop', 'e1']);
	assert.equal(acted.words, "split-a's edge stopped");
	await acted.recover();
	assert.deepEqual(calls.at(-1), ['exec', 'saha-textile-split-a', 'docker', 'start', 'e1']);
});

test('every drill by default, or those named; an unknown name is refused', () => {
	assert.equal(chosenDrills(undefined), DRILLS);
	assert.deepEqual(
		chosenDrills('freeze, copies').map((item) => item.id),
		['copies', 'freeze'],
	);
	assert.throws(() => chosenDrills('freeze,melt'), /No drill is named melt/);
	assert.deepEqual(
		DRILLS.map((item) => item.id),
		['copies', 'mongo-primary', 'redis-main', 'whole-server', 'freeze', 'edge', 'cut-off'],
	);
});
