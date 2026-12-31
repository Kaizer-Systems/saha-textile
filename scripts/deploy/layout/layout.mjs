/**
 * A layout file: which server runs which parts in one environment (Servers Anywhere brief A2). It holds names only,
 * because the repository is public: addresses, host keys and private IPs live in Infisical under /servers/<name>.
 *
 *   docker/production/layouts/<environment>.yaml     the environment's layout; without one, today's arrangement:
 *                                                    every part on the environment's one server
 *
 * Kept in step with layoutSchema in packages/release-console-contracts/src/layout.ts, which the Release Console
 * checks the same file with (a test there runs both on the same files).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { REGION, SERVERS } from '../../server/servers.mjs';
import { CHECKS } from './checks-list.mjs';
import { copiesThatFit, layoutMemory } from './memory.mjs';
import { orderScaling, readScaling } from './scaling.mjs';
import {
	COMPOSE_ORDER,
	DEFAULT_COPIES,
	ENVIRONMENTS,
	PARTS,
	PLACEABLE,
	REQUIRED_SHOP_PARTS,
	TOOL_PARTS,
} from './parts.mjs';
import { LayoutError, parseYaml, yamlText } from './yaml.mjs';

/** Where the layout files live, from the repository's root. */
export const LAYOUTS_DIR = 'docker/production/layouts';

/** A server's name: lower-case letters, digits and dashes, a letter first, at most 48. */
export const SERVER_NAME = /^[a-z](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
/** A DigitalOcean region slug, such as blr1 or sgp1. */
export const REGION_SLUG = /^[a-z]{3}[0-9]$/;
/** A DigitalOcean size slug, such as s-2vcpu-4gb. */
export const SIZE_SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;
/** The day an acceptance was written. */
export const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const MAX_SERVERS = 20;
export const MAX_VOLUME_GB = 16_384;

/**
 * The tools environment's one server when it has no layout file: the $6 droplet, 1 GB with 2 GB of swap (owner, 6 Dec
 * 2026, msg 43: the console starts there and is resized to $12 later), as Create droplet's tools chip picks it.
 */
export const TOOLS_SERVER = { size: 's-1vcpu-1gb' };

/**
 * @typedef {{ name: string, region: string, size: string, parts: string[], volume: number | null,
 *   neverLeads?: boolean }} LayoutServer
 *   neverLeads: this server's database member votes but never becomes the primary (F-MONGO-SET; owner pick R3-C a)
 * @typedef {{ check: string, by: string, date: string, reason: string, warning: string }} Acceptance
 * @typedef {{ version: 1, environment: string, servers: LayoutServer[], copies: Record<string, number>,
 *   scaling: import('./scaling.mjs').Scaling, scalingFile: Record<string, unknown> | null,
 *   accepted: Acceptance[], source: 'file' | 'default' }} Layout
 *   copies: the API's and the shop's always, every other part's when the file writes it (parts.mjs copiesOf gives a
 *   part's count either way)
 *   scaling: the file's `scaling:` over the defaults (scaling.mjs); scalingFile: what the file itself wrote, written
 *   back as it was by emitLayout
 */

/** @param {unknown} value */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {Record<string, unknown>} object @param {string[]} allowed @param {string} where @param {string[]} problems */
function onlyKeys(object, allowed, where, problems) {
	for (const key of Object.keys(object)) {
		if (!allowed.includes(key)) problems.push(`${where}: ${key} is not a setting a layout knows.`);
	}
}

/** @param {unknown} value @param {number} min @param {number} max */
const isWhole = (value, min, max) => Number.isInteger(value) && Number(value) >= min && Number(value) <= max;

/**
 * @param {string} name
 * @param {unknown} raw
 * @param {string} environment
 * @param {string[]} problems
 * @returns {LayoutServer | null}
 */
function readServer(name, raw, environment, problems) {
	const where = `Server ${name}`;
	if (!SERVER_NAME.test(name)) {
		problems.push(`${where}: a server name uses lower-case letters, digits and dashes, starting with a letter.`);
	}
	if (!isObject(raw)) {
		problems.push(`${where}: write its region, size and parts in { }.`);
		return null;
	}
	const server = /** @type {Record<string, unknown>} */ (raw);
	onlyKeys(server, ['region', 'size', 'parts', 'volume', 'neverLeads'], where, problems);
	if (typeof server.region !== 'string' || !REGION_SLUG.test(server.region)) {
		problems.push(`${where}: region must be a DigitalOcean region such as blr1.`);
	}
	if (typeof server.size !== 'string' || !SIZE_SLUG.test(server.size)) {
		problems.push(`${where}: size must be a DigitalOcean size such as s-2vcpu-4gb.`);
	}
	if (server.volume !== undefined && !isWhole(server.volume, 1, MAX_VOLUME_GB)) {
		problems.push(
			`${where}: volume is the attached volume's size in GB, a whole number from 1 to ${MAX_VOLUME_GB}.`,
		);
	}
	if (server.neverLeads !== undefined && typeof server.neverLeads !== 'boolean') {
		problems.push(`${where}: neverLeads is true or false.`);
	}
	/** @type {string[]} */
	const parts = [];
	if (!Array.isArray(server.parts) || server.parts.length === 0) {
		problems.push(`${where}: parts must list at least one part, such as [api, worker].`);
	} else {
		for (const part of server.parts) {
			if (part === 'edge') {
				problems.push(`${where}: leave edge out; every server that serves a public host gets one by itself.`);
			} else if (typeof part !== 'string' || !PLACEABLE.includes(part)) {
				problems.push(`${where}: ${String(part)} is not a part. The parts are ${PLACEABLE.join(', ')}.`);
			} else if (parts.includes(part)) {
				problems.push(`${where}: ${part} is listed twice.`);
			} else if (environment === 'tools' && !TOOL_PARTS.includes(part)) {
				problems.push(`${where}: the tools environment runs only ${TOOL_PARTS.join(' and ')}, not ${part}.`);
			} else {
				parts.push(part);
			}
		}
	}
	return {
		name,
		region: String(server.region),
		size: String(server.size),
		parts,
		volume: typeof server.volume === 'number' ? server.volume : null,
		...(server.neverLeads === true ? { neverLeads: true } : {}),
	};
}

/**
 * @param {unknown} raw
 * @param {string[]} problems
 * @returns {Acceptance[]}
 */
function readAccepted(raw, problems) {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) {
		problems.push('accepted must be a list (accepted: [] when none).');
		return [];
	}
	/** @type {Acceptance[]} */
	const out = [];
	for (const [index, entry] of raw.entries()) {
		const where = `Accepted warning ${index + 1}`;
		if (!isObject(entry)) {
			problems.push(`${where}: write check, by, date, reason and warning.`);
			continue;
		}
		const item = /** @type {Record<string, unknown>} */ (entry);
		onlyKeys(item, ['check', 'by', 'date', 'reason', 'warning'], where, problems);
		const before = problems.length;
		if (typeof item.check !== 'string' || CHECKS[item.check]?.level !== 'warn') {
			problems.push(`${where}: check must name a warning: ${warningIds().join(', ')}.`);
		}
		if (typeof item.by !== 'string' || item.by.trim().length === 0 || item.by.length > 60) {
			problems.push(`${where}: by names who accepted it (at most 60 characters).`);
		}
		if (typeof item.date !== 'string' || !DAY.test(item.date)) {
			problems.push(`${where}: date is the day it was accepted, as 2026-12-06.`);
		}
		if (typeof item.reason !== 'string' || item.reason.trim().length < 3 || item.reason.length > 500) {
			problems.push(`${where}: reason says why, in 3 to 500 characters.`);
		}
		if (typeof item.warning !== 'string' || item.warning.length === 0 || item.warning.length > 600) {
			problems.push(`${where}: warning is the warning's exact words, as the plan printed them.`);
		}
		if (problems.length > before) continue;
		const accepted = /** @type {Acceptance} */ (item);
		if (out.some((other) => other.check === accepted.check && other.warning === accepted.warning)) {
			problems.push(`${where}: the same warning is accepted twice.`);
			continue;
		}
		out.push({
			check: accepted.check,
			by: accepted.by,
			date: accepted.date,
			reason: accepted.reason,
			warning: accepted.warning,
		});
	}
	return out;
}

/** The ids of the checks that warn (and so can be accepted). */
export function warningIds() {
	return Object.keys(CHECKS).filter((id) => CHECKS[id].level === 'warn');
}

/** "1, 3 or 5", or "a whole number from 1 to 4" for a run with no gap (a part's counts are never one number here). @param {number[]} counts */
function countWords(counts) {
	const run = counts.every((count, index) => count === counts[0] + index);
	return run
		? `a whole number from ${counts[0]} to ${counts.at(-1)}`
		: `${counts.slice(0, -1).join(', ')} or ${counts.at(-1)}`;
}

/**
 * The copies a file writes (droplet brief R2-C): every part's, each within its own counts. A part whose copies each
 * need a server of their own takes only 1 until servers share parts, and a fixed part only 1; the database's copies are
 * its members, each on a server of its own (the plan check `mongo-members` counts the servers).
 * @param {Record<string, unknown>} given
 * @param {string[]} problems
 */
function readCopies(given, problems) {
	/** @type {Record<string, number>} */
	const copies = { ...DEFAULT_COPIES };
	for (const [part, value] of Object.entries(given)) {
		if (part === 'edge') {
			problems.push('copies: leave edge out; every server that serves a public host runs one edge.');
			continue;
		}
		if (!PLACEABLE.includes(part)) {
			problems.push(`copies: ${part} is not a setting a layout knows.`);
			continue;
		}
		const rule = PARTS[part].copies;
		if (rule.fixed && value !== 1) {
			problems.push(`copies.${part} is always 1: ${rule.fixed}.`);
		} else if (typeof value !== 'number' || !rule.counts.includes(value)) {
			problems.push(`copies.${part} must be ${countWords(rule.counts)}.`);
		} else {
			copies[part] = value;
		}
	}
	return copies;
}

/**
 * Checks a parsed layout file's shape, and that each server can hold its parts' memory with their copies
 * (memory.mjs): a count that does not fit is refused before it runs (droplet brief R2-C). Rules that need the
 * servers' facts (a part placed twice, a missing part, regions) are the guideline checks (checks.mjs).
 * @param {unknown} raw
 * @param {{ environment?: string, fit?: boolean }} [expect]
 *   fit: false for a layout that already ran (the live release's), which is read as it is
 * @returns {{ layout: Layout | null, problems: string[] }}
 */
export function validateLayout(raw, expect = {}) {
	/** @type {string[]} */
	const problems = [];
	if (!isObject(raw)) return { layout: null, problems: ['A layout file holds version, environment and servers.'] };
	const file = /** @type {Record<string, unknown>} */ (raw);
	onlyKeys(file, ['version', 'environment', 'servers', 'copies', 'scaling', 'accepted'], 'The layout', problems);
	if (file.version !== 1) problems.push('version must be 1.');
	const environment = typeof file.environment === 'string' ? file.environment : '';
	if (!ENVIRONMENTS.includes(environment)) {
		problems.push(`environment must be one of ${ENVIRONMENTS.join(', ')}.`);
	} else if (expect.environment && environment !== expect.environment) {
		problems.push(`This is ${expect.environment}'s layout file, but it says environment: ${environment}.`);
	}
	/** @type {LayoutServer[]} */
	const servers = [];
	if (!isObject(file.servers) || Object.keys(/** @type {object} */ (file.servers)).length === 0) {
		problems.push('servers must name at least one server.');
	} else {
		const entries = Object.entries(/** @type {Record<string, unknown>} */ (file.servers));
		if (entries.length > MAX_SERVERS) problems.push(`A layout holds at most ${MAX_SERVERS} servers.`);
		for (const [name, value] of entries) {
			const server = readServer(name, value, environment, problems);
			if (server) servers.push(server);
		}
	}
	let copies = { ...DEFAULT_COPIES };
	if (file.copies !== undefined) {
		if (!isObject(file.copies)) problems.push('copies must be written as api: 2 and shop: 2.');
		else copies = readCopies(/** @type {Record<string, unknown>} */ (file.copies), problems);
	}
	const scaling = readScaling(file.scaling, { environment, copies }, problems);
	const accepted = readAccepted(file.accepted, problems);
	if (problems.length > 0) return { layout: null, problems };
	/** @type {Layout} */
	const layout = {
		version: 1,
		environment,
		servers,
		copies,
		scaling,
		scalingFile: isObject(file.scaling) ? /** @type {Record<string, unknown>} */ (file.scaling) : null,
		accepted,
		source: 'file',
	};
	if (expect.fit !== false) {
		for (const memory of layoutMemory(layout)) if (memory.problem) problems.push(memory.problem);
		if (problems.length > 0) return { layout: null, problems };
	}
	return { layout, problems };
}

/**
 * Today's arrangement, used wherever an environment has no layout file: every part on the environment's one server,
 * named as `pnpm server:create` names it (saha-textile-<environment>), so its /servers folder is the one its agent's
 * key already lives in. The shop and the API run in two copies each where the server has room for them (production on
 * 8 GB), and in as many as fit elsewhere: one of each on 4 GB (staging and development).
 * @param {string} environment
 * @returns {Layout}
 */
export function defaultLayout(environment) {
	if (!ENVIRONMENTS.includes(environment)) {
		throw new LayoutError(`${environment} is not an environment. Use one of ${ENVIRONMENTS.join(', ')}.`);
	}
	const tools = environment === 'tools';
	const server = tools ? TOOLS_SERVER : SERVERS[/** @type {keyof typeof SERVERS} */ (environment)];
	// The size it runs at: production is made smaller and resized before it takes visitors (droplet brief SC1).
	const size = ('runsAt' in server && server.runsAt) || server.size;
	const only = {
		name: `saha-textile-${environment}`,
		region: REGION,
		size,
		parts: tools ? [...TOOL_PARTS] : [...REQUIRED_SHOP_PARTS],
		volume: null,
	};
	const copies = { ...DEFAULT_COPIES };
	const room = copiesThatFit(only, { copies, edge: true, link: false, scaler: true });
	for (const part of /** @type {const} */ (['api', 'shop'])) copies[part] = room?.[part] ?? copies[part];
	return {
		version: 1,
		environment,
		servers: [only],
		copies,
		// The environment's own modes and maximums (scaling.mjs): production on from the first day.
		scaling: readScaling(undefined, { environment, copies }, []),
		scalingFile: null,
		accepted: [],
		source: 'default',
	};
}

/**
 * Reads an environment's layout: its file when there is one, else today's arrangement.
 * @param {{ root: string, environment: string, file?: string, fit?: boolean }} options
 *   fit: false reads a layout whose memory doesn't fit (any more) as it is: for work on servers that run it already
 * @returns {{ layout: Layout | null, problems: string[], text: string }}
 */
export function loadLayout({ root, environment, file, fit = true }) {
	const path = file ?? join(root, LAYOUTS_DIR, `${environment}.yaml`);
	if (!file && !existsSync(path)) {
		const layout = defaultLayout(environment);
		return { layout, problems: [], text: emitLayout(layout) };
	}
	const text = readFileSync(path, 'utf8');
	try {
		return { ...validateLayout(parseYaml(text), { environment, fit }), text };
	} catch (error) {
		if (error instanceof LayoutError) return { layout: null, problems: [error.message], text };
		throw error;
	}
}

/**
 * A layout as the Release Console writes it: one line per server, copies, then the accepted warnings.
 * @param {Layout} layout
 */
export function emitLayout(layout) {
	const lines = [
		`# ${layout.environment}'s servers and the parts each runs (docker/production/layouts/README.md).`,
		'# Names only: addresses, host keys and private IPs live in Infisical under /servers/<name>.',
		'version: 1',
		`environment: ${layout.environment}`,
		'servers:',
	];
	for (const server of layout.servers) {
		const fields = [`region: ${server.region}`, `size: ${server.size}`, `parts: [${server.parts.join(', ')}]`];
		if (server.volume !== null) fields.push(`volume: ${server.volume}`);
		if (server.neverLeads) fields.push('neverLeads: true');
		lines.push(`  ${server.name}: { ${fields.join(', ')} }`);
	}
	lines.push('copies:');
	// The API and the shop first, as every layout holds them; then any other part the layout writes.
	const order = ['api', 'shop', ...COMPOSE_ORDER.filter((part) => part !== 'api' && part !== 'shop')];
	for (const part of order) if (layout.copies[part] !== undefined) lines.push(`  ${part}: ${layout.copies[part]}`);
	if (layout.scalingFile) {
		lines.push('scaling:');
		for (const [key, value] of Object.entries(orderScaling(layout.scalingFile))) {
			// A valid layout's parts are a mapping (readScaling refuses anything else).
			if (key === 'parts') {
				lines.push('  parts:');
				for (const [part, setting] of Object.entries(/** @type {Record<string, unknown>} */ (value)))
					lines.push(`    ${part}: ${flowText(setting)}`);
			} else {
				lines.push(`  ${key}: ${flowText(value)}`);
			}
		}
	}
	if (layout.accepted.length === 0) {
		lines.push('accepted: []');
	} else {
		lines.push('accepted:');
		for (const item of layout.accepted) {
			lines.push(
				`  - check: ${item.check}`,
				`    by: ${yamlText(item.by)}`,
				`    date: ${yamlText(item.date)}`,
				`    reason: ${yamlText(item.reason)}`,
				`    warning: ${yamlText(item.warning)}`,
			);
		}
	}
	return `${lines.join('\n')}\n`;
}

/** A value as one line of the file: `{ a: 1, b: { c: "01:30" } }`, or the text or number itself. @param {unknown} value */
function flowText(value) {
	if (!isObject(value)) return yamlText(/** @type {string | number} */ (value));
	const entries = Object.entries(/** @type {Record<string, unknown>} */ (value));
	return `{ ${entries.map(([key, item]) => `${key}: ${flowText(item)}`).join(', ')} }`;
}

/** Where each part runs in a layout. @param {Layout} layout @returns {Map<string, string>} */
export function placements(layout) {
	const out = new Map();
	for (const server of layout.servers)
		for (const part of server.parts) if (!out.has(part)) out.set(part, server.name);
	return out;
}

/** True for a part with a public host name (the edge serves it). */
export function isPublic(part) {
	return PARTS[part].host !== null;
}
