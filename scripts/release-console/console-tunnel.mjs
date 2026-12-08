/**
 * `pnpm console:tunnel start | stop | status` — ONE Cloudflare tunnel for the console's public address
 * (console.sahatextile.com), whose connector runs where the console runs (Servers Anywhere brief C1, owner msg 39):
 * the `cloudflared` service of docker/release-console/server.compose.yaml on the console's own server, or the `tunnel`
 * service of docker/release-console/compose.yaml on this Mac. The agents always send to that address, so whichever
 * console holds the connector gets their frames.
 *
 * `start` reads the tunnel's token and the Access settings from Infisical with your own login (saha-textile-tools ·
 * prod · /tools, the folder the tools deploy reads), and refuses unless this Mac's console holds the
 * data (it never handed it over, or it brought the last copy in) and the console on the server does not (moved out,
 * or not answering). It then writes env/tunnel.env (the Access settings: whatever comes through the tunnel must carry
 * an Access sign-in; this Mac's own requests go on as before) and env/tunnel-token (both 0600, git-ignored), brings
 * the console up with them and starts the connector. Nothing is printed but names and states.
 *
 * `stop` stops the connector; the agents then keep their frames on their own disks (7 days) until a console answers.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { replaceFile } from '../secrets/files.mjs';
import { exportFolder } from '../secrets/infisical.mjs';
import { ROOT, SecretsError, describeError, loadInventory, toolsProject } from '../secrets/inventory.mjs';

/** The folder of the console's server settings (the tools deploy writes env/server.env from it). */
export const SERVER_FOLDER = 'tools';
export const TUNNEL_ENV_FILE = 'docker/release-console/env/tunnel.env';
export const TUNNEL_TOKEN_FILE = 'docker/release-console/env/tunnel-token';
const COMPOSE = ['compose', '-f', 'docker/release-console/compose.yaml'];
const CONTAINER = 'saha-textile-release-console-tunnel';
/** The names `start` needs, and the one it takes when it is there. */
export const TUNNEL_NAMES = ['CONSOLE_ORIGIN', 'CONSOLE_TUNNEL_TOKEN', 'CONSOLE_ACCESS_TEAM', 'CONSOLE_ACCESS_AUD'];
export const ACCESS_NAMES = ['CONSOLE_ACCESS_TEAM', 'CONSOLE_ACCESS_AUD', 'CONSOLE_ACCESS_AGENT_AUD'];

export class TunnelError extends Error {}

/**
 * Asks a console which one it is (GET /api/console/move/state). Answers its brief, or why there is none:
 * `none` (nothing answers there: no connector, or the console is down), `access` (Cloudflare Access asked for a sign-in).
 * @param {string} base
 * @param {{ fetchImpl?: typeof fetch, headers?: Record<string, string> }} [options]
 * @returns {Promise<{ kind: 'brief', brief: { consoleId: string, state: string, since: string | null, readsFleetFromServer: boolean } } | { kind: 'none' } | { kind: 'access' }>}
 */
export async function askConsole(base, { fetchImpl = fetch, headers = {} } = {}) {
	let res;
	try {
		res = await fetchImpl(`${base.replace(/\/+$/, '')}/api/console/move/state`, {
			headers: { accept: 'application/json', ...headers },
			redirect: 'manual',
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		return { kind: 'none' };
	}
	if ((res.status >= 300 && res.status < 400) || res.status === 401 || res.status === 403) return { kind: 'access' };
	const body = res.ok ? await res.json().catch(() => null) : null;
	const ok =
		body !== null &&
		typeof body === 'object' &&
		typeof body.consoleId === 'string' &&
		(body.state === 'active' || body.state === 'moved-out');
	return ok ? { kind: 'brief', brief: body } : { kind: 'none' };
}

/**
 * Whether this Mac may take the console's address: its own console must hold the data and must not read Fleet from the
 * server; the console at the public address must not hold it too. Answers the lines to print; throws with the reason.
 * @param {{ local: Awaited<ReturnType<typeof askConsole>>, remote: Awaited<ReturnType<typeof askConsole>>, origin: string, skipServerCheck?: boolean }} options
 */
export function mayStart({ local, remote, origin, skipServerCheck = false }) {
	if (local.kind !== 'brief')
		throw new TunnelError('This Mac’s console is not answering: start it first (pnpm console:up).');
	if (local.brief.state !== 'active')
		throw new TunnelError(
			'This Mac’s console handed its data over and takes no frames. Bring the latest copy in first (pnpm console:move in), or take it back on its Move screen.',
		);
	if (local.brief.readsFleetFromServer)
		throw new TunnelError(
			'This Mac’s console reads Fleet from the console on its server (CONSOLE_FLEET_URL): remove those settings first, so it takes the agents itself.',
		);
	if (remote.kind === 'none') return [`Nothing answers at ${origin}: this Mac takes the address.`];
	if (remote.kind === 'access') {
		if (skipServerCheck)
			return [
				`Cloudflare Access asked ${origin} for a sign-in, so the server console was not asked (you said it moved out).`,
			];
		throw new TunnelError(
			`Cloudflare Access asked for a sign-in at ${origin}, so the console on its server could not be asked whether it still takes the agents. Set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (the Mac's Fleet service token) and try again, or, once you have moved it out, pass --server-moved-out.`,
		);
	}
	if (remote.brief.consoleId === local.brief.consoleId) return [`${origin} already reaches this Mac’s console.`];
	if (remote.brief.state === 'active')
		throw new TunnelError(
			`The console at ${origin} (on its own server) still takes the agents’ frames. Move it out first (its Move screen, or pnpm console:move out), so no frame lands in both.`,
		);
	return [
		`The console at ${origin} handed its data over (${remote.brief.since ?? 'earlier'}): this Mac takes the address.`,
	];
}

/**
 * The env/tunnel.env text: the Access settings, named in the header, never printed; and the public address the
 * tunnel carries (`CONSOLE_PUBLIC_URL`, not a secret), so this Mac's console knows it and accepts passkeys made there.
 */
export function tunnelEnvText(values) {
	const lines = ['# Written by pnpm console:tunnel start from Infisical; do not edit by hand. Never in git.'];
	for (const name of ACCESS_NAMES) {
		const value = values.get(name) ?? '';
		if (/[\r\n]/.test(value)) throw new TunnelError(`${name} holds a line break.`);
		if (value !== '') lines.push(`${name}=${value}`);
	}
	const origin = values.get('CONSOLE_ORIGIN') ?? '';
	if (/^https:\/\/[a-z0-9.-]+$/.test(origin)) lines.push(`CONSOLE_PUBLIC_URL=${origin}`);
	return `${lines.join('\n')}\n`;
}

/**
 * @param {object} [options]
 * @param {string} [options.root]
 * @param {() => Map<string, string>} [options.read]       the folder's values (default: Infisical, your own login)
 * @param {typeof spawnSync} [options.run]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {boolean} [options.skipServerCheck]
 * @param {(line: string) => void} [options.say]
 * @param {typeof exportFolder} [options.exportImpl]  the Infisical read behind the default `read`
 */
export async function start({
	root = ROOT,
	read,
	exportImpl = exportFolder,
	run = spawnSync,
	fetchImpl = fetch,
	env = process.env,
	skipServerCheck = false,
	say = (line) => console.log(line),
} = {}) {
	const values = (
		read ??
		(() => {
			const project = toolsProject(loadInventory());
			return exportImpl({
				projectId: project.projectId,
				environment: project.environment,
				folder: SERVER_FOLDER,
			});
		})
	)();
	const missing = TUNNEL_NAMES.filter((name) => !values.get(name));
	if (missing.length)
		throw new TunnelError(
			`Infisical /${SERVER_FOLDER} is missing ${missing.join(', ')} (docker/release-console/README.md).`,
		);
	const origin = /** @type {string} */ (values.get('CONSOLE_ORIGIN'));
	if (!/^https:\/\/[a-z0-9.-]+$/.test(origin))
		throw new TunnelError('CONSOLE_ORIGIN must be the console’s https address.');
	const port = Number(env.CONSOLE_PORT ?? 4400);
	const access =
		env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET
			? { 'CF-Access-Client-Id': env.CF_ACCESS_CLIENT_ID, 'CF-Access-Client-Secret': env.CF_ACCESS_CLIENT_SECRET }
			: {};
	const local = await askConsole(`http://127.0.0.1:${port}`, { fetchImpl });
	const remote = await askConsole(origin, { fetchImpl, headers: access });
	for (const line of mayStart({ local, remote, origin, skipServerCheck })) say(line);
	mkdirSync(join(root, 'docker/release-console/env'), { recursive: true, mode: 0o700 });
	replaceFile(join(root, TUNNEL_ENV_FILE), tunnelEnvText(values), 0o600);
	replaceFile(join(root, TUNNEL_TOKEN_FILE), `${values.get('CONSOLE_TUNNEL_TOKEN')}\n`, 0o600);
	say(`Wrote ${TUNNEL_ENV_FILE} (${ACCESS_NAMES.filter((n) => values.get(n)).join(', ')}) and ${TUNNEL_TOKEN_FILE}.`);
	compose(run, root, ['up', '--detach', '--wait', 'console'], 'the console (with the Access check on)');
	compose(run, root, ['--profile', 'tunnel', 'up', '--detach', 'tunnel'], 'the tunnel’s connector');
	say(
		`${origin} now reaches this Mac’s console. The agents send here; whatever they kept while no console answered comes first.`,
	);
}

/** Stops the connector on this Mac; the agents keep their frames until a console answers again. */
export function stop({ root = ROOT, run = spawnSync, say = (line) => console.log(line) } = {}) {
	compose(run, root, ['--profile', 'tunnel', 'rm', '--stop', '--force', 'tunnel'], 'stopping the tunnel’s connector');
	say(
		'The tunnel’s connector on this Mac is stopped. The agents keep their frames (7 days) until a console answers.',
	);
}

/** Whether the connector runs here, and what this Mac's console says about itself. */
export async function status({
	root = ROOT,
	run = spawnSync,
	fetchImpl = fetch,
	env = process.env,
	say = (line) => console.log(line),
} = {}) {
	const ps = run('docker', ['ps', '--filter', `name=^${CONTAINER}$`, '--format', '{{.Status}}'], {
		cwd: root,
		encoding: 'utf8',
	});
	const up = String(ps.stdout ?? '').trim();
	say(up ? `Tunnel connector on this Mac: ${up}.` : 'Tunnel connector on this Mac: not running.');
	say(
		`Access settings file: ${existsSync(join(root, TUNNEL_ENV_FILE)) ? 'written' : 'none (no Access check here)'}.`,
	);
	const local = await askConsole(`http://127.0.0.1:${Number(env.CONSOLE_PORT ?? 4400)}`, { fetchImpl });
	say(
		local.kind === 'brief'
			? `This Mac’s console: ${local.brief.state === 'active' ? 'holds the data' : `handed its data over (${local.brief.since})`}.`
			: 'This Mac’s console: not answering.',
	);
}

function compose(run, root, args, what) {
	const r = run('docker', [...COMPOSE, ...args], { cwd: root, stdio: 'inherit' });
	if (r.status !== 0) throw new TunnelError(`docker compose failed for ${what}; its output is above.`);
}

/** The command line: `start [--server-moved-out]`, `stop` or `status`. */
export async function main(argv, deps = {}) {
	const [action = 'status', ...flags] = argv;
	if (action === 'start') return start({ ...deps, skipServerCheck: flags.includes('--server-moved-out') });
	if (action === 'stop') return stop(deps);
	if (action === 'status') return status(deps);
	throw new TunnelError('Use: pnpm console:tunnel start [--server-moved-out] | stop | status');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		await main(process.argv.slice(2));
	} catch (error) {
		console.error(
			error instanceof TunnelError || error instanceof SecretsError ? error.message : describeError(error),
		);
		process.exitCode = 1;
	}
}
