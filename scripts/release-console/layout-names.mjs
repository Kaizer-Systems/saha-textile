/**
 * Save layout · device check (layouts brief, approved 7 Dec 2026): a new server's names in its environment's
 * Infisical project at /servers/<server>, which the deploy reads for a layout (scripts/deploy/plan-layout.mjs gather,
 * brief A8). Run by the Mac helper in its own process (the Infisical CLI blocks); the request arrives on stdin as
 * `{ environment, server, names: { PRIVATE_IP: "…" } }` and only the names the deploy reads are taken (a layout
 * server's four, and any server agent's own Access token). /servers and /servers/<server> are made when missing. Each value reaches the CLI through a file only this user can read,
 * deleted at once, and is never printed: the answer names what was saved.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describeError, loadInventory, SecretsError } from '../secrets/inventory.mjs';
import { subfolders } from './infisical-places.mjs';

/** The names a layout server's folder holds for the deploy (plan-layout.mjs SERVER_NAMES). */
export const SERVER_NAMES = ['SSH_HOST', 'SSH_KNOWN_HOSTS', 'PRIVATE_IP', 'DEPLOY_SSH_KEY'];
/**
 * A server agent's own Access service token, made by the console's create for every server (a single environment
 * server too), which the deploy hands to the agent (scripts/secrets/agent.mjs).
 */
export const AGENT_NAMES = ['AGENT_ACCESS_CLIENT_ID', 'AGENT_ACCESS_CLIENT_SECRET'];
/** A layout's server name (layout.mjs SERVER_NAME). */
const SERVER = /^[a-z](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

/** Runs one Infisical CLI write; a refusal names the step, never a value. */
function write(args, step, run) {
	const result = run('infisical', args, { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], timeout: 60_000 });
	if (result.error || result.status !== 0)
		throw new SecretsError(
			`Infisical refused to ${step}${result.stderr ? `: ${String(result.stderr).trim()}` : '.'}`,
		);
}

/**
 * @param {unknown} input
 * @param {{ inventory?: ReturnType<typeof loadInventory>, run?: typeof spawnSync, folders?: typeof subfolders }} [io]
 */
export function saveServerNames(input, { inventory = loadInventory(), run = spawnSync, folders = subfolders } = {}) {
	const body = /** @type {{ environment?: unknown, server?: unknown, names?: unknown }} */ (input ?? {});
	const environment = String(body.environment ?? '');
	const project = ['development', 'staging', 'production'].includes(environment)
		? inventory.projects[environment]
		: undefined;
	if (!project) throw new SecretsError(`${environment || 'That'} is not a server environment of the name list.`);
	const server = String(body.server ?? '');
	if (!SERVER.test(server)) throw new SecretsError('That is not a server of a layout.');
	const given = Object.entries(body.names && typeof body.names === 'object' ? body.names : {}).filter(
		([name, value]) =>
			[...SERVER_NAMES, ...AGENT_NAMES].includes(name) && typeof value === 'string' && value.trim() !== '',
	);
	if (given.length === 0) throw new SecretsError(`Nothing to save for ${server}.`);
	const where = { projectId: project.projectId, environment: project.environment };
	const scope = ['--projectId', project.projectId, '--env', project.environment, '--silent'];
	for (const [parent, name] of [
		['/', 'servers'],
		['/servers', server],
	]) {
		if (folders({ ...where, folder: parent }, run).includes(name)) continue;
		write(
			['secrets-manager', 'folders', 'create', '--name', name, '--path', parent, ...scope],
			`make ${parent === '/' ? '' : parent}/${name}`,
			run,
		);
	}
	const dir = mkdtempSync(join(tmpdir(), 'layout-names-'));
	try {
		for (const [name, value] of given) {
			const file = join(dir, name);
			writeFileSync(file, String(value).trim(), { mode: 0o600, flag: 'wx' });
			write(
				['secrets', 'set', `${name}=@${file}`, '--path', `/servers/${server}`, ...scope],
				`save /servers/${server}/${name}`,
				run,
			);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	return { folder: `/servers/${server}`, saved: given.map(([name]) => name) };
}

/** The program run by the Mac helper: the request on stdin, the names saved (never a value) on stdout. */
export function main(stdin = process.stdin, stdout = process.stdout, save = saveServerNames) {
	let raw = '';
	stdin.setEncoding('utf8');
	stdin.on('data', (chunk) => (raw += chunk));
	stdin.on('end', () => {
		try {
			stdout.write(JSON.stringify(save(JSON.parse(raw))));
		} catch (error) {
			stdout.write(JSON.stringify({ error: describeError(error) }));
			process.exitCode = 1;
		}
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
