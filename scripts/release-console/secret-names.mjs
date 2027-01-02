/**
 * The Release Console's Secrets screen data for ONE environment's place (owner, 20 Nov: each console
 * environment shows only its own Infisical project and environment, read only when that tab is open,
 * from that environment's own "reads secrets from" setting): which names are set, empty or missing in
 * each folder. A place whose project and environment are one of the name list's tiers gets the
 * expected names, the missing check and writable rows; any other place is read only, names as found.
 * Run by the Mac helper in its own process, because the Infisical CLI calls block. Values are dropped
 * inside `listFolderNames`; this prints names and states only, as one JSON object on stdout.
 *
 *   node scripts/release-console/secret-names.mjs --project saha-textile-local --environment dev [--folder /api]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
	describeError,
	folderNames,
	loadInventory,
	projectOf,
	ROOT,
	SecretsError,
	TIERS,
	TOOLS_TIER,
} from '../secrets/inventory.mjs';
import { listFolderNames, secretsScreenPlan } from '../secrets/listing.mjs';
import { writableNames } from '../secrets/write.mjs';
import { findProject, subfolders } from './infisical-places.mjs';
import { loadLayout } from '../deploy/layout/layout.mjs';

/**
 * @typedef {'set' | 'empty' | 'missing' | 'unknown'} State
 */

/**
 * A tier's plan on the Secrets screen: one of the shop's four tiers (listing.mjs), or the Release Console's own project
 * saha-textile-tools (owner, 7 Dec 2026) with only its own folders, /tools and /release-console, once its id is in the
 * name list; undefined for anything else.
 * @param {ReturnType<typeof loadInventory>} inventory
 * @param {string} tier
 */
export function planOf(inventory, tier) {
	if (tier !== TOOLS_TIER) return secretsScreenPlan(inventory).find((p) => p.tier === tier);
	const project = projectOf(inventory, TOOLS_TIER);
	return project
		? {
				tier,
				project: project.name,
				projectId: project.projectId,
				environment: project.environment,
				folders: inventory.otherFolders
					.filter((group) => group.tiers.has(TOOLS_TIER))
					.map((group) => group.folder),
			}
		: undefined;
}

/**
 * @param {ReturnType<typeof loadInventory>} inventory
 * @param {string} tier
 * @param {(o: { projectId: string, environment: string, folder: string }) => { name: string, empty: boolean }[]} list
 * @param {(folder: string) => boolean} [keep]  which of the tier's folders to read; all by default
 */
export function tierSecrets(inventory, tier, list = listFolderNames, keep = () => true) {
	const plan = planOf(inventory, tier);
	if (!plan) throw new SecretsError(`Unknown tier: ${tier}. Use one of ${TIERS.join(', ')}.`);
	const expectedOf = { ...folderNames(inventory) };
	/** Names that may stay empty: optional, or one of an either-one set. */
	const optional = new Set();
	for (const group of inventory.otherFolders) {
		expectedOf[group.folder] = new Set(group.names);
		for (const name of group.optional) optional.add(name);
		for (const set of group.oneOf) for (const name of set) optional.add(name);
	}
	/** Names a release needs in /api, and the ones a server deploy may leave blank when asked (required-secrets.txt tags). */
	const required = new Set(inventory.requiredForRelease ?? []);
	const mayBlank = inventory.mayDeployBlank ?? new Set();
	/** @type {{ folder: string, message: string }[]} */
	const errors = [];
	return {
		at: new Date().toISOString(),
		tier,
		project: plan.project,
		environment: plan.environment,
		folders: plan.folders.filter(keep).map((folder) => {
			/** @type {Map<string, boolean> | null} */
			let values = null;
			try {
				const rows = list({ projectId: plan.projectId, environment: plan.environment, folder });
				values = new Map(rows.map((r) => [r.name, r.empty]));
			} catch (error) {
				errors.push({ folder, message: describeError(error) });
			}
			// Every folder of a plan is a shop folder or one of the other folders, so each has its list.
			const expected = [.../** @type {Set<string>} */ (expectedOf[folder])].filter(
				(name) => tier === 'local' || !inventory.developmentOnly.has(name),
			);
			const names = new Set([...expected, ...(values?.keys() ?? [])]);
			// A plan lists only the folders its tier holds, so each has its writable names.
			const writable = /** @type {Set<string>} */ (writableNames(inventory, tier, folder));
			return {
				folder,
				rows: [...names].sort().map((name) => {
					/** @type {State} */
					let state;
					if (values === null) state = 'unknown';
					else if (!values.has(name)) state = 'missing';
					else state = values.get(name) ? 'empty' : 'set';
					return {
						name,
						expected: expected.includes(name),
						devOnly: inventory.developmentOnly.has(name),
						optional: optional.has(name),
						/** Only names the inventory lists for this folder can take a new value. */
						writable: writable.has(name),
						/** A release stops on it while blank (docker/production/required-secrets.txt). */
						requiredForRelease: folder === 'api' && required.has(name),
						/** Tagged `may-deploy-blank`: a server deploy may go ahead without it when asked. */
						mayDeployBlank: folder === 'api' && mayBlank.has(name),
						state,
					};
				}),
			};
		}),
		errors,
	};
}

/**
 * @typedef {{ project: string, environment: string, folder: string }} Place
 */

/** Whether folder `folder` (`api`, `backend/api`) sits at or inside the place's folder (`/`, `/api`). */
export function inside(place, folder) {
	const path = `/${folder}`;
	return place.folder === '/' || path === place.folder || path.startsWith(`${place.folder}/`);
}

/**
 * The name list's tier whose Infisical project and environment the place names, or `null`.
 * @param {ReturnType<typeof loadInventory>} inventory
 * @param {Place} place
 */
export function tierOfPlace(inventory, place) {
	return (
		// The tools project too (saha-textile-tools: /tools, /release-console), once its id is in the name list.
		[...TIERS, TOOLS_TIER].find((t) => {
			const p = projectOf(inventory, t);
			return (
				p && (p.name === place.project || p.projectId === place.project) && p.environment === place.environment
			);
		}) ?? null
	);
}

/**
 * The names each server's own folder holds (variable-names.json `serverFolder`; brief A8: every new name joins the
 * Secrets screen's expected list), the four a layout server needs, and the server projects that hold such folders.
 * @param {string} [root]
 */
export function serverFolderNames(root = ROOT) {
	const group = JSON.parse(readFileSync(join(root, 'docker/infisical/variable-names.json'), 'utf8')).serverFolder;
	return {
		tiers: new Set(/** @type {string[]} */ (group.projects)),
		names: /** @type {string[]} */ (group.names),
		layoutNames: new Set(/** @type {string[]} */ (group.layoutNames)),
	};
}

/** The servers of an environment's layout file when it has more than one: each needs its /servers names. */
export function layoutServersOf(environment, root = ROOT) {
	const { layout } = loadLayout({ root, environment, fit: false });
	return layout && layout.source === 'file' && layout.servers.length > 1 ? layout.servers.map((s) => s.name) : [];
}

/**
 * Each server's own folder, /servers/<server>, as the Secrets screen lists it for a server project: one per server
 * found under /servers in Infisical, and one per server of the environment's layout file (with more than one server).
 * A layout server needs SSH_HOST, SSH_KNOWN_HOSTS, PRIVATE_IP and DEPLOY_SSH_KEY, because the deploy's plan stops
 * without them; every other name may stay (the agent's only once the console enrolled it). A layout server with no
 * folder yet shows each name missing. Names only, as for every folder.
 * @param {ReturnType<typeof loadInventory>} inventory
 * @param {string} tier
 * @param {{ list: typeof listFolderNames, folders: typeof subfolders, layout?: (environment: string) => string[], group?: ReturnType<typeof serverFolderNames> }} io
 */
export function serverFolders(
	inventory,
	tier,
	{ list, folders, layout = layoutServersOf, group = serverFolderNames() },
) {
	/** @type {{ folder: string, message: string }[]} */
	const errors = [];
	if (!group.tiers.has(tier)) return { folders: [], errors };
	const project = inventory.projects[tier];
	const where = { projectId: project.projectId, environment: project.environment };
	const needed = layout(tier);
	/** @type {string[] | null} */
	let found = null;
	try {
		found = folders({ ...where, folder: '/servers' });
	} catch (error) {
		// With no layout server, nothing is expected: a project with no /servers folder yet is not a problem.
		if (needed.length) errors.push({ folder: 'servers', message: describeError(error) });
	}
	const out = [...new Set([...(found ?? []), ...needed])].sort().map((server) => {
		const folder = `servers/${server}`;
		// Unknown while /servers or the folder could not be read; nothing in it while it is not there yet.
		/** @type {Map<string, boolean> | null} */
		let values = null;
		if (found && !found.includes(server)) values = new Map();
		else if (found) {
			try {
				values = new Map(list({ ...where, folder }).map((r) => [r.name, r.empty]));
			} catch (error) {
				errors.push({ folder, message: describeError(error) });
			}
		}
		const required = needed.includes(server) ? group.layoutNames : new Set();
		const names = new Set([...group.names, ...(values?.keys() ?? [])]);
		return {
			folder,
			rows: [...names].sort().map((name) => ({
				name,
				expected: group.names.includes(name),
				devOnly: false,
				optional: group.names.includes(name) && !required.has(name),
				writable: false,
				requiredForRelease: false,
				mayDeployBlank: false,
				/** @type {'set' | 'empty' | 'missing' | 'unknown'} */
				state: values === null ? 'unknown' : !values.has(name) ? 'missing' : values.get(name) ? 'empty' : 'set',
			})),
		};
	});
	return { folders: out, errors };
}

/**
 * One environment's place, as the Secrets screen shows it.
 * @param {ReturnType<typeof loadInventory>} inventory
 * @param {Place} place
 * @param {{ list?: typeof listFolderNames, project?: typeof findProject, folders?: typeof subfolders }} [io]
 */
export function placeSecrets(
	inventory,
	place,
	{ list = listFolderNames, project = findProject, folders = subfolders } = {},
) {
	const tier = tierOfPlace(inventory, place);
	if (tier) {
		const plan = planOf(inventory, tier);
		if (plan?.folders.some((f) => inside(place, f))) {
			const view = tierSecrets(inventory, tier, list, (f) => inside(place, f));
			// The whole environment also lists each server's own folder (brief A8); /servers alone stays as found,
			// which Run › Layout reads.
			if (place.folder === '/') {
				const servers = serverFolders(inventory, tier, { list, folders });
				view.folders.push(...servers.folders);
				view.errors.push(...servers.errors);
			}
			return { ...view, folder: place.folder };
		}
	}
	// Not one of the name list's places (or a folder the name list does not cover): names as found.
	// The tier's own project, the tools project included (tierOfPlace found it, so it is there).
	const own = tier ? /** @type {import('../secrets/inventory.mjs').Project} */ (projectOf(inventory, tier)) : null;
	const found = own
		? {
				id: own.projectId,
				name: own.name,
				environments: [place.environment],
			}
		: project(place.project);
	if (!found.environments.includes(place.environment))
		throw new SecretsError(
			`${found.name} has no environment ${place.environment}; it has ${found.environments.join(', ') || 'none'}.`,
		);
	/** @type {{ folder: string, message: string }[]} */
	const errors = [];
	const base = place.folder === '/' ? '' : place.folder.slice(1);
	const names = [base];
	try {
		const inner = folders({ projectId: found.id, environment: place.environment, folder: place.folder });
		names.push(...inner.map((n) => (base ? `${base}/${n}` : n)));
	} catch (error) {
		errors.push({ folder: base, message: describeError(error) });
	}
	const read = names.map((folder) => {
		try {
			const rows = list({ projectId: found.id, environment: place.environment, folder });
			return {
				folder,
				rows: rows.map((r) => ({
					name: r.name,
					expected: false,
					devOnly: false,
					optional: false,
					writable: false,
					/** @type {'set' | 'empty'} */
					state: r.empty ? 'empty' : 'set',
				})),
			};
		} catch (error) {
			errors.push({ folder, message: describeError(error) });
			return { folder, rows: [] };
		}
	});
	return {
		at: new Date().toISOString(),
		tier: null,
		project: found.name,
		environment: place.environment,
		folder: place.folder,
		// The place's own folder is left out when it holds no names and has folders inside it.
		folders: read.filter((f, i) => i > 0 || f.rows.length > 0 || read.length === 1),
		errors,
	};
}

/** The place from `--project`, `--environment` and `--folder` (default `/`). */
export function placeFromArgs(argv) {
	const arg = (flag) => {
		const at = argv.indexOf(flag);
		return at >= 0 ? (argv[at + 1] ?? '') : '';
	};
	const place = { project: arg('--project'), environment: arg('--environment'), folder: arg('--folder') || '/' };
	if (
		!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(place.project) ||
		!/^[a-z0-9][a-z0-9-]{0,63}$/.test(place.environment) ||
		!/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/.test(place.folder)
	)
		throw new SecretsError('Give a place as --project <name> --environment <slug> [--folder /path].');
	return place;
}

/**
 * The program the Mac helper runs: the place from the arguments, its names (never a value) as JSON on stdout, or the
 * reason it could not be read.
 * @param {string[]} argv
 * @param {{ write: (text: string) => unknown }} out
 * @param {{ inventory?: typeof loadInventory, read?: typeof placeSecrets }} [io]
 */
export function main(argv, out, { inventory = loadInventory, read = placeSecrets } = {}) {
	try {
		out.write(JSON.stringify(read(inventory(), placeFromArgs(argv))));
		return 0;
	} catch (error) {
		out.write(JSON.stringify({ error: describeError(error) }));
		return 1;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	process.exitCode = main(process.argv, process.stdout);
