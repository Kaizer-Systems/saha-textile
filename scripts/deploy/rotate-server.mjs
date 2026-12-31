#!/usr/bin/env node
/**
 * Takes a server's address out of Cloudflare's DNS for the public names it serves, or puts it back (the Rotation
 * workflow, .github/workflows/rotation.yml; the Release Console's Server rotation): with several servers behind one
 * name, each name has an A record per server, and a server taken out gets no new visitors while it is mended.
 *
 *   rotate-server.mjs <environment> <server> out|in       SERVER_ADDRESS: the server's own public IPv4 (rotate-server.sh)
 *
 * The names are the public hosts of the parts the server's edge serves in this commit's layout (shop, admin, API:
 * STOREFRONT_HOST, ADMIN_HOST, API_HOST in Infisical /deployment). Out removes the server's A record from each of them,
 * and never the last address of a name: then nothing is changed at all. In adds it back, proxied as the name's other
 * records are. The zone is CLOUDFLARE_ZONE_ID (/api); the token CLOUDFLARE_DNS_TOKEN (/infrastructure), a token that
 * may edit that zone's DNS only.
 *
 * The repository is public: it prints names and counts only, never the address or the token.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { isPublic, loadLayout } from './layout/layout.mjs';
import { ENVIRONMENTS, PARTS } from './layout/parts.mjs';
import { buildPlan } from './layout/plan.mjs';
import { readInfisical, ROOT } from './plan-layout.mjs';

export const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';

/** A public IPv4 address (a server's own, from its droplet's metadata). */
export const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

export class RotationError extends Error {}

/**
 * @typedef {{ id: string, name: string, content: string, proxied: boolean }} ARecord
 * @typedef {(url: string, init?: { method?: string, headers?: Record<string, string>, body?: string }) =>
 *   Promise<{ ok: boolean, status: number, json: () => Promise<unknown> }>} Fetch
 */

/**
 * One call to Cloudflare's API; its `result`, or a RotationError naming the step (never the token).
 * @param {Fetch} request
 * @param {string} token
 * @param {string} path
 * @param {string} step
 * @param {{ method?: string, body?: unknown }} [options]
 */
async function cloudflare(request, token, path, step, { method = 'GET', body } = {}) {
	const answer = await request(`${CLOUDFLARE_API}${path}`, {
		method,
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const json = /** @type {{ success?: boolean, result?: unknown }} */ (await answer.json().catch(() => ({})));
	if (!answer.ok || json.success === false) throw new RotationError(`Cloudflare refused ${step} (${answer.status}).`);
	return json.result;
}

/**
 * Takes <address> out of, or back into, each of <names>' A records. Answers the lines to print.
 * @param {{ zone: string, token: string, server: string, address: string, names: string[], direction: 'out' | 'in',
 *   request: Fetch }} options
 * @returns {Promise<string[]>}
 */
export async function rotate({ zone, token, server, address, names, direction, request }) {
	const records = /** @type {ARecord[]} */ (
		await cloudflare(request, token, `/zones/${zone}/dns_records?type=A&per_page=5000`, 'the list of A records')
	);
	const of = (/** @type {string} */ name) => records.filter((record) => record.name === name);
	/** @type {string[]} */
	const lines = [];
	if (direction === 'out') {
		const mine = records.filter((record) => names.includes(record.name) && record.content === address);
		// Every name keeps another address, or nothing is changed.
		for (const record of mine) {
			if (of(record.name).every((other) => other.content === address)) {
				throw new RotationError(`${server} holds the last address of ${record.name}: nothing was changed.`);
			}
		}
		for (const record of mine) {
			await cloudflare(request, token, `/zones/${zone}/dns_records/${record.id}`, `removing ${record.name}`, {
				method: 'DELETE',
			});
			const left = of(record.name).filter((other) => other.content !== address).length;
			lines.push(`${record.name}: ${server} taken out; ${left} address${left > 1 ? 'es' : ''} left.`);
		}
		if (mine.length === 0) lines.push(`${server} holds none of ${names.join(', ')}: nothing to take out.`);
		return lines;
	}
	for (const name of names) {
		const now = of(name);
		if (now.some((record) => record.content === address)) {
			lines.push(`${name}: ${server} is in already.`);
			continue;
		}
		await cloudflare(request, token, `/zones/${zone}/dns_records`, `adding ${name}`, {
			method: 'POST',
			body: { type: 'A', name, content: address, proxied: now[0]?.proxied ?? true, ttl: 1 },
		});
		lines.push(`${name}: ${server} put back; ${now.length + 1} addresses.`);
	}
	return lines;
}

/**
 * The public names <server> serves in <environment>'s layout: its edge's own public parts and those it forwards.
 * @param {string} environment
 * @param {string} server
 * @param {Map<string, string>} deployment  Infisical /deployment
 * @param {string} root
 */
export function serverNames(environment, server, deployment, root) {
	// As its servers run, also when it wouldn't fit any more.
	const { layout, problems } = loadLayout({ root, environment, fit: false });
	if (!layout) throw new RotationError(`The ${environment} layout file is not valid: ${problems.join(' ')}`);
	const plan = buildPlan(layout).servers.find((item) => item.name === server);
	if (!plan) throw new RotationError(`The ${environment} layout has no server ${server}.`);
	const parts = [...plan.parts.filter(isPublic), ...plan.forwards];
	const names = parts.map((part) => deployment.get(/** @type {string} */ (PARTS[part].host)) ?? '').filter(Boolean);
	if (names.length === 0) throw new RotationError(`${server} serves no public name, so it is in no rotation.`);
	return names;
}

/**
 * @param {string[]} argv
 * @param {{ stdout: (line: string) => void, stderr: (line: string) => void, env?: Record<string, string | undefined>,
 *   read?: typeof readInfisical, request?: Fetch, root?: string }} io
 */
export async function main(argv, io) {
	const [environment, server, direction] = argv;
	const env = io.env ?? process.env;
	const read = io.read ?? readInfisical;
	try {
		if (!environment || !ENVIRONMENTS.includes(environment) || environment === 'tools') {
			throw new RotationError('Usage: rotate-server.mjs production|staging|development <server> out|in');
		}
		if (direction !== 'out' && direction !== 'in') throw new RotationError('Say out or in.');
		const address = env.SERVER_ADDRESS ?? '';
		if (!IPV4.test(address)) throw new RotationError(`${server} did not say its public address.`);
		const token = read(environment, 'infrastructure')?.get('CLOUDFLARE_DNS_TOKEN') ?? '';
		if (!token) throw new RotationError('/infrastructure in Infisical has no CLOUDFLARE_DNS_TOKEN.');
		const zone = read(environment, 'api')?.get('CLOUDFLARE_ZONE_ID') ?? '';
		if (!zone) throw new RotationError('/api in Infisical has no CLOUDFLARE_ZONE_ID.');
		const deployment = read(environment, 'deployment') ?? new Map();
		const names = serverNames(environment, String(server), deployment, io.root ?? ROOT);
		const lines = await rotate({
			zone,
			token,
			server: String(server),
			address,
			names,
			direction,
			request: io.request ?? /** @type {Fetch} */ (/** @type {unknown} */ (fetch)),
		});
		for (const line of lines) io.stdout(line);
		return 0;
	} catch (error) {
		if (!(error instanceof RotationError)) throw error;
		io.stderr(`FAILED: ${error.message}`);
		return 1;
	}
}

// Run as a command (the real path: a temporary folder on macOS sits behind a symbolic link).
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = await main(process.argv.slice(2), {
		stdout: (line) => console.log(line),
		stderr: (line) => console.error(line),
	});
}
