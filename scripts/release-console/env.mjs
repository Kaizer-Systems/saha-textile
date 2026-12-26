/**
 * `pnpm console:env`: writes the Release Console's key file from Infisical, as the owner's own CLI
 * login (no machine identity). Folder `/release-console` of the console's own project, saha-textile-tools · prod
 * (owner, 7 Dec 2026; it was saha-textile-local's until then). Prints names only, never a value. When Infisical cannot
 * be read, or answers an empty folder where the last file had keys, the last file is kept and said so.
 */
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { indiaClock, indiaDay } from '../india-time.mjs';
import { readIfPresent, parseEnvText, replaceFile } from '../secrets/files.mjs';
import { CACHE_NOTE, exportFolder } from '../secrets/infisical.mjs';
import { ROOT, SecretsError, describeError, loadInventory, toolsProject } from '../secrets/inventory.mjs';
import { isBlank, renderEnvFile } from '../secrets/render.mjs';

export const CONSOLE_FOLDER = 'release-console';
/**
 * The push key pair (brief D5) lives in /tools beside the console server's settings, so the console on its server and
 * on this Mac send with the same keys; this Mac's console reads it from the key file written here.
 */
export const TOOLS_FOLDER = 'tools';
export const PUSH_NAMES = ['CONSOLE_PUSH_PUBLIC_KEY', 'CONSOLE_PUSH_PRIVATE_KEY', 'CONSOLE_PUSH_SUBJECT'];
/**
 * The console's public address (console.sahatextile.com, where the agents send and the tunnel points), not a secret:
 * /tools `CONSOLE_ORIGIN`, the one copy the tools deploy and `pnpm console:tunnel` read too, written here as
 * `CONSOLE_PUBLIC_URL` so this Mac's console knows its address (Console settings › Where the console runs).
 */
export const ADDRESS_FROM = 'CONSOLE_ORIGIN';
export const ADDRESS_NAME = 'CONSOLE_PUBLIC_URL';
export const CONSOLE_ENV_DIR = 'docker/release-console/env';
/** Infisical's own words when a login may not read a place (the CLI's last line), or may see names but no values. */
export const REFUSED = /\b403\b|forbidden|not allowed|permission|not authori[sz]ed|access denied|hid the value/i;
export const CONSOLE_ENV_FILE = `${CONSOLE_ENV_DIR}/console.env`;
/**
 * Every key the console reads; the two change keys are made later and may stay blank. CONSOLE_FLEET_URL,
 * CONSOLE_FLEET_ACCESS_ID and CONSOLE_FLEET_ACCESS_SECRET (all three or none) make this Mac read Fleet from the console
 * on its server, through Access with that service token.
 */
export const CONSOLE_KEY_NAMES = [
	'CONSOLE_CF_READ_TOKEN',
	'CONSOLE_CF_USER_TOKEN',
	'CONSOLE_CF_WRITE_TOKEN',
	'CONSOLE_DO_READ_TOKEN',
	'CONSOLE_DO_WRITE_TOKEN',
	'CONSOLE_FLEET_ACCESS_ID',
	'CONSOLE_FLEET_ACCESS_SECRET',
	'CONSOLE_FLEET_URL',
	'CONSOLE_GITHUB_TOKEN',
	'CONSOLE_OPS_TOKEN_DEV',
	'CONSOLE_OPS_TOKEN_LOCAL',
	'CONSOLE_OPS_TOKEN_PRODUCTION',
	'CONSOLE_OPS_TOKEN_STAGING',
	'CONSOLE_SPACES_ACCESS_KEY',
	'CONSOLE_SPACES_SECRET_KEY',
	'GOOGLE_SEARCH_CONSOLE_KEY',
];
export const OPTIONAL_NAMES = new Set([
	'CONSOLE_CF_USER_TOKEN',
	'CONSOLE_CF_WRITE_TOKEN',
	'CONSOLE_DO_WRITE_TOKEN',
	'CONSOLE_FLEET_ACCESS_ID',
	'CONSOLE_FLEET_ACCESS_SECRET',
	'CONSOLE_FLEET_URL',
	'CONSOLE_OPS_TOKEN_DEV',
	'CONSOLE_OPS_TOKEN_LOCAL',
	'CONSOLE_OPS_TOKEN_PRODUCTION',
	'CONSOLE_OPS_TOKEN_STAGING',
	'GOOGLE_SEARCH_CONSOLE_KEY',
]);
/** Pairs where either key will do: the console reads with the change key when there is no read key. */
export const EITHER_ONE = [
	['CONSOLE_DO_READ_TOKEN', 'CONSOLE_DO_WRITE_TOKEN'],
	['CONSOLE_CF_READ_TOKEN', 'CONSOLE_CF_WRITE_TOKEN'],
];

/** Names the console still needs: a pair counts as present when either of its keys is filled. */
export function missingNames(names) {
	const has = new Set(names);
	return CONSOLE_KEY_NAMES.filter((n) => {
		if (has.has(n) || OPTIONAL_NAMES.has(n)) return false;
		const pair = EITHER_ONE.find((p) => p.includes(n));
		return !(pair && pair.some((m) => has.has(m)));
	});
}

/**
 * Builds the file text and a names-only report from one folder's values.
 * @param {Map<string, string>} values
 * @param {{ source: string, by?: string }} options  `by`: what writes the file (Deploy tools on the console's server)
 */
export function buildConsoleEnv(values, { source, by = 'pnpm console:env' }) {
	const filled = [...values].filter(([, v]) => !isBlank(v)).sort(([a], [b]) => (a < b ? -1 : 1));
	const text = renderEnvFile(filled, {
		header: [
			`Release Console keys. Written by ${by}; do not edit by hand.`,
			`From ${source}. Readable by the owner only; never served, mounted read-only in Docker.`,
		],
	});
	const names = filled.map(([name]) => name);
	const missing = missingNames(names);
	const optionalBlank = CONSOLE_KEY_NAMES.filter((n) => !names.includes(n) && !missing.includes(n));
	const extra = names.filter((n) => !CONSOLE_KEY_NAMES.includes(n) && !PUSH_NAMES.includes(n) && n !== ADDRESS_NAME);
	return { text, names, missing, optionalBlank, extra };
}

/**
 * @param {{ root?: string, project?: import('../secrets/inventory.mjs').Project, read?: () => Map<string, string>,
 *   readTools?: () => Map<string, string>, notes?: Set<string>, exportImpl?: typeof exportFolder,
 *   inventory?: typeof loadInventory }} [options]
 * @returns {{ ok: boolean, lines: string[] }}
 */
export function writeConsoleEnv({
	root = ROOT,
	project,
	read,
	readTools,
	notes = new Set(),
	exportImpl = exportFolder,
	inventory = loadInventory,
} = {}) {
	const path = join(root, CONSOLE_ENV_FILE);
	/** @type {string} */
	let source;
	/** @type {Map<string, string>} */
	let values;
	/** @type {import('../secrets/inventory.mjs').Project} */
	let from;
	/** Where it stopped: the name list itself, or the read from Infisical. */
	let stage = 'names';
	try {
		from = project ?? toolsProject(inventory());
		stage = 'read';
		source = `Infisical ${from.name} (${from.environment}), folder /${CONSOLE_FOLDER}`;
		values = (
			read ??
			(() =>
				exportImpl({
					projectId: from.projectId,
					environment: from.environment,
					folder: CONSOLE_FOLDER,
					notes,
				}))
		)();
		// An empty folder (the keys not copied there yet) never replaces a key file that has them.
		const before = readIfPresent(path);
		const had = before === null ? 0 : [...parseEnvText(before).values()].filter((v) => !isBlank(v)).length;
		if (had > 0 && ![...values.values()].some((v) => !isBlank(v)))
			throw new SecretsError(`${source} holds no keys yet.`);
	} catch (error) {
		const previous = readIfPresent(path);
		const reason = describeError(error);
		// A broken name list, or a login Infisical refuses, needs the owner: said by name, and the run fails, though
		// the earlier key file stays. Infisical not answering keeps the earlier file and goes on.
		const cause =
			stage === 'names'
				? 'The name list (docker/infisical/variable-names.json) cannot be used'
				: REFUSED.test(reason)
					? `Infisical refused your login for ${/** @type {string} */ (source)}`
					: 'Infisical could not be read';
		if (previous === null)
			return {
				ok: false,
				lines: [`${cause}, and there is no earlier key file. Nothing was written.`, `  ${reason}`],
			};
		const kept = [...parseEnvText(previous).keys()].sort();
		const saved = statSync(path).mtime;
		const when = `${indiaDay(saved)} ${indiaClock(saved).slice(0, 5)}`;
		return {
			ok: cause === 'Infisical could not be read',
			lines: [`${cause}, so the key file from ${when} India time is kept (${kept.length} names).`, `  ${reason}`],
		};
	}
	// The push key pair from /tools; without it push alerts stay off on this Mac, and the rest is written as usual.
	let push;
	try {
		const tools = (
			readTools ??
			(() =>
				exportImpl({
					projectId: from.projectId,
					environment: from.environment,
					folder: TOOLS_FOLDER,
					notes,
				}))
		)();
		const found = PUSH_NAMES.filter((n) => !isBlank(tools.get(n)));
		for (const n of found) values.set(n, tools.get(n));
		push = `  Push key pair from /${TOOLS_FOLDER}: ${found.length ? found.join(', ') : 'not there yet (push stays off)'}`;
		const address = tools.get(ADDRESS_FROM) ?? '';
		if (/^https:\/\/[a-z0-9.-]+\/?$/.test(address)) {
			values.set(ADDRESS_NAME, address.replace(/\/$/, ''));
			push += `\n  Public address from /${TOOLS_FOLDER} ${ADDRESS_FROM}: written as ${ADDRESS_NAME}`;
		} else
			push += `\n  Public address: /${TOOLS_FOLDER} has no https ${ADDRESS_FROM} yet (Console settings shows none)`;
	} catch (error) {
		push = `  Push key pair: /${TOOLS_FOLDER} could not be read, so push stays off on this Mac. ${describeError(error)}`;
	}
	const built = buildConsoleEnv(values, { source });
	mkdirSync(join(root, CONSOLE_ENV_DIR), { recursive: true, mode: 0o700 });
	replaceFile(path, built.text, 0o600);
	const lines = [`Wrote ${CONSOLE_ENV_FILE} from ${source}: ${built.names.length} names.`];
	if (built.names.length) lines.push(`  Filled: ${built.names.join(', ')}`);
	if (built.missing.length) lines.push(`  Not in Infisical yet: ${built.missing.join(', ')}`);
	if (built.optionalBlank.length) lines.push(`  Optional, blank: ${built.optionalBlank.join(', ')}`);
	if (built.extra.length)
		lines.push(`  Also in the folder (linked by name on Connections): ${built.extra.join(', ')}`);
	lines.push(push);
	if (notes.has(CACHE_NOTE)) lines.push(`  ${CACHE_NOTE}`);
	lines.push('The console reads the new file at once; no restart needed.');
	return { ok: true, lines };
}

/**
 * `pnpm console:env`: writes the file and prints its lines; ends 1 when nothing could be written, the name list is
 * broken or Infisical refused the login.
 * @param {{ write?: typeof writeConsoleEnv, log?: (line: string) => void, error?: (line: string) => void }} [io]
 */
export function main({ write = writeConsoleEnv, log = console.log, error = console.error } = {}) {
	try {
		const { ok, lines } = write();
		for (const line of lines) log(line);
		return ok ? 0 : 1;
	} catch (failure) {
		error(failure instanceof SecretsError ? failure.message : describeError(failure));
		return 1;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
