/**
 * The guideline checks (Servers Anywhere brief A10), the same code for the pull request's plan, deploy-layout.sh
 * and the Release Console's Layout screen. A finding's wording names servers, parts and regions only, never an
 * address, so it can sit in a public log and, word for word, in the layout's `accepted:` list.
 *
 * Facts the layout file cannot know come from outside, each optional: whether a server's /servers folder and
 * PRIVATE_IP exist and whether it answers (read from Infisical and over SSH), where each data part runs now, its
 * data size, each server's free disk, last week's memory peaks. A check whose facts are missing says so in a note
 * and finds nothing.
 */
import { CHECKS } from './checks-list.mjs';
import { placements } from './layout.mjs';
import {
	DATA_PARTS,
	PARTS,
	REQUIRED_SHOP_PARTS,
	SHOP_ENVIRONMENTS,
	TOOL_PARTS,
	copiesOf,
	copiesOnServers,
	memoryOfSize,
	mongoMembers,
} from './parts.mjs';

/**
 * @typedef {import('./layout.mjs').Layout} Layout
 * @typedef {import('./layout.mjs').Acceptance} Acceptance
 * @typedef {{ folder?: boolean, address?: boolean, reachable?: boolean, diskFreeGb?: number }} ServerFacts
 * @typedef {{ servers?: Record<string, ServerFacts>, running?: Record<string, string>,
 *   dataSizeGb?: Record<string, number>, peaksMb?: Record<string, number> }} Facts
 * @typedef {{ check: string, level: 'stop' | 'warn', wording: string, why: string, accepted: Acceptance | null }} Finding
 */

/** "a", "a and b", "a, b and c". @param {string[]} words */
export function list(words) {
	return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** @param {number} mb */
const gb = (mb) => `${Number((mb / 1024).toFixed(1))} GB`;

/**
 * @param {string} check
 * @param {string} wording
 * @returns {Finding}
 */
function finding(check, wording) {
	return { check, level: CHECKS[check].level, wording, why: CHECKS[check].why, accepted: null };
}

/**
 * Every finding for one layout, stops first, then warnings with their acceptance when the layout holds one.
 * @param {Layout} layout
 * @param {{ facts?: Facts, previous?: Layout | null }} [context]
 * @returns {{ findings: Finding[], notes: string[] }}
 */
export function runChecks(layout, { facts = {}, previous = null } = {}) {
	/** @type {Finding[]} */
	const found = [];
	/** @type {string[]} */
	const notes = [];
	const where = placements(layout);
	const serverOf = (/** @type {string} */ name) => layout.servers.find((server) => server.name === name);
	const multi = layout.servers.length > 1;

	// Stops. The database's members and the search copies, one per server, are counted by their own checks; an app or
	// web part may run on several servers (R3-E d), each with its own copies.
	for (const part of Object.keys(PARTS)) {
		const on = layout.servers.filter((server) => server.parts.includes(part)).map((server) => server.name);
		if (on.length > 1 && !PARTS[part].copies.members && !['app', 'web'].includes(PARTS[part].kind)) {
			found.push(finding('part-twice', `${part} is placed on ${list(on)}.`));
		}
	}
	found.push(...memberFindings(layout, previous));
	const searches = copiesOnServers('search', layout.servers, layout.environment).map((copy) => copy.server);
	const searchCopies = copiesOf(layout.copies, 'search');
	if (searches.length > 0 && searches.length !== searchCopies) {
		found.push(
			finding(
				'search-copies',
				`search is placed on ${list(searches)}, but copies.search is ${searchCopies}: each search copy runs on a server of its own.`,
			),
		);
	}
	// Redis's main copy and its standbys, each on a server of its own; standbys need three Sentinels on three servers.
	const redises = copiesOnServers('redis', layout.servers, layout.environment).map((copy) => copy.server);
	const redisCopies = copiesOf(layout.copies, 'redis');
	if (redises.length > 0 && redises.length !== redisCopies) {
		found.push(
			finding(
				'redis-copies',
				`redis is placed on ${list(redises)}, but copies.redis is ${redisCopies}: the main Redis and each standby run on a server of their own.`,
			),
		);
	}
	if (Math.max(redises.length, redisCopies) > 1 && layout.servers.length < 3) {
		found.push(
			finding(
				'redis-copies',
				`Redis standbys need three Sentinels on three servers, and the layout has ${layout.servers.length}.`,
			),
		);
	}
	if (SHOP_ENVIRONMENTS.includes(layout.environment)) {
		for (const part of REQUIRED_SHOP_PARTS) {
			if (!where.has(part)) found.push(finding('part-missing', `${part} is not placed on any server.`));
		}
	}
	const serverFacts = facts.servers;
	if (!serverFacts) notes.push("Not checked: the servers' /servers folders and whether they answer.");
	for (const server of layout.servers) {
		const known = serverFacts?.[server.name];
		if (serverFacts && (!known || known.folder === false)) {
			found.push(finding('server-folder', `${server.name} has no /servers/${server.name} folder in Infisical.`));
			continue;
		}
		if (multi && known?.address === false) {
			found.push(finding('server-address', `${server.name} has no PRIVATE_IP in /servers/${server.name}.`));
		}
		if (known?.reachable === false) found.push(finding('server-unreachable', `${server.name} cannot be reached.`));
	}
	if (!facts.running) notes.push('Not checked: where the database, Redis and search run now.');
	// A database of several members, or several search copies (now or before), change by adding and removing copies,
	// never by a move.
	const several = (/** @type {string} */ part) =>
		[layout, previous].some((one) => one !== null && copiesOnServers(part, one.servers, '').length > 1);
	for (const part of DATA_PARTS) {
		const target = where.get(part);
		const now = facts.running?.[part];
		if (!target || !now || now === target || several(part)) continue;
		found.push(
			finding(
				'data-move',
				`${part} runs on ${now}, but the layout puts it on ${target}: move it first (the Deploy workflow's move action, part ${part}).`,
			),
		);
		const free = serverFacts?.[target]?.diskFreeGb;
		const size = facts.dataSizeGb?.[part];
		if (free !== undefined && size !== undefined && free < size * 1.5) {
			found.push(
				finding(
					'move-disk',
					`${target} has ${free} GB free; ${part} needs 1.5 × ${size} GB = ${Number((size * 1.5).toFixed(1))} GB.`,
				),
			);
		}
	}
	if (previous) {
		for (const server of layout.servers) {
			const before = previous.servers.find((other) => other.name === server.name);
			if (!before || (before.volume === null) === (server.volume === null)) continue;
			const kept = DATA_PARTS.filter((part) => before.parts.includes(part) && server.parts.includes(part));
			if (kept.length === 0) continue;
			const change = server.volume === null ? 'lose its volume' : 'get a volume';
			found.push(
				finding(
					'volume-change',
					`${server.name} would ${change} while it runs ${list(kept)}: move ${kept.length > 1 ? 'them' : 'it'} to a server with the right volume instead.`,
				),
			);
		}
	}

	// Warnings.
	const regionOf = (/** @type {string} */ part) => serverOf(/** @type {string} */ (where.get(part)))?.region;
	/** @type {Map<string, { app: string[], data: string[] }>} */
	const pairs = new Map();
	for (const app of ['api', 'worker']) {
		for (const data of DATA_PARTS) {
			if (!where.has(app) || !where.has(data) || regionOf(app) === regionOf(data)) continue;
			const key = `${where.get(app)}|${where.get(data)}`;
			const pair = pairs.get(key) ?? { app: [], data: [] };
			if (!pair.app.includes(app)) pair.app.push(app);
			if (!pair.data.includes(data)) pair.data.push(data);
			pairs.set(key, pair);
		}
	}
	for (const [key, pair] of pairs) {
		const [appServer, dataServer] = key.split('|');
		found.push(
			finding(
				'api-db-same-region',
				`${list(pair.app)} on ${appServer} (${serverOf(appServer)?.region}) and ${list(pair.data)} on ${dataServer} (${serverOf(dataServer)?.region}) would be in different regions.`,
			),
		);
	}
	if (where.has('shop') && where.has('api') && regionOf('shop') !== regionOf('api')) {
		found.push(
			finding(
				'shop-api-same-region',
				`shop on ${where.get('shop')} (${regionOf('shop')}) and api on ${where.get('api')} (${regionOf('api')}) would be in different regions.`,
			),
		);
	}
	if (layout.environment === 'production' && where.has('console')) {
		const server = /** @type {import('./layout.mjs').LayoutServer} */ (
			serverOf(/** @type {string} */ (where.get('console')))
		);
		const beside = server.parts.filter((part) => !TOOL_PARTS.includes(part));
		if (beside.length > 0) {
			found.push(
				finding('console-with-shop', `console runs on ${server.name} beside production's ${list(beside)}.`),
			);
		}
	}
	if (!facts.peaksMb) notes.push("Not checked: the servers' memory against last week's peaks (no figures yet).");
	for (const server of layout.servers) {
		const memory = memoryOfSize(server.size);
		const peaks = facts.peaksMb;
		if (!peaks) continue;
		if (memory === null) {
			notes.push(`Not checked: ${server.name}'s memory (its size ${server.size} names none).`);
			continue;
		}
		const used = server.parts.reduce((sum, part) => sum + (peaks[part] ?? 0), 0);
		if (used > memory) {
			found.push(
				finding(
					'server-memory',
					`${server.name} has ${gb(memory)}; its parts used ${gb(used)} at peak last week.`,
				),
			);
		}
	}
	for (const part of /** @type {const} */ (['api', 'shop'])) {
		if (where.has(part) && layout.copies[part] === 1) {
			found.push(finding('copies-one', `One copy of ${part === 'api' ? 'the API' : 'the shop'} instead of two.`));
		}
	}
	for (const server of layout.servers) {
		const data = DATA_PARTS.filter((part) => server.parts.includes(part));
		if (data.length > 0 && server.volume === null) {
			found.push(
				finding(
					'data-volume',
					`${list(data)} on ${server.name} would sit on a server with no attached volume.`,
				),
			);
		}
	}

	// Acceptances: a warning is accepted by its id and its exact words; one whose warning is gone has ended.
	for (const item of found) {
		if (item.level !== 'warn') continue;
		item.accepted =
			layout.accepted.find((entry) => entry.check === item.check && entry.warning === item.wording) ?? null;
	}
	for (const entry of layout.accepted) {
		if (found.some((item) => item.accepted === entry)) continue;
		found.push(
			finding(
				'acceptance-ended',
				`The accepted ${entry.check} warning no longer applies: remove it from accepted (it said "${entry.warning}").`,
			),
		);
	}
	const order = (/** @type {Finding} */ item) => (item.level === 'stop' ? 0 : 1);
	return { findings: found.sort((a, b) => order(a) - order(b)), notes };
}

/**
 * The database's members (F-MONGO-SET): as many servers as copies.mongo, each member marked `neverLeads` running one,
 * at least two able to lead in a set; against the live release's layout, at least one of today's members kept, and
 * each kept member on the port it has today (its place in the layout's order of members).
 * @param {Layout} layout
 * @param {Layout | null} previous
 * @returns {Finding[]}
 */
export function memberFindings(layout, previous) {
	/** @type {Finding[]} */
	const out = [];
	const members = mongoMembers(layout.servers, layout.environment);
	const copies = copiesOf(layout.copies, 'mongo');
	const names = members.map((member) => member.server);
	if (members.length > 0 && members.length !== copies) {
		out.push(
			finding(
				'mongo-members',
				`mongo is placed on ${list(names)}, but copies.mongo is ${copies}: the database runs one member on each of ${copies} server${copies > 1 ? 's' : ''}.`,
			),
		);
	}
	for (const server of layout.servers) {
		if (!server.neverLeads) continue;
		if (!server.parts.includes('mongo')) {
			out.push(finding('mongo-members', `${server.name} is marked neverLeads but runs no database member.`));
		} else if (members.length === 1) {
			out.push(
				finding(
					'mongo-members',
					`${server.name} is marked neverLeads, but a database of one member always leads.`,
				),
			);
		}
	}
	const leaders = members.filter((member) => !member.neverLeads).length;
	if (members.length > 1 && leaders < 2) {
		out.push(
			finding(
				'mongo-members',
				`Only ${leaders} of the database's ${members.length} members can lead: at least two must, so mark fewer neverLeads.`,
			),
		);
	}
	if (!previous) return out;
	const before = mongoMembers(previous.servers, layout.environment);
	const kept = before.filter((member) => names.includes(member.server));
	if (before.length > 0 && members.length > 0 && Math.max(before.length, members.length) > 1 && kept.length === 0) {
		out.push(
			finding(
				'mongo-members',
				`None of today's database members (${list(before.map((member) => member.server))}) stays: keep at least one, so the new members copy its data.`,
			),
		);
	}
	for (const member of kept) {
		const now = /** @type {{ port: number }} */ (members.find((one) => one.server === member.server));
		if (now.port === member.port) continue;
		out.push(
			finding(
				'mongo-ports',
				`${member.server}'s database member would move from port ${member.port} to ${now.port}: keep today's members in their order, add new members at the end and remove them only from the end.`,
			),
		);
	}
	return out;
}

/**
 * The verdict: stop on any stop; stop on a warning not accepted in a layout file (today's arrangement, with no
 * file, predates the guidelines, so its warnings are shown and never stop it).
 * @param {Finding[]} findings
 * @param {Layout} layout
 */
export function verdictOf(findings, layout) {
	if (findings.some((item) => item.level === 'stop')) return 'stop';
	if (layout.source === 'file' && findings.some((item) => item.level === 'warn' && !item.accepted)) return 'stop';
	return 'go';
}

/**
 * The exact lines to add to `accepted:` for a warning, by hand (brief A10): `by` and `reason` are left empty, so
 * the file is refused until a person fills them in.
 * @param {Finding} item
 * @param {string} today  as 2026-12-06
 */
export function acceptanceLines(item, today) {
	const quoted = (/** @type {string} */ text) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
	return [
		`  - check: ${item.check}`,
		'    by: ""            # your name',
		`    date: ${today}`,
		'    reason: ""        # why, kept with the release',
		`    warning: ${quoted(item.wording)}`,
	];
}
