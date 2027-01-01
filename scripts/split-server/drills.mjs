/**
 * The split-server run's drills (droplet brief R3-F a: "random copies killed, the database's main copy stopped, Redis's
 * main stopped, a whole server stopped"; "freezes servers, stops Nginx, kills the copies and cuts the network"). Each
 * drill acts on the stand-in servers (stand-in.mjs) and hands back how to put things right; run.mjs runs the checks
 * while the drill holds and after it recovers. Test support only.
 *
 * A drill's context:
 *   docker(args)      runs docker on this machine, its standard output back (throws on failure)
 *   servers           the stand-in servers
 *   members           each database member's server name and port, in the layout's order
 *   database          the shop database's name and the app's login (a write after the primary moved)
 *   redis             the layout's Redis: its first main's server, its copies (server, port), its Sentinels (server,
 *                     port), the Redis password and the Sentinels' password
 *   random()          a number from 0 to 1
 *   sleep(ms)         a pause
 *   log(line)
 */
import { inServer, joinLanArgs, leaveLanArgs, serverOfMember } from './stand-in.mjs';

/**
 * @typedef {import('./stand-in.mjs').StandIn} StandIn
 * @typedef {{ docker: (args: string[]) => string, servers: StandIn[], members: Array<{ server: string, port: number }>,
 *   redis: RedisFacts, database: { name: string, user: string, password: string }, random: () => number,
 *   sleep: (ms: number) => Promise<void>,
 *   log: (line: string) => void }} DrillContext
 * @typedef {{ main: string, copies: number, redises: Array<{ server: string, port: number }>,
 *   sentinels: Array<{ server: string, port: number }>, password: string, sentinelPassword: string }} RedisFacts
 * @typedef {{ target: string, words: string, recover: () => Promise<void> }} Acted
 * @typedef {{ id: string, words: string, pending?: (ctx: DrillContext) => string | null,
 *   act: (ctx: DrillContext) => Promise<Acted> }} Drill
 */

/** One item of a list, at random. @template T @param {T[]} list @param {() => number} random @returns {T} */
export function pick(list, random) {
	if (list.length === 0) throw new Error('Nothing to pick from.');
	return list[Math.min(list.length - 1, Math.floor(random() * list.length))];
}

/**
 * The ids of a Compose service's containers inside a server (running ones only unless `all`).
 * @param {DrillContext} ctx
 * @param {StandIn} server
 * @param {string} service
 */
export function containersOf(ctx, server, service, all = false) {
	return ctx
		.docker(
			inServer(server, [
				'docker',
				'ps',
				...(all ? ['--all'] : []),
				'--quiet',
				'--filter',
				`label=com.docker.compose.service=${service}`,
			]),
		)
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);
}

/** The server by its layout name. @param {DrillContext} ctx @param {string} name */
export function serverNamed(ctx, name) {
	const server = ctx.servers.find((item) => item.name === name);
	if (!server) throw new Error(`No stand-in server is named ${name}.`);
	return server;
}

/**
 * The servers a drill that takes a whole server away may pick: while Redis has no standby, never the Redis main's
 * server (one Redis is one place every app part needs; R3-D a), and never the last two database members' servers
 * at once (a drill takes one).
 * @param {DrillContext} ctx
 */
export function serversToTake(ctx) {
	return ctx.servers.filter((server) => ctx.redis.copies > 1 || server.name !== ctx.redis.main);
}

/**
 * The database's primary as a member sees it (`db.hello()` needs no login): its host, or '' when the member answers
 * none (an election is running) or does not answer.
 * @param {DrillContext} ctx
 * @param {{ server: string, port: number }} member
 */
export function primarySeenBy(ctx, member) {
	const server = serverNamed(ctx, member.server);
	const [mongo] = containersOf(ctx, server, 'mongo');
	if (!mongo) return '';
	try {
		return ctx
			.docker(
				inServer(server, [
					'docker',
					'exec',
					mongo,
					'mongosh',
					'--quiet',
					'--port',
					String(member.port),
					'--eval',
					'db.hello().primary ?? ""',
				]),
			)
			.trim();
	} catch {
		return '';
	}
}

/**
 * Waits until a member other than `not`'s server names a primary that is not `not`: the new primary's host.
 * @param {DrillContext} ctx
 * @param {string} not  the stopped primary's host
 * @param {number} withinMs
 */
export async function newPrimary(ctx, not, withinMs = 60_000, everyMs = 2_000) {
	const stopped = serverOfMember(not, ctx.servers)?.name;
	for (let waited = 0; waited <= withinMs; waited += everyMs) {
		for (const member of ctx.members.filter((item) => item.server !== stopped)) {
			const seen = primarySeenBy(ctx, member);
			if (seen && seen !== not) return seen;
		}
		await ctx.sleep(everyMs);
	}
	throw new Error(`No new primary was elected within ${withinMs / 1000} s of stopping ${stopped}'s member.`);
}

/** How long the Sentinels have to promote a standby (5 s down, then the failover), and to settle afterwards. */
export const PROMOTE_MS = 45_000;
export const SETTLE_MS = 60_000;
/** A move that takes longer than this has its Sentinels' own words printed; one takes 5 to 9 s. */
export const SLOW_MOVE_MS = 15_000;

/** A Sentinel's line about a move: its time, and one of the events below with what it names. Nothing else is taken over. */
const MOVE_LINE =
	/^\d+:X .*?(\d{2}:\d{2}:\d{2}\.\d{3}) \S ([+-](?:sdown|odown|tilt)|\+try-failover|-failover-abort\S*|\+switch-master)\b(.*)$/;

/**
 * What each Sentinel wrote about a move since it began, for a move that failed or was slow. Only the lines of the move
 * itself are taken, so nothing else of a Sentinel's log is ever printed.
 * @param {DrillContext} ctx
 * @param {string} since  the moment before the main was stopped, as an ISO time
 * @returns {string[]}
 */
export function sentinelWords(ctx, since) {
	return ctx.redis.sentinels.flatMap(({ server: name }) => {
		try {
			const server = serverNamed(ctx, name);
			const [container] = containersOf(ctx, server, 'redis-sentinel', true);
			if (!container) return [`${name}: has no Sentinel`];
			const lines = ctx
				.docker(inServer(server, ['docker', 'logs', '--since', since, container]))
				.split('\n')
				.flatMap((line) => {
					const [, at, event, about] = MOVE_LINE.exec(line.trim()) ?? [];
					return at ? [`${name}: ${at} ${event}${about}`] : [];
				});
			return lines.length ? lines : [`${name}: nothing about the move`];
		} catch {
			return [`${name}: its log could not be read`];
		}
	});
}

/**
 * The main one Sentinel names (`<server>.redis.<environment>.internal`), or '' when it does not answer.
 * @param {DrillContext} ctx
 * @param {{ server: string, port: number }} sentinel
 */
export function sentinelMain(ctx, sentinel) {
	const server = serverNamed(ctx, sentinel.server);
	const [container] = containersOf(ctx, server, 'redis-sentinel');
	if (!container) return '';
	try {
		return ctx
			.docker(
				inServer(server, [
					'docker',
					'exec',
					'--env',
					`REDISCLI_AUTH=${ctx.redis.sentinelPassword}`,
					container,
					'redis-cli',
					'-p',
					String(sentinel.port),
					'SENTINEL',
					'get-master-addr-by-name',
					'saha-textile',
				]),
			)
			.split('\n')[0]
			.trim();
	} catch {
		return '';
	}
}

/**
 * Redis's main as the first Sentinel that answers names it, leaving out the Sentinel on `skip`'s server.
 * @param {DrillContext} ctx
 */
export function redisMain(ctx, skip = '') {
	for (const sentinel of ctx.redis.sentinels.filter((item) => item.server !== skip)) {
		const main = sentinelMain(ctx, sentinel);
		if (main) return main;
	}
	return '';
}

/**
 * A server's Redis copy's role (`master` or `slave`), or '' when it does not answer.
 * @param {DrillContext} ctx
 * @param {StandIn} server
 */
export function redisRole(ctx, server) {
	const copy = ctx.redis.redises.find((item) => item.server === server.name);
	const [container] = containersOf(ctx, server, 'redis');
	if (!copy || !container) return '';
	try {
		return ctx
			.docker(
				inServer(server, [
					'docker',
					'exec',
					'--env',
					`REDISCLI_AUTH=${ctx.redis.password}`,
					container,
					'redis-cli',
					'-p',
					String(copy.port),
					'ROLE',
				]),
			)
			.split('\n')[0]
			.trim();
	} catch {
		return '';
	}
}

/**
 * One write through a member (the new primary), with the app's login: true when it was acknowledged.
 * @param {DrillContext} ctx
 * @param {string} host  `<server>.mongo.<environment>.internal:<port>`
 */
export function writeThrough(ctx, host) {
	const server = serverOfMember(host, ctx.servers);
	const member = ctx.members.find((item) => item.server === server?.name);
	const [mongo] = server ? containersOf(ctx, server, 'mongo') : [];
	if (!server || !member || !mongo) return false;
	try {
		const answer = ctx.docker(
			inServer(server, [
				'docker',
				'exec',
				mongo,
				'mongosh',
				'--quiet',
				'--port',
				String(member.port),
				'-u',
				ctx.database.user,
				'-p',
				ctx.database.password,
				'--authenticationDatabase',
				ctx.database.name,
				ctx.database.name,
				'--eval',
				'db.splitServerProbes.insertOne({ at: new Date() }).acknowledged',
			]),
		);
		return answer.trim().split('\n').at(-1) === 'true';
	} catch {
		return false;
	}
}

/** @type {Drill[]} */
export const DRILLS = [
	{
		id: 'copies',
		words: 'random API, worker and shop copies killed outright, started again 3 s later',
		async act(ctx) {
			/** @type {Array<{ server: StandIn, id: string, service: string }>} */
			const killed = [];
			for (let round = 0; round < 3; round += 1) {
				const candidates = ctx.servers.flatMap((server) =>
					['api', 'worker', 'storefront'].flatMap((service) =>
						containersOf(ctx, server, service).map((id) => ({ server, id, service })),
					),
				);
				const copy = pick(candidates, ctx.random);
				ctx.docker(inServer(copy.server, ['docker', 'kill', copy.id]));
				ctx.log(`killed a ${copy.service} copy on ${copy.server.name}`);
				killed.push(copy);
				await ctx.sleep(3_000);
				ctx.docker(inServer(copy.server, ['docker', 'start', copy.id]));
			}
			return {
				target: '',
				words: killed.map((copy) => `${copy.service} on ${copy.server.name}`).join(', '),
				recover: async () => {},
			};
		},
	},
	{
		id: 'mongo-primary',
		words: "the database's primary stopped: a new one is elected and writes resume",
		async act(ctx) {
			const primary = ctx.members.map((member) => primarySeenBy(ctx, member)).find(Boolean);
			if (!primary) throw new Error('No database member names a primary.');
			const server = serverOfMember(primary, ctx.servers);
			if (!server) throw new Error(`The primary ${primary} is on no stand-in server.`);
			const [mongo] = containersOf(ctx, server, 'mongo');
			ctx.docker(inServer(server, ['docker', 'stop', mongo]));
			const elected = await newPrimary(ctx, primary);
			ctx.log(`new primary: ${elected.split('.')[0]}`);
			const wrote = writeThrough(ctx, elected);
			if (!wrote) throw new Error(`${elected.split('.')[0]} leads but took no write.`);
			return {
				// Only the member stopped: every edge must keep answering.
				target: '',
				words: `${server.name}'s member stopped; ${elected.split('.')[0]} leads and takes writes`,
				recover: async () => {
					ctx.docker(inServer(server, ['docker', 'start', mongo]));
				},
			};
		},
	},
	{
		id: 'redis-main',
		words: "Redis's main stopped: the Sentinels make a standby the main, and the old main comes back as a standby",
		pending: (ctx) => (ctx.redis.copies > 1 ? null : 'waits for Redis standbys and Sentinels in the layout'),
		async act(ctx) {
			const main = redisMain(ctx);
			const server = main ? serverOfMember(main, ctx.servers) : null;
			if (!server) throw new Error('No Sentinel names a Redis main on a stand-in server.');
			const [redis] = containersOf(ctx, server, 'redis');
			const since = new Date().toISOString();
			const tellSentinels = () => {
				ctx.log('What the Sentinels wrote about the move (UTC):');
				for (const line of sentinelWords(ctx, since)) ctx.log(`  ${line}`);
			};
			ctx.docker(inServer(server, ['docker', 'stop', redis]));
			let promoted = '';
			let waited = 0;
			for (; waited <= PROMOTE_MS; waited += 1_000) {
				promoted = redisMain(ctx, server.name);
				if (promoted && promoted !== main) break;
				await ctx.sleep(1_000);
			}
			if (!promoted || promoted === main) {
				tellSentinels();
				throw new Error(
					`No standby became Redis's main within ${PROMOTE_MS / 1000} s of stopping ${server.name}'s.`,
				);
			}
			const now = promoted.split('.')[0];
			ctx.log(`Redis's main moved to ${now} in about ${waited / 1000} s`);
			if (waited > SLOW_MOVE_MS) tellSentinels();
			return {
				target: '',
				words: `Redis's main on ${server.name} stopped; ${now}'s became the main in about ${waited / 1000} s`,
				recover: async () => {
					ctx.docker(inServer(server, ['docker', 'start', redis]));
					// It starts as the layout made it (a main, for the first copy) until a Sentinel turns it into a
					// standby of the new main: that must settle, with every Sentinel naming the same main.
					for (let tries = 0; tries <= SETTLE_MS / 2_000; tries += 1) {
						const role = redisRole(ctx, server);
						const named = ctx.redis.sentinels.map((sentinel) => sentinelMain(ctx, sentinel));
						if (role === 'slave' && named.every((host) => host === promoted)) return;
						await ctx.sleep(2_000);
					}
					tellSentinels();
					throw new Error(
						`${server.name}'s Redis did not settle as a standby of ${now} within ${SETTLE_MS / 1000} s.`,
					);
				},
			};
		},
	},
	{
		id: 'whole-server',
		words: 'one whole server stopped, then started again',
		async act(ctx) {
			const server = pick(serversToTake(ctx), ctx.random);
			ctx.docker(['stop', '--time', '30', server.container]);
			return {
				target: server.name,
				words: `${server.name} stopped`,
				recover: async () => {
					ctx.docker(['start', server.container]);
				},
			};
		},
	},
	{
		id: 'freeze',
		words: 'one server frozen (every process paused), then thawed',
		async act(ctx) {
			const server = pick(serversToTake(ctx), ctx.random);
			ctx.docker(['pause', server.container]);
			return {
				target: server.name,
				words: `${server.name} frozen`,
				recover: async () => {
					ctx.docker(['unpause', server.container]);
				},
			};
		},
	},
	{
		id: 'edge',
		words: "one server's edge Nginx stopped, then started",
		async act(ctx) {
			const server = pick(ctx.servers, ctx.random);
			const [edge] = containersOf(ctx, server, 'edge');
			ctx.docker(inServer(server, ['docker', 'stop', edge]));
			return {
				target: server.name,
				words: `${server.name}'s edge stopped`,
				recover: async () => {
					ctx.docker(inServer(server, ['docker', 'start', edge]));
				},
			};
		},
	},
	{
		id: 'cut-off',
		words: 'one server cut off the private network, then joined again at its address',
		async act(ctx) {
			const server = pick(serversToTake(ctx), ctx.random);
			ctx.docker(leaveLanArgs(server));
			return {
				target: server.name,
				words: `${server.name} cut off`,
				recover: async () => {
					ctx.docker(joinLanArgs(server));
				},
			};
		},
	},
];

/**
 * The drills a run takes: every drill, or those named (`--drills=copies,freeze`); unknown names are refused.
 * @param {string | undefined} names
 */
export function chosenDrills(names) {
	if (!names) return DRILLS;
	const wanted = names.split(',').map((name) => name.trim());
	const unknown = wanted.filter((name) => !DRILLS.some((drill) => drill.id === name));
	if (unknown.length > 0) {
		throw new Error(`No drill is named ${unknown.join(', ')}: ${DRILLS.map((drill) => drill.id).join(', ')}.`);
	}
	return DRILLS.filter((drill) => wanted.includes(drill.id));
}
