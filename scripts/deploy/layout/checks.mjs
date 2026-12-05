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
import { DATA_PARTS, PARTS, REQUIRED_SHOP_PARTS, SHOP_ENVIRONMENTS, TOOL_PARTS, memoryOfSize } from './parts.mjs';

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

	// Stops.
	for (const part of Object.keys(PARTS)) {
		const on = layout.servers.filter((server) => server.parts.includes(part)).map((server) => server.name);
		if (on.length > 1) found.push(finding('part-twice', `${part} is placed on ${list(on)}.`));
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
	for (const part of DATA_PARTS) {
		const target = where.get(part);
		const now = facts.running?.[part];
		if (!target || !now || now === target) continue;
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
