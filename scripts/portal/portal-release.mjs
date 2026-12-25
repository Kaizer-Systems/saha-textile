#!/usr/bin/env node
/**
 * The portal's deploy to its server (.github/workflows/deploy-tools.yml, part portal; Servers Anywhere brief B: "each
 * merge to dev can deploy the portal through the tools environment"). Two commands, run as the tools environment's
 * deploy identity github-deploy-tools (INFISICAL_TOKEN, scripts/secrets/github-login.mjs), reading the tools project,
 * saha-textile-tools · prod · /tools (serve.mjs readFromInfisical):
 *
 *   node scripts/portal/portal-release.mjs files --image ghcr.io/<owner>/saha-textile-developer-portal@sha256:… \
 *       --answers-image ghcr.io/<owner>/saha-textile-portal-answers@sha256:… --out <dir>
 *       The folder the job ships over SSH to the tools server's receive-console.sh (`portal start`):
 *         compose.yaml       docker/developer-portal/compose.yaml, as it is
 *         compose.env        PORTAL_IMAGE and PORTAL_ANSWERS_IMAGE, each pinned by digest
 *         env/tunnel-token   the portal tunnel's token, one line (0600; the server makes it cloudflared's own, 0400)
 *         env/answers.env    the portal's own program: PORTAL_ACCESS_TEAM, PORTAL_ACCESS_AUD, PORTAL_LOGINS (everyone
 *                            who can sign in: `pnpm portal:logins`) and PORTAL_LINK_CHECK_CLIENT_ID from /tools, each
 *                            checked (0600; 0400 on the server)
 *
 *   node scripts/portal/portal-release.mjs gate
 *       The release check: `pnpm portal:gate` (access-gate.mjs) with only its four names from /tools
 *       (PORTAL_LINK_CHECK_CLIENT_ID, PORTAL_LINK_CHECK_CLIENT_SECRET, PORTAL_ORIGIN_ADDRESS, PORTAL_ACCESS_TEAM).
 *       Exits 1 unless every check passes.
 *
 * Values never reach the log: it prints file and check names, and pass or fail.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ORIGIN_HEADER, read as readUrl, main as runGate } from './access-gate.mjs';
import { loadAccessConfig } from './access-config.mjs';
import { readFromInfisical } from './serve.mjs';
import { ROOT, SecretsError, describeError } from '../secrets/inventory.mjs';

/** The names the release gate reads (access-gate.mjs), and no other. */
export const GATE_NAMES = [
	'PORTAL_LINK_CHECK_CLIENT_ID',
	'PORTAL_LINK_CHECK_CLIENT_SECRET',
	'PORTAL_ORIGIN_ADDRESS',
	'PORTAL_ACCESS_TEAM',
];
const IMAGE = /^ghcr\.io\/[a-z0-9-]+\/saha-textile-developer-portal@sha256:[0-9a-f]{64}$/;
const ANSWERS_IMAGE = /^ghcr\.io\/[a-z0-9-]+\/saha-textile-portal-answers@sha256:[0-9a-f]{64}$/;
/** The portal's own program's names from /tools (apps/portal-answers settings), and no other. */
export const ANSWERS_NAMES = [
	'PORTAL_ACCESS_TEAM',
	'PORTAL_ACCESS_AUD',
	'PORTAL_LOGINS',
	'PORTAL_LINK_CHECK_CLIENT_ID',
];
const TEAM = /^[a-z0-9-]+$/;
const AUD = /^[0-9a-f]{64}$/;
/** The list `pnpm portal:logins` saves: base64url, on one line (apps/portal-answers/src/logins.ts packLogins). */
const LOGINS = /^[A-Za-z0-9_-]{16,}$/;
/** A Cloudflare Access service token's client ID. */
const CLIENT_ID = /^[a-z0-9]+\.access$/;
const TOKEN = /^[A-Za-z0-9+/=_-]{40,}$/;
const USAGE =
	'Use: portal-release.mjs files --image <ghcr.io/…/saha-textile-developer-portal@sha256:…> --answers-image <ghcr.io/…/saha-textile-portal-answers@sha256:…> --out <dir> | gate';

export class PortalReleaseError extends Error {}

/**
 * The folder's two written files, checked: the image pinned by digest and a tunnel token on one line.
 * @param {Map<string, string>} values  /tools
 * @param {string} image
 * @param {{ folder: string, name: string }} token  where access.json says the tunnel's token is
 */
export function portalFiles(values, image, token, answersImage) {
	if (!IMAGE.test(image)) throw new PortalReleaseError('The image must be the portal image pinned by digest.');
	if (!ANSWERS_IMAGE.test(answersImage))
		throw new PortalReleaseError('The answers image must be the answers program image pinned by digest.');
	const value = values.get(token.name)?.trim() ?? '';
	if (!value) throw new PortalReleaseError(`Infisical ${token.folder} is missing ${token.name}.`);
	if (!TOKEN.test(value)) throw new PortalReleaseError(`${token.name} is not a tunnel token.`);
	return {
		composeEnv: `PORTAL_IMAGE=${image}\nPORTAL_ANSWERS_IMAGE=${answersImage}\n`,
		tunnelToken: `${value}\n`,
		answersEnv: answersSettings(values, token.folder),
	};
}

/**
 * The program's settings file, each name checked and never quoted back: the Access team (its name alone), the Access
 * application's audience tag, everyone who can sign in (one of them a developer; the program checks the rest of the
 * list when it starts), and the release check's service token by its client ID, never its secret.
 * @param {Map<string, string>} values  /tools
 * @param {string} folder  for the messages
 */
export function answersSettings(values, folder) {
	const read = (name) => values.get(name)?.trim() ?? '';
	const missing = ANSWERS_NAMES.filter((name) => !read(name));
	if (missing.length) throw new PortalReleaseError(`Infisical ${folder} is missing ${missing.join(', ')}.`);
	if (!TEAM.test(read('PORTAL_ACCESS_TEAM')))
		throw new PortalReleaseError('PORTAL_ACCESS_TEAM is not an Access team name.');
	if (!AUD.test(read('PORTAL_ACCESS_AUD')))
		throw new PortalReleaseError('PORTAL_ACCESS_AUD is not an Access application tag.');
	if (!hasDeveloper(read('PORTAL_LOGINS')))
		throw new PortalReleaseError('PORTAL_LOGINS is not the list pnpm portal:logins saves.');
	if (!CLIENT_ID.test(read('PORTAL_LINK_CHECK_CLIENT_ID')))
		throw new PortalReleaseError('PORTAL_LINK_CHECK_CLIENT_ID is not an Access client ID.');
	return `${ANSWERS_NAMES.map((name) => `${name}=${read(name)}`).join('\n')}\n`;
}

/** Whether a packed list opens and has a developer in it, so a release never ends with a portal nobody can open. */
function hasDeveloper(packed) {
	if (!LOGINS.test(packed)) return false;
	try {
		const list = JSON.parse(Buffer.from(packed, 'base64url').toString('utf8'));
		return Array.isArray(list) && list.some((login) => login?.role === 'developer');
	} catch {
		return false;
	}
}

/**
 * Writes the folder.
 * @param {{ image: string, answersImage: string, out: string, root?: string, config?: ReturnType<typeof loadAccessConfig>, read?: (folder: string) => Map<string, string> }} options
 */
export function writePortalRelease({
	image,
	answersImage,
	out,
	root = ROOT,
	config = loadAccessConfig(),
	read = readFromInfisical,
}) {
	const token = config.tunnel.token;
	const files = portalFiles(read(token.folder.slice(1)), image, token, answersImage);
	mkdirSync(join(out, 'env'), { recursive: true, mode: 0o700 });
	copyFileSync(join(root, 'docker/developer-portal/compose.yaml'), join(out, 'compose.yaml'));
	writeFileSync(join(out, 'compose.env'), files.composeEnv, { mode: 0o600 });
	writeFileSync(join(out, 'env/tunnel-token'), files.tunnelToken, { mode: 0o600 });
	writeFileSync(join(out, 'env/answers.env'), files.answersEnv, { mode: 0o600 });
	return ['compose.yaml', 'compose.env', 'env/tunnel-token', 'env/answers.env'];
}

/** How long the release check waits for the portal's tunnel connector to register: 18 tries, 5 s apart. */
export const TUNNEL_TRIES = 18;
export const TUNNEL_DELAY_MS = 5000;

/**
 * Waits until the portal answers through its tunnel and Access with the link checker's token, which it does once the
 * server's connector has registered with Cloudflare (until then Cloudflare answers for the tunnel itself, with no
 * X-Saha-Textile-Portal header). True as soon as it does; false after the last try.
 * @param {string} host
 * @param {Record<string, string>} headers  the service token's two headers
 * @param {{ tries?: number, delayMs?: number, get?: typeof readUrl, sleep?: (ms: number) => Promise<void> }} [io]
 */
export async function waitForTunnel(
	host,
	headers,
	{
		tries = TUNNEL_TRIES,
		delayMs = TUNNEL_DELAY_MS,
		get = readUrl,
		sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
	} = {},
) {
	for (let attempt = 1; attempt <= tries; attempt += 1) {
		const answer = await get(`https://${host}/`, headers);
		if (!answer.error && answer.headers.get(ORIGIN_HEADER)) return true;
		if (attempt < tries) await sleep(delayMs);
	}
	return false;
}

/**
 * The release gate with its four names from /tools as its whole environment: nothing else from Infisical or the job.
 * First it waits, bounded, for the portal's tunnel connector to register, so a check never runs against a portal
 * Cloudflare cannot reach yet; when it never registers the check fails.
 * @param {{ read?: (folder: string) => Map<string, string>, gate?: typeof runGate, print?: (line: string) => void, wait?: typeof waitForTunnel, config?: ReturnType<typeof loadAccessConfig> }} [io]
 */
export async function releaseCheck({
	read = readFromInfisical,
	gate = runGate,
	print = console.log,
	wait = waitForTunnel,
	config = loadAccessConfig(),
} = {}) {
	const values = read('tools');
	const missing = GATE_NAMES.filter((name) => !values.get(name)?.trim());
	if (missing.length) throw new PortalReleaseError(`Infisical /tools is missing ${missing.join(', ')}.`);
	const env = Object.fromEntries(GATE_NAMES.map((name) => [name, /** @type {string} */ (values.get(name)).trim()]));
	const token = {
		'CF-Access-Client-Id': env.PORTAL_LINK_CHECK_CLIENT_ID,
		'CF-Access-Client-Secret': env.PORTAL_LINK_CHECK_CLIENT_SECRET,
	};
	print(`Waiting for ${config.host} to answer through its tunnel…`);
	if (!(await wait(config.host, token))) {
		print(
			`FAIL  tunnel · ${config.host}: the portal did not answer through its tunnel within ${(TUNNEL_TRIES * TUNNEL_DELAY_MS) / 1000} s`,
		);
		return false;
	}
	return gate([], { env, print });
}

/** `files --image <ref> --answers-image <ref> --out <dir>` or `gate`. */
export function parseArgs(argv) {
	const [command, ...rest] = argv.filter((arg) => arg !== '--');
	if (command === 'gate' && rest.length === 0) return { command };
	const at = (flag) => {
		const i = rest.indexOf(flag);
		return i >= 0 ? rest[i + 1] : undefined;
	};
	const image = at('--image');
	const answersImage = at('--answers-image');
	const out = at('--out');
	if (command !== 'files' || !image || !answersImage || !out) throw new PortalReleaseError(USAGE);
	return { command, image, answersImage, out: resolve(out) };
}

/** Runs one command; resolves to the exit code. */
export async function cli(argv, { write = writePortalRelease, check = releaseCheck, print = console.error } = {}) {
	try {
		const args = parseArgs(argv);
		if (args.command === 'gate') return (await check()) ? 0 : 1;
		print(`Portal release written: ${write(args).join(', ')}.`);
		return 0;
	} catch (error) {
		print(
			error instanceof PortalReleaseError || error instanceof SecretsError ? error.message : describeError(error),
		);
		return 1;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await cli(process.argv.slice(2));
}
