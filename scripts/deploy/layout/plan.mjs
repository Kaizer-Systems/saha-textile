/**
 * The plan for one layout (Servers Anywhere brief A3-A5): what each server runs, which names it reaches on other
 * servers and which of its parts other servers reach, its certificate names, the secrets and images it receives,
 * the deploy's waves, what changes since the last release, and the guideline findings. Names only: addresses are
 * added later, on the runner, from Infisical (split.mjs), and never reach a log.
 */
import { acceptanceLines, list, runChecks, verdictOf } from './checks.mjs';
import { isPublic, placements } from './layout.mjs';
import { describeMemory, serverMemory } from './memory.mjs';
import { SCALED_PARTS, describeScaling, peakCopies, serverScaling } from './scaling.mjs';
import { LayoutError } from './yaml.mjs';
import {
	DATA_PARTS,
	PARTS,
	PLACEABLE,
	SHOP_ENVIRONMENTS,
	copiesOf,
	copiesOnServers,
	REDIS_MASTER,
	dataVolumePath,
	internalName,
	memberName,
	mongoMembers,
	searchKeyUid,
	sentinelServers,
	serverName,
} from './parts.mjs';

/** The files of secrets/ an edge needs: the origin certificate and Cloudflare's client CA (or the DNS token). */
export const EDGE_SECRETS = ['origin.pem', 'origin.key', 'origin-ca.pem', 'cloudflare-client-ca.pem', 'do-dns-token'];

/**
 * Which images each part runs, by their release.env names.
 * @type {Record<string, string | string[]>}
 */
export const PART_IMAGES = {
	api: 'API_IMAGE',
	worker: 'API_IMAGE',
	shop: 'STOREFRONT_IMAGE',
	admin: 'ADMIN_IMAGE',
	portal: ['PORTAL_IMAGE', 'PORTAL_ANSWERS_IMAGE'],
	console: 'CONSOLE_IMAGE',
};

/**
 * @typedef {import('./layout.mjs').Layout} Layout
 * @typedef {import('./checks.mjs').Facts} Facts
 * @typedef {import('./checks.mjs').Finding} Finding
 * @typedef {{ part: string, server: string, port: number, names: string[] }} Outbound
 * @typedef {{ part: string, port: number, from: string[] }} Inbound
 * @typedef {{ name: string, region: string, size: string, volume: number | null, parts: string[], edge: boolean,
 *   link: boolean, leaving: boolean, forwards: string[], services: string[], outbound: Outbound[], inbound: Inbound[],
 *   aliases: Record<string, string[]>, certificate: string[], secrets: string[], images: string[],
 *   env: Record<string, string>, dataVolume: string | null, memory: import('./memory.mjs').ServerMemory | null,
 *   checkedBy: string[], backups: string[], sentinel: boolean }} ServerPlan
 *   memory: each container's ceiling on the server and the release.env settings for them (memory.mjs)
 *   checkedBy: the servers whose watchers ask this server's edge each part's readiness (its private health listener)
 *   backups: `<service>:<name>:<port>` for each public part this server runs that other servers run too: its edge's
 *   backup list (the other servers' copies, through the link)
 *   sentinel: this server runs one of Redis's three Sentinels
 * @typedef {{ server: string, host: string, port: number, neverLeads: boolean }} Member
 * @typedef {{ kind: string, words: string }} Change
 * @typedef {{ part: string, from: string, to: string, phase: 'join' | 'switch' }} Moving
 * @typedef {{ environment: string, source: 'file' | 'default', multi: boolean, servers: ServerPlan[],
 *   waves: { name: string, servers: string[] }[], changes: Change[], dns: { part: string, host: string, from: string,
 *   to: string }[], findings: Finding[], notes: string[], verdict: 'go' | 'stop', searchKeyUid: string | null,
 *   moving: Moving | null, scaling: import('./scaling.mjs').Scaling, members: Member[],
 *   redises: Member[], sentinels: { server: string, host: string, port: number }[] }} Plan
 *   redises: Redis's copies in the layout's order (the first is the main at the start); sentinels: its three Sentinels
 *   scaling: the layout's resolved scaling block (scaling.mjs); each server's release carries its own part of it
 *   members: the database's members in the layout's order, each with its port (parts.mjs mongoMembers)
 */

/** @param {string[]} names */
const unique = (names) => [...new Set(names)];

/**
 * @param {Layout} layout
 * @param {{ facts?: Facts, previous?: Layout | null, moving?: Moving | null }} [context]
 *   moving: a data part on two servers while move-part.sh moves it (applyMove)
 * @returns {Plan}
 */
export function buildPlan(layout, { facts = {}, previous = null, moving = null } = {}) {
	const env = layout.environment;
	const where = placements(layout);
	const before = previous ? placements(previous) : new Map();
	const multi = layout.servers.length > 1;

	// A server that served a public part in the last release keeps forwarding it for one release, so visitors whose
	// DNS still names it are served while Cloudflare's record moves (brief A6: "switch the edge").
	/** @type {Map<string, string[]>} */
	const forwarding = new Map();
	/** @type {Plan['dns']} */
	const dns = [];
	for (const [part, from] of before) {
		const to = where.get(part);
		if (!isPublic(part) || !to || to === from) continue;
		forwarding.set(from, [...(forwarding.get(from) ?? []), part]);
		dns.push({ part, host: /** @type {string} */ (PARTS[part].host), from, to });
	}
	// Servers that left the layout: one that served a public part forwards it for this release; the others only
	// have their parts stopped (the retire wave).
	const leaving = (previous?.servers ?? [])
		.filter((server) => !layout.servers.some((other) => other.name === server.name))
		.map((server) => ({ ...server, parts: [] }));
	const all = [...layout.servers, ...leaving];
	const linked = layout.servers.length + leaving.filter((server) => forwarding.has(server.name)).length > 1;
	// A database of several members (F-MONGO-SET): each server that uses it, or runs a member, reaches every other
	// member by its own name and port, and the apps name them all (MONGODB_HOSTS).
	const members = mongoMembers(layout.servers, env);
	const set = members.length > 1;
	if (set && moving?.part === 'mongo') {
		throw new LayoutError('A database of several members changes by adding and removing members, not by a move.');
	}
	// Several search copies (F-MEILI, R2-D): each on a server of its own and its own port; the apps reach every one,
	// their own server's first (MEILISEARCH_HOSTS).
	const searches = copiesOnServers('search', layout.servers, env);
	const searchSet = searches.length > 1;
	if (searchSet && moving?.part === 'search') {
		throw new LayoutError('Several search copies change by adding and removing copies, not by a move.');
	}
	// Redis with standbys (owner pick R3-D a): the main and each standby on a server of its own and its own port, and
	// three Sentinels on three servers (sentinelServers), each with its own port too. The apps ask the Sentinels for
	// the main (REDIS_SENTINELS); every Redis copy and Sentinel reaches the others by name through the link.
	const redises = copiesOnServers('redis', layout.servers, env);
	const redisSet = redises.length > 1;
	if (redisSet && moving?.part === 'redis') {
		throw new LayoutError('Redis with standbys changes by adding and removing standbys, not by a move.');
	}
	const sentinels = sentinelServers(layout.servers).map((name, place) => ({
		server: name,
		host: memberName('sentinel', name, env),
		port: /** @type {number} */ (PARTS.sentinel.port) + place,
	}));

	/** @type {ServerPlan[]} */
	const servers = all.map((server) => {
		const isLeaving = leaving.includes(server);
		const forwards = forwarding.get(server.name) ?? [];
		// Every server of a shop environment reaches the API, whose operations address holds the environment's change
		// lock that each deploy, restart, scale, traffic change and move on it takes first (F-GLOBAL-LOCK).
		const lock = SHOP_ENVIRONMENTS.includes(env) && !isLeaving ? ['api'] : [];
		const needs = unique([...server.parts.flatMap((part) => PARTS[part].needs), ...forwards, ...lock]);
		// An app or web part may run on several servers (R3-E d): a server that needs it and runs none reaches every
		// one of them through its link; a server that runs it reaches the others' as its edge's backup (below).
		const homesOf = (/** @type {string} */ part) =>
			DATA_PARTS.includes(part)
				? [/** @type {string} */ (where.get(part))]
				: layout.servers.filter((one) => one.parts.includes(part)).map((one) => one.name);
		/** @type {Outbound[]} */
		const outbound = needs
			.filter(
				(part) =>
					where.has(part) &&
					!server.parts.includes(part) &&
					!(set && part === 'mongo') &&
					!(searchSet && part === 'search') &&
					!(redisSet && part === 'redis'),
			)
			.flatMap((part) =>
				homesOf(part).map((home) => ({
					part,
					server: home,
					port: /** @type {number} */ (PARTS[part].port),
					// A public part's Compose name too, so the edge's fixed routes (http://api:4000) reach it unchanged.
					names: [...(isPublic(part) ? PARTS[part].services.slice(0, 1) : []), internalName(part, env)],
				})),
			);
		// The other servers' copies of a public part this server runs: its edge's backup, by the part's internal name
		// only, so the Compose name keeps meaning this server's own copies.
		/** @type {string[]} */
		const backups = [];
		for (const part of server.parts.filter(isPublic)) {
			const others = homesOf(part).filter((home) => home !== server.name);
			for (const home of others) {
				outbound.push({
					part,
					server: home,
					port: /** @type {number} */ (PARTS[part].port),
					names: [internalName(part, env)],
				});
			}
			if (others.length > 0) {
				backups.push(`${PARTS[part].services[0]}:${internalName(part, env)}:${PARTS[part].port}`);
			}
		}
		if (set && (needs.includes('mongo') || server.parts.includes('mongo'))) {
			for (const member of members) {
				if (member.server === server.name) continue;
				outbound.push({ part: 'mongo', server: member.server, port: member.port, names: [member.host] });
			}
		}
		if (searchSet && needs.includes('search')) {
			for (const copy of searches) {
				if (copy.server === server.name) continue;
				outbound.push({ part: 'search', server: copy.server, port: copy.port, names: [copy.host] });
			}
		}
		const sentinel = sentinels.some((one) => one.server === server.name);
		// The apps reach every Redis copy and every Sentinel; each copy reaches the others (a standby follows whichever
		// is the main); each Sentinel reaches every copy and the other Sentinels.
		if (redisSet && (needs.includes('redis') || server.parts.includes('redis') || sentinel)) {
			for (const copy of redises) {
				if (copy.server === server.name) continue;
				outbound.push({ part: 'redis', server: copy.server, port: copy.port, names: [copy.host] });
			}
		}
		if (redisSet && (needs.includes('redis') || sentinel)) {
			for (const one of sentinels) {
				if (one.server === server.name) continue;
				outbound.push({ part: 'sentinel', server: one.server, port: one.port, names: [one.host] });
			}
		}
		const edge = server.parts.some(isPublic) || forwards.length > 0;
		const link = linked && (!isLeaving || forwards.length > 0);
		/** @type {Record<string, string[]>} */
		const aliases = {};
		if (multi) {
			for (const part of DATA_PARTS) {
				if (server.parts.includes(part)) {
					aliases[PARTS[part].services[0]] = [internalName(part, env), memberName(part, server.name, env)];
				}
			}
		}
		if (sentinel) aliases['redis-sentinel'] = [memberName('sentinel', server.name, env)];
		const services = [
			...server.parts.flatMap((part) => PARTS[part].services),
			...(sentinel ? PARTS.sentinel.services : []),
			...(edge ? ['edge'] : []),
			...(link ? ['link'] : []),
		];
		const secrets = unique([
			...server.parts.flatMap((part) => PARTS[part].secrets),
			...(sentinel ? PARTS.sentinel.secrets : []),
			...(edge ? EDGE_SECRETS : []),
			...(server.parts.includes('mongo') && multi ? ['data.env'] : []),
		]);
		const images = unique([...server.parts.flatMap((part) => PART_IMAGES[part] ?? []), 'OPS_IMAGE']);
		/** @type {Record<string, string>} */
		const appEnv = {};
		if (multi && (server.parts.includes('api') || server.parts.includes('worker'))) {
			appEnv.MONGODB_HOST = internalName('mongo', env);
			if (set) appEnv.MONGODB_HOSTS = members.map((member) => `${member.host}:${member.port}`).join(',');
			if (redisSet) {
				appEnv.REDIS_SENTINELS = sentinels.map((one) => `${one.host}:${one.port}`).join(',');
				appEnv.REDIS_MASTER_NAME = REDIS_MASTER;
			} else {
				appEnv.REDIS_HOST = internalName('redis', env);
			}
			appEnv.MEILISEARCH_HOST = `http://${internalName('search', env)}:${PARTS.search.port}`;
			if (searchSet) {
				const own = searches.filter((copy) => copy.server === server.name);
				appEnv.MEILISEARCH_HOSTS = [...own, ...searches.filter((copy) => !own.includes(copy))]
					.map((copy) => `http://${copy.host}:${copy.port}`)
					.join(',');
			}
		}
		return {
			name: server.name,
			region: server.region,
			size: server.size,
			volume: server.volume,
			parts: [...server.parts],
			edge,
			link,
			leaving: isLeaving,
			forwards,
			services,
			outbound,
			inbound: [],
			aliases,
			certificate: [],
			secrets,
			images,
			env: appEnv,
			dataVolume:
				server.volume !== null && server.parts.some((part) => DATA_PARTS.includes(part))
					? dataVolumePath(env, server.name)
					: null,
			memory: null,
			sentinel,
			checkedBy:
				multi && edge && !isLeaving
					? layout.servers.map((other) => other.name).filter((name) => name !== server.name)
					: [],
			backups,
		};
	});

	if (moving) applyMove(servers, moving, env);
	// After a move's extra copy is placed, so its server's memory counts it; parts the scaler changes at their maximum.
	const peaks = peakCopies(layout.copies, layout.scaling);
	for (const server of servers) {
		server.memory = serverMemory(server, {
			copies: peaks,
			edge: server.edge,
			link: server.link,
			// The scaler runs where a part that scales runs, and on every server of several for its watcher (R3-E d).
			scaler: !server.leaving && (multi || server.parts.some((part) => SCALED_PARTS.includes(part))),
			sentinel: server.sentinel,
		});
	}
	for (const server of servers) {
		for (const out of server.outbound) {
			const target = /** @type {ServerPlan} */ (servers.find((other) => other.name === out.server));
			const entry = target.inbound.find((item) => item.part === out.part);
			if (entry) entry.from.push(server.name);
			else target.inbound.push({ part: out.part, port: out.port, from: [server.name] });
		}
	}
	for (const server of servers) {
		if (!server.link) continue;
		server.certificate = unique([
			serverName(server.name, env),
			...server.inbound.map((item) => internalName(item.part, env)),
			...DATA_PARTS.filter((part) => server.services.includes(PARTS[part].services[0])).map((part) =>
				memberName(part, server.name, env),
			),
			...(server.sentinel ? [memberName('sentinel', server.name, env)] : []),
		]);
	}

	const named = (/** @type {(server: ServerPlan) => boolean} */ test) =>
		servers.filter(test).map((server) => server.name);
	const appsFirst = named((server) => server.parts.includes('api') || server.parts.includes('worker'));
	const waves = [
		{
			name: 'data',
			servers: named((server) => server.sentinel || server.parts.some((part) => DATA_PARTS.includes(part))),
		},
		// The release steps once, from the first server that runs the API.
		{ name: 'steps', servers: named((server) => server.parts.includes('api')).slice(0, 1) },
		{ name: 'apps', servers: appsFirst },
		{
			name: 'apps',
			servers: named(
				(server) =>
					!appsFirst.includes(server.name) &&
					server.parts.some((part) => ['shop', 'admin', 'portal', 'console'].includes(part)),
			),
		},
		{ name: 'edges', servers: named((server) => server.edge) },
		{ name: 'retire', servers: named((server) => server.leaving && server.services.length === 0) },
	].filter((wave) => wave.servers.length > 0);

	/** @type {Change[]} */
	const changes = [];
	if (previous) {
		for (const server of layout.servers) {
			if (!previous.servers.some((other) => other.name === server.name)) {
				changes.push({ kind: 'new-server', words: `${server.name} is new: ${list(server.parts)}.` });
			}
		}
		for (const server of previous.servers) {
			if (layout.servers.some((other) => other.name === server.name)) continue;
			changes.push({
				kind: 'server-leaves',
				words: forwarding.has(server.name)
					? `${server.name} leaves the layout; for this release it only forwards ${list(forwarding.get(server.name) ?? [])}.`
					: `${server.name} leaves the layout; its parts stop.`,
			});
		}
		for (const [part, from] of before) {
			const to = where.get(part);
			if (!to) changes.push({ kind: 'part-removed', words: `${part} no longer runs (it ran on ${from}).` });
			else if (to !== from) {
				changes.push({
					kind: DATA_PARTS.includes(part) ? 'data-move' : 'part-moves',
					words: DATA_PARTS.includes(part)
						? `${part} moves ${from} → ${to} (its own move job, before the deploy).`
						: `${part} moves ${from} → ${to}: it starts on ${to}, then stops on ${from}.`,
				});
			}
		}
		for (const [part, to] of where) {
			if (!before.has(part)) changes.push({ kind: 'part-added', words: `${part} is new, on ${to}.` });
		}
		for (const part of PLACEABLE) {
			const was = copiesOf(previous.copies, part);
			const now = copiesOf(layout.copies, part);
			if (was !== now) changes.push({ kind: 'copies', words: `${part}: ${was} → ${now} copies.` });
		}
		const scaled = (/** @type {Layout} */ one) => describeScaling(serverScaling(one.scaling, PLACEABLE));
		if (scaled(previous) !== scaled(layout)) {
			changes.push({ kind: 'scaling', words: `Scaling: ${scaled(previous)} → ${scaled(layout)}.` });
		}
	}
	for (const item of dns) {
		changes.push({
			kind: 'dns',
			words: `Point ${item.host} at ${item.to} in Cloudflare; ${item.from} forwards it until the next release.`,
		});
	}
	for (const server of servers) {
		for (const out of server.outbound) {
			changes.push({
				kind: 'link',
				words: `${server.name} reaches ${out.part} on ${out.server} as ${internalName(out.part, env)} (port ${out.port}, TLS).`,
			});
		}
	}

	const { findings, notes } = runChecks(layout, { facts, previous });
	// A layout file that does not fit is refused as it is read. Today's own arrangement is not read, so it is stopped here.
	const fits = servers.every((server) => server.services.length === 0 || server.memory?.fits !== false);
	return {
		environment: env,
		source: layout.source,
		multi,
		servers,
		waves,
		changes,
		dns,
		findings,
		notes,
		verdict: fits ? verdictOf(findings, layout) : 'stop',
		// The API's search key has a fixed id wherever search runs, so every copy with the same master key accepts it.
		searchKeyUid: where.has('search') ? searchKeyUid(env) : null,
		moving,
		scaling: layout.scaling,
		members,
		redises,
		sentinels,
	};
}

/**
 * A data part on two servers while it moves (brief A6; move-part.sh). `join`: the layout is the live one, and a new
 * copy starts on `to` and follows the copy on `from`. `switch`: the layout is the new one, the part's name points at
 * `to`, and the old copy on `from` stays, following it, until the move is kept. The copy that does not hold the
 * part's name answers only to its member name; the two reach each other by member names, through their links.
 * @param {ServerPlan[]} servers
 * @param {Moving} moving
 * @param {string} env
 */
export function applyMove(servers, { part, from, to, phase }, env) {
	const source = servers.find((server) => server.name === from);
	const target = servers.find((server) => server.name === to);
	if (!DATA_PARTS.includes(part) || !source || !target || source === target) {
		throw new LayoutError(`A move takes a data part between two of the layout's servers.`);
	}
	const named = phase === 'join' ? source : target;
	const extra = phase === 'join' ? target : source;
	const service = PARTS[part].services[0];
	if (!extra.parts.includes(part)) extra.parts.push(part);
	for (const name of PARTS[part].services) if (!extra.services.includes(name)) extra.services.unshift(name);
	extra.secrets = unique([...extra.secrets, ...PARTS[part].secrets, ...(part === 'mongo' ? ['data.env'] : [])]);
	extra.aliases[service] = [memberName(part, extra.name, env)];
	named.aliases[service] = [internalName(part, env), memberName(part, named.name, env)];
	for (const [server, other] of [
		[named, extra],
		[extra, named],
	]) {
		// Both servers already have a link: a plan with two servers or more gives every server one.
		if (server.volume !== null && !server.dataVolume) server.dataVolume = dataVolumePath(env, server.name);
		const port = /** @type {number} */ (PARTS[part].port);
		const name = memberName(part, other.name, env);
		const same = server.outbound.find((out) => out.server === other.name && out.port === port);
		if (same) same.names = unique([...same.names, name]);
		else server.outbound.push({ part, server: other.name, port, names: [name] });
	}
}

/**
 * The plan in words, for a log anyone may read: server names, parts and findings only.
 * @param {Plan} plan
 * @param {{ today: string }} options
 */
export function describePlan(plan, { today }) {
	const lines = [
		`Layout for ${plan.environment}: ${plan.source === 'file' ? 'its layout file' : 'no layout file, so every part on one server (today)'}.`,
	];
	for (const server of plan.servers) {
		const extra = [...(server.edge ? ['edge'] : []), ...(server.link ? ['link'] : [])];
		const parts = !server.leaving
			? list(server.parts)
			: server.forwards.length > 0
				? `forwards ${list(server.forwards)}`
				: 'leaves: its parts stop';
		lines.push(
			`  ${server.name} (${server.region}, ${server.size}${server.volume ? `, ${server.volume} GB volume` : ''}): ${parts}${extra.length ? ` + ${list(extra)}` : ''}`,
		);
		const memory = /** @type {import('./memory.mjs').ServerMemory} */ (server.memory);
		if (server.services.length > 0)
			lines.push(`    memory: ${memory.fits ? describeMemory(memory) : memory.problem}`);
		const scaling = describeScaling(serverScaling(plan.scaling, server.parts));
		if (scaling !== 'off') lines.push(`    scaling: ${scaling}`);
	}
	lines.push('Deploy order:');
	for (const wave of plan.waves) lines.push(`  ${wave.name}: ${wave.servers.join(', ')}`);
	if (plan.changes.length > 0) {
		lines.push('What this release changes:');
		for (const change of plan.changes) lines.push(`  • ${change.words}`);
	}
	lines.push('Checks:');
	if (plan.findings.length === 0) lines.push('  ✓ every guideline is met');
	for (const item of plan.findings) {
		const mark = item.level === 'stop' ? '✗ stops:' : item.accepted ? '! accepted:' : '! warns:';
		lines.push(`  ${mark} ${item.wording}`);
		if (item.accepted)
			lines.push(`      accepted by ${item.accepted.by} on ${item.accepted.date}: ${item.accepted.reason}`);
	}
	for (const note of plan.notes) lines.push(`  – ${note}`);
	const open = plan.findings.filter((item) => item.level === 'warn' && !item.accepted);
	if (plan.source === 'file' && open.length > 0) {
		lines.push(
			'To go ahead anyway, add these lines under accepted: in the layout file, with your name and reason:',
		);
		for (const item of open) lines.push(...acceptanceLines(item, today));
	}
	lines.push(plan.verdict === 'go' ? 'Plan: go.' : 'Plan: stopped. Nothing was deployed.');
	return lines;
}
