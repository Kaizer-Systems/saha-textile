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
 *   redis             { main: <server>, copies: <n> } from the layout
 *   random()          a number from 0 to 1
 *   sleep(ms)         a pause
 *   log(line)
 */
import { inServer, joinLanArgs, leaveLanArgs, serverOfMember } from './stand-in.mjs';

/**
 * @typedef {import('./stand-in.mjs').StandIn} StandIn
 * @typedef {{ docker: (args: string[]) => string, servers: StandIn[], members: Array<{ server: string, port: number }>,
 *   redis: { main: string, copies: number }, random: () => number, sleep: (ms: number) => Promise<void>,
 *   log: (line: string) => void }} DrillContext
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
			return {
				target: server.name,
				words: `${server.name}'s member stopped; ${elected.split('.')[0]} leads`,
				recover: async () => {
					ctx.docker(inServer(server, ['docker', 'start', mongo]));
				},
			};
		},
	},
	{
		id: 'redis-main',
		words: "Redis's main stopped: Sentinel makes a standby the main and jobs go on",
		pending: (ctx) => (ctx.redis.copies > 1 ? null : 'waits for Redis standbys and Sentinels in the layout'),
		async act(ctx) {
			const server = serverNamed(ctx, ctx.redis.main);
			const [redis] = containersOf(ctx, server, 'redis');
			ctx.docker(inServer(server, ['docker', 'stop', redis]));
			return {
				target: server.name,
				words: `Redis's main on ${server.name} stopped`,
				recover: async () => {
					ctx.docker(inServer(server, ['docker', 'start', redis]));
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
