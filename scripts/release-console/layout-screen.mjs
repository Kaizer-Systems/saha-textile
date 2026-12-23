/**
 * Run › Layout's planner (layouts brief, approved 7 Dec 2026): the deploy's own layout code (scripts/deploy/layout/)
 * checks and plans the layout the console shows or the owner rearranges, so the screen, the pull request's check
 * and the deploy judge it with the same words (brief A10). The console's API loads this file itself, on the Mac and
 * on its server alike (its image carries these files: docker/release-console/Dockerfile); it sends the layout file's
 * text from GitHub, the live release's, an optional draft and the facts it read (agents, DigitalOcean), and gets
 * back the layouts in the file's shape, the plan, each server's Cloud Firewall plan and the file it would save.
 *
 * Which /servers/<name> folders exist (names only, never a value) comes from the caller's name reader: the Mac
 * helper's on the Mac, the console's machine identity on its server. Nothing here writes anything.
 */
import { digitalOceanFirewall, firewallPlan } from '../deploy/layout/firewall.mjs';
import { defaultLayout, emitLayout, validateLayout } from '../deploy/layout/layout.mjs';
import { DATA_PARTS, ENVIRONMENTS, PLACEABLE } from '../deploy/layout/parts.mjs';
import { buildPlan } from '../deploy/layout/plan.mjs';
import { LayoutError, parseYaml } from '../deploy/layout/yaml.mjs';
import { loadInventory } from '../secrets/inventory.mjs';

export class LayoutScreenError extends Error {}

/**
 * The Cloud Firewall request body of a server's plan, with Cloudflare's ranges (the console applies it), and the
 * layout code's own refusal, which the console shows as the owner's mistake rather than its own.
 */
export { digitalOceanFirewall, LayoutError };

/**
 * An environment's Infisical project and environment, from the name list (docker/infisical/variable-names.json):
 * where its /servers/<name> folders are. Not secret.
 * @param {string} environment
 * @param {() => ReturnType<typeof loadInventory>} [inventory]
 */
export function infisicalPlace(environment, inventory = loadInventory) {
	const project = inventory().projects[environment];
	return project ? { project: project.name, projectId: project.projectId, environment: project.environment } : null;
}

/** The most a file's text may hold (a layout of 20 servers is about 2 KB). */
export const MAX_TEXT = 64 * 1024;

/**
 * @typedef {import('../deploy/layout/layout.mjs').Layout} Layout
 * @typedef {{ version: 1, environment: string, servers: Record<string, { region: string, size: string,
 *   parts: string[], volume?: number, neverLeads?: boolean }>, copies: Record<string, number>, scaling?: Record<string, unknown>,
 *   accepted: import('../deploy/layout/layout.mjs').Acceptance[] }} LayoutFile
 *   copies: every part's count the file writes (the API's and the shop's always); scaling: the file's own
 *   `scaling:` settings as written, so a save keeps them
 * @typedef {{ folders: { folder: string, rows: { name: string, state: string }[] }[],
 *   errors: { folder: string }[] }} FolderNames
 * @typedef {(place: { project: string, projectId: string, environment: string, folder: string }) =>
 *   Promise<FolderNames>} ReadNames
 */

/**
 * A layout in its file's shape: servers by name, as `layoutFileSchema` in the console's contracts reads it.
 * @param {Layout} layout
 * @returns {LayoutFile}
 */
export function asFile(layout) {
	return {
		version: 1,
		environment: layout.environment,
		servers: Object.fromEntries(
			layout.servers.map((server) => [
				server.name,
				{
					region: server.region,
					size: server.size,
					parts: [...server.parts],
					...(server.volume === null ? {} : { volume: server.volume }),
					...(server.neverLeads ? { neverLeads: true } : {}),
				},
			]),
		),
		copies: { ...layout.copies },
		...(layout.scalingFile ? { scaling: structuredClone(layout.scalingFile) } : {}),
		accepted: layout.accepted.map((item) => ({ ...item })),
	};
}

/**
 * A layout from its file's text; `null` text means the environment has no file: today's arrangement. `fit: false`
 * for the live release's layout, which is read as it ran (its memory is not fitted again).
 * @param {string | null} text
 * @param {string} environment
 * @param {{ fit?: boolean }} [options]
 * @returns {{ layout: Layout | null, problems: string[] }}
 */
export function readLayout(text, environment, { fit = true } = {}) {
	if (text === null) return { layout: defaultLayout(environment), problems: [] };
	try {
		return validateLayout(parseYaml(text), { environment, fit });
	} catch (error) {
		return {
			layout: null,
			problems: [error instanceof LayoutError ? error.message : 'The layout file could not be read.'],
		};
	}
}

/** @param {unknown} value */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/** @param {unknown} value */
const isGb = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * The facts the console read, kept to the shapes the checks know (checks.mjs `Facts`): free disk and whether each
 * server answers, where each data part runs now, the data's size, last week's memory peaks by part. Anything else
 * is dropped.
 * @param {unknown} raw
 * @returns {{ answers: Record<string, { reachable?: boolean, diskFreeGb?: number }>,
 *   facts: import('../deploy/layout/checks.mjs').Facts }}
 */
export function factsFrom(raw) {
	const given = isObject(raw) ? /** @type {Record<string, unknown>} */ (raw) : {};
	/** @type {Record<string, { reachable?: boolean, diskFreeGb?: number }>} */
	const answers = {};
	for (const [name, value] of Object.entries(isObject(given.servers) ? given.servers : {})) {
		if (!isObject(value)) continue;
		const known = /** @type {Record<string, unknown>} */ (value);
		answers[name] = {
			...(typeof known.reachable === 'boolean' ? { reachable: known.reachable } : {}),
			...(isGb(known.diskFreeGb) ? { diskFreeGb: Number(known.diskFreeGb) } : {}),
		};
	}
	/** @type {import('../deploy/layout/checks.mjs').Facts} */
	const facts = {};
	if (isObject(given.running)) {
		facts.running = Object.fromEntries(
			Object.entries(given.running).filter(
				([part, server]) => DATA_PARTS.includes(part) && typeof server === 'string',
			),
		);
	}
	if (isObject(given.dataSizeGb)) {
		facts.dataSizeGb = Object.fromEntries(
			Object.entries(given.dataSizeGb).filter(([part, size]) => DATA_PARTS.includes(part) && isGb(size)),
		);
	}
	if (isObject(given.peaksMb)) {
		facts.peaksMb = Object.fromEntries(
			Object.entries(given.peaksMb).filter(([part, mb]) => PLACEABLE.includes(part) && isGb(mb)),
		);
	}
	return { answers, facts };
}

/**
 * Which servers have a /servers/<name> folder in the environment's Infisical project, and which of those hold a
 * filled PRIVATE_IP; `null` when Infisical could not be read (the checks then say they did not look).
 * @param {string} environment
 * @param {ReadNames} names
 * @param {ReturnType<typeof loadInventory>} inventory
 * @returns {Promise<Map<string, Set<string>> | null>}
 */
export async function serverFolders(environment, names, inventory) {
	const project = inventory.projects[environment];
	if (!project) return null;
	let read;
	try {
		read = await names({
			project: project.name,
			projectId: project.projectId,
			environment: project.environment,
			folder: '/servers',
		});
	} catch {
		return null;
	}
	if (read.errors.length > 0) return null;
	/** @type {Map<string, Set<string>>} */
	const out = new Map();
	for (const folder of read.folders) {
		const match = /^servers\/([a-z][a-z0-9-]*)$/.exec(folder.folder);
		if (match) out.set(match[1], new Set(folder.rows.filter((row) => row.state === 'set').map((r) => r.name)));
	}
	return out;
}

/**
 * Checks and plans one environment's layout for the console.
 * @param {unknown} raw  { environment, text: string | null, draft?: object | null, previous?: { text: string | null }
 *   | null, facts?: object, folders?: true }  `folders`: read the /servers folders too (the screen's first read)
 * @param {{ names?: ReadNames, inventory?: () => ReturnType<typeof loadInventory> }} [io]
 */
export async function layoutPlan(raw, { names, inventory = loadInventory } = {}) {
	if (!isObject(raw)) throw new LayoutScreenError('Send the environment and its layout.');
	const body = /** @type {Record<string, unknown>} */ (raw);
	const environment = typeof body.environment === 'string' ? body.environment : '';
	if (!ENVIRONMENTS.includes(environment)) {
		throw new LayoutScreenError(`Name the environment: ${ENVIRONMENTS.join(', ')}.`);
	}
	const textOf = (/** @type {unknown} */ value, /** @type {string} */ what) => {
		if (value === null) return null;
		if (typeof value !== 'string' || value.length > MAX_TEXT) {
			throw new LayoutScreenError(`${what} is not a layout file's text.`);
		}
		return value;
	};
	const committed = readLayout(textOf(body.text ?? null, 'The layout'), environment);
	const draft = isObject(body.draft) ? validateLayout(body.draft, { environment }) : null;
	const chosen = draft ?? committed;
	const previous = isObject(body.previous)
		? readLayout(
				textOf(
					/** @type {Record<string, unknown>} */ (body.previous).text ?? null,
					"The live release's layout",
				),
				environment,
				{ fit: false },
			).layout
		: null;
	const { answers, facts } = factsFrom(body.facts);
	const layout = chosen.layout;
	if (layout) {
		const folders = names && body.folders === true ? await serverFolders(environment, names, inventory()) : null;
		if (folders) {
			facts.servers = Object.fromEntries(
				layout.servers.map((server) => [
					server.name,
					{
						folder: folders.has(server.name),
						address: folders.get(server.name)?.has('PRIVATE_IP') ?? false,
						...answers[server.name],
					},
				]),
			);
		}
	}
	const plan = layout ? buildPlan(layout, { facts, previous }) : null;
	return {
		environment,
		source: draft ? 'file' : body.text === null || body.text === undefined ? 'default' : 'file',
		committed: committed.layout ? asFile(committed.layout) : null,
		layout: layout ? asFile(layout) : null,
		problems: chosen.problems,
		previous: previous ? asFile(previous) : null,
		plan,
		firewall: plan
			? plan.servers.filter((server) => !server.leaving).map((server) => firewallPlan(server, environment))
			: [],
		text: layout ? emitLayout(layout) : '',
	};
}
