/**
 * Links a server's agent (agent linking brief, owner decision E1 A, 6 Dec 2026: the key goes "straight into
 * Infisical /servers/<server>/AGENT_KEY, never shown"). Run by the Mac helper in its own process (the Infisical
 * CLI blocks); the request arrives on stdin as `{ place: { project, environment }, server }`.
 *
 * It makes the server's Ed25519 key pair here, writes the private half into that environment's own Infisical
 * project at /servers/<server>/AGENT_KEY with the owner's login (making /servers and /servers/<server> when
 * missing), and prints only the public half, which the console pins. The private half is never printed, logged or
 * kept: it reaches the CLI through a file readable by this user only, deleted at once. The next deploy of that
 * environment reads it and starts the agent (decision E2 A, scripts/secrets/agent.mjs).
 */
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describeError, loadInventory, SecretsError } from '../secrets/inventory.mjs';
import { subfolders } from './infisical-places.mjs';
import { tierOfPlace } from './secret-names.mjs';

/** A server's name as the console takes it: plain lower-case words (agentNameSchema). */
const SERVER = /^[a-z0-9][a-z0-9._-]{0,62}$/;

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
 * @param {{ inventory?: ReturnType<typeof loadInventory>, run?: typeof spawnSync, folders?: typeof subfolders,
 *   pair?: () => { publicKey: string, privateKey: string } }} [options]
 */
export function linkAgentKey(
	input,
	{
		inventory = loadInventory(),
		run = spawnSync,
		folders = subfolders,
		pair = () => {
			const keys = generateKeyPairSync('ed25519');
			return {
				publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
				privateKey: keys.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
			};
		},
	} = {},
) {
	const body = /** @type {{ place?: any, server?: unknown }} */ (input ?? {});
	const place = { project: String(body.place?.project ?? ''), environment: String(body.place?.environment ?? '') };
	const tier = tierOfPlace(inventory, place);
	if (!tier) throw new SecretsError(`${place.project} · ${place.environment} is not in this repository's name list.`);
	const server = String(body.server ?? '');
	if (!SERVER.test(server)) throw new SecretsError('A server is named with plain lower-case words.');
	const project = inventory.projects[tier];
	const where = { projectId: project.projectId, environment: project.environment };
	const scope = ['--projectId', project.projectId, '--env', project.environment, '--silent'];
	// /servers, then /servers/<server>: each made only when it is not there yet.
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
	const keys = pair();
	const dir = mkdtempSync(join(tmpdir(), 'agent-key-'));
	try {
		const file = join(dir, 'key');
		writeFileSync(file, keys.privateKey, { mode: 0o600, flag: 'wx' });
		write(
			['secrets', 'set', `AGENT_KEY=@${file}`, '--path', `/servers/${server}`, ...scope],
			`save /servers/${server}/AGENT_KEY`,
			run,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	return {
		tier,
		project: project.name,
		environment: project.environment,
		folder: `/servers/${server}`,
		publicKey: keys.publicKey,
	};
}

/** The program run by the Mac helper: the request on stdin, the answer (public half only) on stdout. */
export function main(stdin = process.stdin, stdout = process.stdout, link = linkAgentKey) {
	let raw = '';
	stdin.setEncoding('utf8');
	stdin.on('data', (chunk) => (raw += chunk));
	stdin.on('end', () => {
		try {
			stdout.write(JSON.stringify(link(JSON.parse(raw))));
		} catch (error) {
			stdout.write(JSON.stringify({ error: describeError(error) }));
			process.exitCode = 1;
		}
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
