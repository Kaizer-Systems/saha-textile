import assert from 'node:assert/strict';
import test from 'node:test';

import {
	DRILLS,
	chosenDrills,
	containersOf,
	newPrimary,
	pick,
	primarySeenBy,
	writeThrough,
	redisMain,
	redisRole,
	sentinelMain,
	sentinelWords,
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
function scripted({ containers = {}, primary = () => '', write = () => 'true' } = {}) {
	/** @type {string[][]} */
	const calls = [];
	const docker = (/** @type {string[]} */ args) => {
		calls.push(args);
		const server = servers.find((item) => item.container === args[1]);
		if (args[0] === 'exec' && args[2] === 'docker' && args[3] === 'ps') {
			const service = /service=(.+)$/.exec(args.at(-1) ?? '')?.[1] ?? '';
			return (containers[server?.name ?? '']?.[service] ?? []).join('\n');
		}
		if (args.some((arg) => arg.includes('insertOne'))) return write(server?.name ?? '');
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
		redis: standbys({ copies: 1, redises: [{ server: 'split-a', port: 6379 }], sentinels: [] }),
		database: { name: 'saha_textile_split_e2e', user: 'saha_textile_app', password: 'app-pw' },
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
	assert.equal(serversToTake(context(docker, { redis: standbys() })).length, 3);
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
	assert.equal(acted.target, '');
	assert.equal(acted.words, "split-b's member stopped; split-c leads and takes writes");
	assert.ok(calls.some((args) => args.includes('saha-textile-split-c') && args.includes('-u')));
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

/** Redis with a standby: a, b copies on 6379/6380, Sentinels on a, b, c. */
const standbys = (overrides = {}) => ({
	main: 'split-a',
	copies: 2,
	redises: [
		{ server: 'split-a', port: 6379 },
		{ server: 'split-b', port: 6380 },
	],
	sentinels: [
		{ server: 'split-a', port: 26379 },
		{ server: 'split-b', port: 26380 },
		{ server: 'split-c', port: 26381 },
	],
	password: 'redis-pw',
	sentinelPassword: 'sentinel-pw',
	...overrides,
});

/**
 * A scripted Redis: `main()` is the host the Sentinels name (or throws for one that does not answer), `role(server)`
 * a copy's role, `words(server)` a Sentinel's log. Containers: redis on a and b, a Sentinel on every server.
 */
function redisMachine({ main, role = () => 'slave', words = () => '' }) {
	const box = scripted({
		containers: {
			'split-a': { redis: ['r1'], 'redis-sentinel': ['s1'] },
			'split-b': { redis: ['r2'], 'redis-sentinel': ['s2'] },
			'split-c': { 'redis-sentinel': ['s3'] },
		},
	});
	const docker = (/** @type {string[]} */ args) => {
		const server = servers.find((item) => item.container === args[1])?.name ?? '';
		if (args.includes('SENTINEL')) return `${main(server, box.calls)}\n6380\n`;
		if (args.includes('ROLE')) return `${role(server, box.calls)}\nsplit-b.redis.staging.internal\n`;
		if (args[3] === 'logs') {
			box.calls.push(args);
			return words(server);
		}
		return box.docker(args);
	};
	return { calls: box.calls, docker };
}

test('redis-main waits for standbys and Sentinels in the layout', () => {
	const { docker } = scripted();
	assert.match(drill('redis-main').pending?.(context(docker)) ?? '', /waits for Redis standbys/);
	assert.equal(drill('redis-main').pending?.(context(docker, { redis: standbys() })), null);
});

test("a Sentinel's main and a copy's role, or none when it has no container or does not answer", () => {
	const { docker } = redisMachine({
		main: (server) => {
			if (server === 'split-a') throw new Error('down');
			return 'split-b.redis.staging.internal';
		},
		role: (server) => {
			if (server === 'split-a') throw new Error('down');
			return 'master';
		},
	});
	const ctx = context(docker, { redis: standbys() });
	assert.equal(sentinelMain(ctx, { server: 'split-a', port: 26379 }), '');
	assert.equal(sentinelMain(ctx, { server: 'split-b', port: 26380 }), 'split-b.redis.staging.internal');
	assert.equal(redisMain(ctx), 'split-b.redis.staging.internal');
	assert.equal(redisMain(ctx, 'split-b'), 'split-b.redis.staging.internal');
	assert.equal(redisRole(ctx, servers[0]), '');
	assert.equal(redisRole(ctx, servers[1]), 'master');
	assert.equal(redisRole(ctx, servers[2]), '');
	const empty = scripted();
	const bare = context(empty.docker, { redis: standbys() });
	assert.equal(sentinelMain(bare, { server: 'split-c', port: 26381 }), '');
	assert.equal(redisMain(bare), '');
	assert.equal(redisRole(bare, servers[0]), '');
	const quiet = redisMachine({ main: () => '' });
	assert.equal(redisMain(context(quiet.docker, { redis: standbys() })), '');
});

test("redis-main stops the main's Redis, sees a standby promoted, and waits for the old main to settle as a standby", async () => {
	let promotedAfter = 0;
	const { calls, docker } = redisMachine({
		main: (server, recorded) => {
			if (!recorded.some((args) => args.includes('stop'))) return 'split-a.redis.staging.internal';
			promotedAfter += 1;
			return promotedAfter < 3 ? 'split-a.redis.staging.internal' : 'split-b.redis.staging.internal';
		},
		role: (() => {
			let asked = 0;
			return () => (++asked < 2 ? 'master' : 'slave');
		})(),
	});
	const logged = [];
	const ctx = context(docker, { redis: standbys(), log: (line) => logged.push(line) });
	const acted = await drill('redis-main').act(ctx);
	assert.ok(calls.some((args) => args.join(' ') === 'exec saha-textile-split-a docker stop r1'));
	assert.equal(acted.target, '');
	assert.match(acted.words, /Redis's main on split-a stopped; split-b's became the main in about 2 s/);
	assert.match(logged[0], /moved to split-b/);
	await acted.recover();
	assert.ok(calls.some((args) => args.join(' ') === 'exec saha-textile-split-a docker start r1'));
});

test('redis-main fails when no Sentinel names a main, when none is promoted, or when the old main never settles', async () => {
	const none = redisMachine({ main: () => '' });
	await assert.rejects(
		drill('redis-main').act(context(none.docker, { redis: standbys() })),
		/No Sentinel names a Redis main/,
	);
	const elsewhere = redisMachine({ main: () => 'db-9.redis.staging.internal' });
	await assert.rejects(
		drill('redis-main').act(context(elsewhere.docker, { redis: standbys() })),
		/No Sentinel names/,
	);
	const stuck = redisMachine({ main: () => 'split-a.redis.staging.internal' });
	await assert.rejects(
		drill('redis-main').act(context(stuck.docker, { redis: standbys() })),
		/No standby became Redis's main within 45 s/,
	);
	const gone = redisMachine({
		main: (server, recorded) =>
			recorded.some((args) => args.includes('stop')) ? '' : 'split-a.redis.staging.internal',
	});
	await assert.rejects(drill('redis-main').act(context(gone.docker, { redis: standbys() })), /No standby became/);
	const unsettled = redisMachine({
		main: (server, recorded) =>
			recorded.some((args) => args.includes('stop'))
				? 'split-b.redis.staging.internal'
				: 'split-a.redis.staging.internal',
		role: () => 'master',
	});
	const acted = await drill('redis-main').act(context(unsettled.docker, { redis: standbys() }));
	await assert.rejects(acted.recover(), /split-a's Redis did not settle as a standby of split-b within 60 s/);
});

/** A Sentinel's log as Redis 8.8 writes it, with lines that have no business in the run's output. */
const SENTINEL_LOG = `
11:X 01 Jan 2027 21:54:36.020 # WARNING: requirepass sentinel-pw was read from /data/sentinel.conf
11:X 01 Jan 2027 21:54:40.611 # +tilt #tilt mode entered
11:X 01 Jan 2027 21:55:10.613 # -tilt #tilt mode exited
11:X 01 Jan 2027 21:55:10.613 # +sdown master saha-textile split-a.redis.staging.internal 6379
11:X 01 Jan 2027 21:55:10.715 * Sentinel new configuration saved on disk
11:X 01 Jan 2027 21:55:10.718 # +vote-for-leader 8c41f8521a5df31b0b30445cb1a5fca69b6e5111 1
11:X 01 Jan 2027 21:55:11.761 # +odown master saha-textile split-a.redis.staging.internal 6379 #quorum 3/2
11:X 01 Jan 2027 21:55:11.761 # +try-failover master saha-textile split-a.redis.staging.internal 6379
11:X 01 Jan 2027 21:55:21.800 # -failover-abort-not-elected master saha-textile split-a.redis.staging.internal 6379
11:X 01 Jan 2027 21:56:11.796 # +switch-master saha-textile split-a.redis.staging.internal 6379 split-b.redis.staging.internal 6380
AUTH redis-pw refused +sdown
`;

test("the Sentinels' words about a move: only its own lines, with their times, and never a password", () => {
	const { calls, docker } = redisMachine({
		main: () => '',
		words: (server) => {
			if (server === 'split-b') throw new Error('sentinel-pw');
			return server === 'split-a'
				? SENTINEL_LOG
				: '11:X 01 Jan 2027 21:55:10.715 * Sentinel new configuration saved on disk';
		},
	});
	const ctx = context(docker, { redis: standbys() });
	const said = sentinelWords(ctx, '2027-01-01T21:54:35.000Z');
	assert.deepEqual(said, [
		'split-a: 21:54:40.611 +tilt #tilt mode entered',
		'split-a: 21:55:10.613 -tilt #tilt mode exited',
		'split-a: 21:55:10.613 +sdown master saha-textile split-a.redis.staging.internal 6379',
		'split-a: 21:55:11.761 +odown master saha-textile split-a.redis.staging.internal 6379 #quorum 3/2',
		'split-a: 21:55:11.761 +try-failover master saha-textile split-a.redis.staging.internal 6379',
		'split-a: 21:55:21.800 -failover-abort-not-elected master saha-textile split-a.redis.staging.internal 6379',
		'split-a: 21:56:11.796 +switch-master saha-textile split-a.redis.staging.internal 6379 split-b.redis.staging.internal 6380',
		'split-b: its log could not be read',
		'split-c: nothing about the move',
	]);
	assert.ok(calls.some((args) => args.join(' ').endsWith('docker logs --since 2027-01-01T21:54:35.000Z s1')));
	assert.deepEqual(sentinelWords(context(scripted().docker, { redis: standbys() }), ''), [
		'split-a: has no Sentinel',
		'split-b: has no Sentinel',
		'split-c: has no Sentinel',
	]);
});

test('redis-main prints what the Sentinels wrote only for a move that was slow, never came, or did not settle', async () => {
	/** What the drill prints when the main moves after `seconds`, and the old main comes back as `role`. */
	const printed = async (seconds, role = 'slave') => {
		let asked = 0;
		const { docker } = redisMachine({
			main: (server, recorded) =>
				recorded.some((args) => args.includes('stop')) && ++asked > seconds
					? 'split-b.redis.staging.internal'
					: 'split-a.redis.staging.internal',
			role: () => role,
			words: () => SENTINEL_LOG,
		});
		const lines = [];
		const ctx = context(docker, { redis: standbys(), log: (line) => lines.push(line) });
		const failed = await drill('redis-main')
			.act(ctx)
			.then((acted) => acted.recover())
			.then(
				() => '',
				(error) => error.message,
			);
		assert.doesNotMatch(lines.join('\n'), /redis-pw|sentinel-pw/);
		return { failed, lines, words: lines.filter((line) => line.includes('split-c: 21:55:10.613 +sdown')).length };
	};
	const normal = await printed(15);
	assert.deepEqual(normal, { failed: '', lines: ["Redis's main moved to split-b in about 15 s"], words: 0 });
	const slow = await printed(16);
	assert.deepEqual([slow.failed, slow.words], ['', 1]);
	assert.match(slow.lines[0], /moved to split-b in about 16 s/);
	assert.match(slow.lines[1], /What the Sentinels wrote/);
	const never = await printed(1_000);
	assert.match(never.failed, /No standby became Redis's main within 45 s/);
	assert.equal(never.words, 1);
	const unsettled = await printed(6, 'master');
	assert.match(unsettled.failed, /did not settle as a standby/);
	assert.equal(unsettled.words, 1);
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

test('a write through the new primary: acknowledged, refused, or with no member, server or database there', () => {
	const box = scripted({ containers: { 'split-c': { mongo: ['m3'] } } });
	const ctx = context(box.docker);
	assert.equal(writeThrough(ctx, 'split-c.mongo.staging.internal:27019'), true);
	assert.equal(writeThrough(ctx, 'split-a.mongo.staging.internal:27017'), false);
	assert.equal(writeThrough(ctx, 'db-9.mongo.staging.internal:27017'), false);
	assert.equal(writeThrough(context(box.docker, { members: [] }), 'split-c.mongo.staging.internal:27019'), false);
	const refused = scripted({ containers: { 'split-c': { mongo: ['m3'] } }, write: () => 'false' });
	assert.equal(writeThrough(context(refused.docker), 'split-c.mongo.staging.internal:27019'), false);
	const broken = scripted({
		containers: { 'split-c': { mongo: ['m3'] } },
		write: () => {
			throw new Error('not primary');
		},
	});
	assert.equal(writeThrough(context(broken.docker), 'split-c.mongo.staging.internal:27019'), false);
});

test('mongo-primary fails when the new primary takes no write', async () => {
	let stopped = false;
	const box = scripted({
		containers: { 'split-a': { mongo: ['m1'] }, 'split-b': { mongo: ['m2'] }, 'split-c': { mongo: ['m3'] } },
		primary: (server, recorded) => {
			stopped ||= recorded.some((args) => args.includes('stop'));
			return stopped ? 'split-c.mongo.staging.internal:27019' : 'split-b.mongo.staging.internal:27018';
		},
		write: () => 'false',
	});
	await assert.rejects(drill('mongo-primary').act(context(box.docker)), /split-c leads but took no write/);
});
