/**
 * Where the portal's API reference may send (Servers Anywhere brief B): Scalar's Test Request goes to the API
 * sandbox at /sandbox/api/ on the portal's own address, and the portal's Nginx passes that on to the staging
 * sandbox only, never production. The address is fixed when the image is built (build argument
 * PORTAL_SANDBOX_URL, written into the image) and this check fails the build otherwise:
 *  - the address is empty (no sandbox: /sandbox/api/ answers 503) or a staging-only private name,
 *    `http(s)://<name>.staging.internal[:port]`, as the layouts name every part (`<part>.<env>.internal`);
 *  - the built Scalar child names no production host, and the OpenAPI document lists none as a server.
 *
 *   node scripts/portal/sandbox-target.mjs --target "<address, or empty>" [--site <site folder>] [--write <file>]
 *
 * `--write` saves the checked address (one line, empty when there is none) for the image's start step.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The shop's live hosts: the API, the shop, the admin and the origin. Staging's own hosts are not among them. */
export const PRODUCTION_HOSTS = [
	'sahatextile.com',
	'www.sahatextile.com',
	'api.sahatextile.com',
	'admin.sahatextile.com',
	'origin.sahatextile.com',
];

const PRODUCTION = /(?<![a-z0-9.@-])(?:(?:www|api|admin|origin)\.)?sahatextile\.com(?![a-z0-9-])/gi;
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const STAGING_INTERNAL = new RegExp(`^(?:${LABEL}\\.)+staging\\.internal$`);

/** The sandbox address, checked: '' (none) or `http(s)://<host>[:port]`; anything else throws, saying why. */
export function checkSandboxTarget(value) {
	const text = String(value ?? '').trim();
	if (text === '') return '';
	let url;
	try {
		url = new URL(text);
	} catch {
		throw new Error(`The sandbox address "${text}" is not an address.`);
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('The sandbox address must be http(s).');
	if (url.username || url.password) throw new Error('The sandbox address may not carry a user or password.');
	if (url.pathname !== '/' || url.search || url.hash) {
		throw new Error('The sandbox address is a host and port only, with no path or query.');
	}
	if (
		!STAGING_INTERNAL.test(url.hostname) ||
		url.hostname.split('.').some((label) => /^prod(uction)?$/.test(label))
	) {
		throw new Error(
			`The sandbox must be staging's: a <name>.staging.internal address, never "${url.hostname}" (Servers Anywhere brief B).`,
		);
	}
	return `${url.protocol}//${url.host}`;
}

/** The production hosts named in `text` (an e-mail address at the domain is not a host). */
export function productionHostsIn(text) {
	return [...new Set([...text.matchAll(PRODUCTION)].map((match) => match[0].toLowerCase()))];
}

/** Every file under `directory`, as paths relative to it. */
async function filesUnder(directory, prefix = '') {
	const found = [];
	for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
		const path = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) found.push(...(await filesUnder(directory, path)));
		else found.push(path);
	}
	return found;
}

/**
 * The production hosts a built site could send Test Request to: anywhere in the Scalar child's text files, and in
 * the OpenAPI document's `servers` (its prose may name the shop; only a server is somewhere Scalar sends).
 */
export async function productionHostsInSite(site) {
	const findings = [];
	const reference = join(site, 'api', 'reference');
	for (const file of await filesUnder(reference)) {
		if (!/\.(?:html|js|mjs|css|json|txt|map)$/.test(file)) continue;
		const hosts = productionHostsIn(await readFile(join(reference, file), 'utf8'));
		if (hosts.length > 0) findings.push({ file: `api/reference/${file}`, hosts });
	}
	const document = JSON.parse(await readFile(join(site, 'api', 'openapi.json'), 'utf8'));
	const servers = Array.isArray(document.servers) ? document.servers : [];
	const hosts = productionHostsIn(servers.map((server) => String(server?.url ?? '')).join('\n'));
	if (hosts.length > 0) findings.push({ file: 'api/openapi.json (servers)', hosts });
	return findings;
}

/** `--target` (required, may be empty), `--site` and `--write` (both optional). */
export function argsOf(argv) {
	const read = (name) => {
		const index = argv.indexOf(name);
		return index >= 0 ? (argv[index + 1] ?? '') : undefined;
	};
	const target = read('--target');
	if (target === undefined) {
		throw new Error(
			'Usage: node scripts/portal/sandbox-target.mjs --target "<address, or empty>" [--site <folder>] [--write <file>]',
		);
	}
	return { target, site: read('--site'), write: read('--write') };
}

/** Checks everything and writes the address; throws with every problem named. */
export async function main(argv = process.argv.slice(2), { print = console.log } = {}) {
	const args = argsOf(argv);
	const target = checkSandboxTarget(args.target);
	if (args.site) {
		const findings = await productionHostsInSite(args.site);
		if (findings.length > 0) {
			throw new Error(
				`The API reference names production hosts, and its Test Request may only reach staging's sandbox:\n${findings
					.map((finding) => `  ${finding.file}: ${finding.hosts.join(', ')}`)
					.join('\n')}`,
			);
		}
	}
	if (args.write) await writeFile(args.write, `${target}\n`, 'utf8');
	print(
		target
			? `[portal:sandbox] Test Request sends to staging's sandbox (${target}); no production host in the reference.`
			: '[portal:sandbox] No sandbox in this build: /sandbox/api/ answers 503; no production host in the reference.',
	);
	return target;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((error) => {
		process.stderr.write(`[portal:sandbox] ${error.message}\n`);
		process.exitCode = 1;
	});
}
