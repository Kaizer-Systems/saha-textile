/**
 * The developer portal's release gate (Servers Anywhere brief B, "Release tests"; DEC-PORTAL-PRIVATE-ACCESS Q6 A:
 * "Origin-bypass tests in every portal release"). A portal release counts only when every check passes:
 *
 *  1. Without access, every probe (home page, deep page, JS chunk, search index, Storybook file, TypeDoc data, API
 *     reference, OpenAPI document, database catalogue, build manifest, guides index) gets Cloudflare Access's sign-in
 *     (a redirect to <team>.cloudflareaccess.com/cdn-cgi/access/login), never content: no answer from the portal
 *     itself (its X-Saha-Textile-Portal header, whatever the status) and none of the file's text.
 *  2. A made-up service token gets no content either.
 *  3. The portal's own sign-in stands behind Access: with the CI link checker's service token alone, every probe gets
 *     that sign-in (a redirect to /__portal/login, or 401 for a file), never content. The token then opens the ten
 *     minutes the portal keeps for this check (POST /__portal/machine), and every probe is read from the portal itself
 *     (the guides index may answer 404 while the guides volume is empty), every answer carries X-Robots-Tag noindex,
 *     and the Docusaurus pages carry the robots noindex tag.
 *  4. That token opens none of the other hosts (releaseGate.otherHosts): it is the portal's alone.
 *  5. Straight to the server's address, every port in releaseGate.originPorts refuses or drops the connection.
 *  6. The live CA questionnaire's answers (/live/): without access, Cloudflare Access's sign-in; with the link
 *     checker's token, its ten minutes included, the portal passes the request on and its program refuses it (401 or
 *     403), because this check is no person. No answers ever reach a token.
 *
 *   node scripts/portal/access-gate.mjs [--site <built site>] [--team <zero trust team>] [--base <url>]
 *     environment: PORTAL_LINK_CHECK_CLIENT_ID, PORTAL_LINK_CHECK_CLIENT_SECRET (the token, from Infisical /tools),
 *                  PORTAL_ORIGIN_ADDRESS (the portal server's public address, from Infisical), PORTAL_ACCESS_TEAM
 *
 * The probe list comes from the release itself (/portal-probes.json, read with the token) or from a built site
 * (`--site`). Every line printed names a check and pass or fail; never an address, a token or page content (the
 * repository is public, and so are its workflow logs). `--base` points the reads somewhere else than
 * https://<host> (a local stand-in for Cloudflare, in tests).
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ACCESS_FILE, loadAccessConfig } from './access-config.mjs';

export const ORIGIN_HEADER = 'x-saha-textile-portal';
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_BODY = 512 * 1024;

/** One read, redirects not followed. Answers `{ status, headers, body }`, or `{ error }` when nothing answered. */
export async function read(url, headers = {}, { fetchImpl = fetch, timeoutMs = 15_000, ...request } = {}) {
	try {
		const response = await fetchImpl(url, {
			...request,
			headers,
			redirect: 'manual',
			signal: AbortSignal.timeout(timeoutMs),
		});
		const body = (await response.text()).slice(0, MAX_BODY);
		return { status: response.status, headers: response.headers, body };
	} catch (error) {
		return { error: error instanceof Error ? error.name : 'Error' };
	}
}

/** Whether an answer is Cloudflare Access's sign-in redirect (to `team`'s login page when a team is named). */
export function isAccessSignIn(answer, team) {
	if (answer.error || !REDIRECTS.has(answer.status)) return false;
	let location;
	try {
		location = new URL(answer.headers.get('location') ?? '');
	} catch {
		return false;
	}
	const hostMatches = team
		? location.hostname === `${team}.cloudflareaccess.com`
		: location.hostname.endsWith('.cloudflareaccess.com');
	return location.protocol === 'https:' && hostMatches && location.pathname.startsWith('/cdn-cgi/access/login');
}

/** Whether an answer came from the portal's own server (its marker header). */
export function fromPortal(answer) {
	return !answer.error && answer.headers.has(ORIGIN_HEADER);
}

/** Whether an answer is the portal's own sign-in: a page sent to /__portal/login, or a file refused. */
export function isPortalSignIn(answer) {
	if (!fromPortal(answer)) return false;
	if (answer.status === 401) return true;
	return answer.status === 303 && String(answer.headers.get('location')).startsWith('/__portal/login?next=');
}

/**
 * A slice of a file's text that only that file holds, to look for in an unauthorised answer. Taken from the part a
 * read keeps (the first MAX_BODY characters), so a large file's slice is never beyond what an answer is checked for.
 */
export function fingerprintOf(whole) {
	if (typeof whole !== 'string' || whole.length < 24) return null;
	const text = whole.slice(0, MAX_BODY);
	const length = Math.min(64, text.length);
	const start = Math.floor((text.length - length) / 2);
	return text.slice(start, start + length);
}

/** Whether an unauthorised answer gave anything away. */
function leaks(answer, fingerprint) {
	return Boolean(fingerprint && !answer.error && answer.body.includes(fingerprint));
}

/** What an answer was, in words fit for a public log. */
export function describe(answer, team) {
	if (answer.error) return `no answer (${answer.error})`;
	if (isAccessSignIn(answer, team)) return 'Cloudflare Access sign-in';
	if (isPortalSignIn(answer)) return "the portal's own sign-in";
	if (fromPortal(answer)) return `${answer.status} from the portal itself`;
	if (REDIRECTS.has(answer.status)) return `${answer.status} redirect, not to the Access sign-in`;
	return `${answer.status}`;
}

/** A probe list must name paths on the host only. */
export function checkProbes(probes) {
	if (!Array.isArray(probes) || probes.length === 0) throw new Error('The probe list is empty.');
	for (const probe of probes) {
		if (
			typeof probe?.name !== 'string' ||
			typeof probe.path !== 'string' ||
			!probe.path.startsWith('/') ||
			probe.path.startsWith('//')
		) {
			throw new Error('The probe list names something other than a path on the portal.');
		}
	}
	return probes;
}

/** TCP to `address:port`: 'open', or how it failed ('refused', 'timeout', 'unreachable'). */
export function connect(address, port, timeoutMs = 4_000, create = createConnection) {
	return new Promise((resolvePromise) => {
		const socket = create({ host: address, port });
		const finish = (result) => {
			socket.destroy();
			resolvePromise(result);
		};
		socket.setTimeout(timeoutMs, () => finish('timeout'));
		socket.once('connect', () => finish('open'));
		socket.once('error', (error) => finish(error.code === 'ECONNREFUSED' ? 'refused' : 'unreachable'));
	});
}

/**
 * Runs every check. Returns `{ results: [{ check, name, pass, detail }], passed }`; prints nothing itself.
 * `env` holds the token, the server's address and the team; `site` a built site to read the probes from.
 */
export async function runGate({
	config,
	env = process.env,
	site,
	team = env.PORTAL_ACCESS_TEAM || undefined,
	base,
	fetchImpl = fetch,
	connectImpl = connect,
	timeoutMs = 15_000,
}) {
	const results = [];
	const note = (check, name, pass, detail) => results.push({ check, name, pass, detail });
	const origin = (base ?? `https://${config.host}`).replace(/\/$/, '');
	const get = (url, headers) => read(url, headers, { fetchImpl, timeoutMs });

	const token = config.serviceTokens[0];
	const id = env[token.clientId.name];
	const secret = env[token.clientSecret.name];
	const tokenAlone = id && secret ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } : null;
	/** The token with the ten minutes the portal opens for this check. */
	let withToken = null;

	// The probes, and each file's text as the authorised reader (or the built site) sees it.
	let probes;
	const texts = new Map();
	if (tokenAlone) {
		const entered = await read(
			`${origin}/__portal/machine`,
			{ ...tokenAlone, 'Content-Type': 'application/json', 'X-Portal-Request': 'identity-loom' },
			{ fetchImpl, timeoutMs, method: 'POST', body: '{}' },
		);
		const session = entered.error ? undefined : entered.headers.getSetCookie()[0]?.split(';', 1)[0];
		if (entered.status !== 200 || !fromPortal(entered) || !session) {
			note(
				'sign-in',
				'ten minutes for this check',
				false,
				`the portal did not open them: ${describe(entered, team)}`,
			);
			return { results, passed: false };
		}
		withToken = { ...tokenAlone, Cookie: session };
		const answer = await get(`${origin}/portal-probes.json`, withToken);
		if (answer.status !== 200 || !fromPortal(answer)) {
			note(
				'probes',
				'probe list',
				false,
				`the token could not read /portal-probes.json: ${describe(answer, team)}`,
			);
			return { results, passed: false };
		}
		probes = checkProbes(JSON.parse(answer.body));
	} else if (site) {
		probes = checkProbes(JSON.parse(await readFile(join(site, 'portal-probes.json'), 'utf8')));
		for (const probe of probes) {
			// The file Nginx serves for the path: a folder's index.html, a page's .html, else the path itself.
			const file = probe.path.endsWith('/')
				? `${probe.path}index.html`
				: probe.page
					? `${probe.path}.html`
					: probe.path;
			try {
				texts.set(probe.path, await readFile(join(site, file), 'utf8'));
			} catch {
				// Not in the built site (the guides live on their own volume).
			}
		}
	} else {
		note(
			'probes',
			'probe list',
			false,
			`the gate needs the link checker's token (${token.clientId.name}, ${token.clientSecret.name}) or --site`,
		);
		return { results, passed: false };
	}

	// 3. Read with the token and its ten minutes: from the portal, noindex everywhere. With the token alone: the
	// portal's own sign-in, never content.
	if (withToken) {
		for (const probe of probes) {
			const answer = await get(`${origin}${probe.path}`, withToken);
			const problems = [];
			if (!fromPortal(answer)) problems.push(`not read from the portal: ${describe(answer, team)}`);
			else if (!(answer.status === 200 || (probe.optional && answer.status === 404))) {
				problems.push(`answered ${answer.status}`);
			}
			if (!answer.error && !/noindex/i.test(answer.headers.get('x-robots-tag') ?? '')) {
				problems.push('no X-Robots-Tag noindex');
			}
			if (
				probe.page &&
				!answer.error &&
				!/<meta[^>]+name="robots"[^>]+content="[^"]*noindex/i.test(answer.body)
			) {
				problems.push('no robots noindex tag in the page');
			}
			if (answer.status === 200) texts.set(probe.path, answer.body);
			note(
				'token',
				probe.name,
				problems.length === 0,
				problems.length ? problems.join('; ') : `read (${answer.status})`,
			);
		}
	}

	for (const probe of tokenAlone ? probes : []) {
		const answer = await get(`${origin}${probe.path}`, tokenAlone);
		const leaked = leaks(answer, fingerprintOf(texts.get(probe.path)));
		const said = describe(answer, team);
		note('sign-in', probe.name, isPortalSignIn(answer) && !leaked, leaked ? `content returned (${said})` : said);
	}

	// 1. Without access: Cloudflare's sign-in for every probe, never the portal's answer or its text.
	for (const probe of probes) {
		const answer = await get(`${origin}${probe.path}`, {});
		const fingerprint = fingerprintOf(texts.get(probe.path));
		const pass = isAccessSignIn(answer, team) && !fromPortal(answer) && !leaks(answer, fingerprint);
		const said = describe(answer, team);
		note('anonymous', probe.name, pass, leaks(answer, fingerprint) ? `content returned (${said})` : said);
	}

	// 2. A made-up token: no content.
	const madeUp = {
		'CF-Access-Client-Id': `${randomBytes(16).toString('hex')}.access`,
		'CF-Access-Client-Secret': randomBytes(32).toString('hex'),
	};
	{
		const answer = await get(`${origin}/`, madeUp);
		const refused =
			isAccessSignIn(answer, team) || (!answer.error && (answer.status === 401 || answer.status === 403));
		const fingerprint = fingerprintOf(texts.get('/'));
		const pass = refused && !fromPortal(answer) && !leaks(answer, fingerprint);
		note('made-up token', 'home page', pass, describe(answer, team));
	}

	// 6. The answers: Access in front of them, and the program's own refusal for a check that is no person.
	{
		const anonymous = await get(`${origin}/live/state`, {});
		note(
			'answers',
			'anonymous',
			isAccessSignIn(anonymous, team) && !fromPortal(anonymous),
			describe(anonymous, team),
		);
		if (withToken) {
			const answer = await get(`${origin}/live/state`, withToken);
			const pass = fromPortal(answer) && (answer.status === 401 || answer.status === 403);
			note('answers', 'this check', pass, pass ? `refused (${answer.status})` : describe(answer, team));
		}
	}

	// 4. The token is the portal's alone.
	if (withToken) {
		for (const other of config.releaseGate.otherHosts) {
			const answer = await get(`https://${other}/`, withToken);
			const pass =
				Boolean(answer.error) || isAccessSignIn(answer, team) || answer.status === 401 || answer.status === 403;
			note('token scope', other, pass, answer.error ? 'not reachable with it' : describe(answer, team));
		}
	}

	// 5. Straight to the server: no port answers.
	const address = env.PORTAL_ORIGIN_ADDRESS;
	if (!address) {
		note('origin', "server's address", false, 'not checked: PORTAL_ORIGIN_ADDRESS is not set');
	} else {
		for (const port of config.releaseGate.originPorts) {
			const outcome = await connectImpl(address, port);
			note('origin', `port ${port}`, outcome !== 'open', outcome === 'open' ? 'open to anyone' : outcome);
		}
	}

	return { results, passed: results.every((result) => result.pass) };
}

/** `--site`, `--team`, `--base`, `--file`. */
export function argsOf(argv) {
	const value = (name) => {
		const index = argv.indexOf(name);
		return index >= 0 ? argv[index + 1] : undefined;
	};
	const base = value('--base');
	if (base !== undefined && !/^https?:\/\/[^/]+\/?$/.test(base)) throw new Error('--base takes an origin only.');
	return { site: value('--site'), team: value('--team'), base, file: value('--file') ?? ACCESS_FILE };
}

export async function main(argv = process.argv.slice(2), { env = process.env, print = console.log, ...rest } = {}) {
	const args = argsOf(argv);
	const config = loadAccessConfig(args.file);
	const { results, passed } = await runGate({
		config,
		env,
		site: args.site,
		team: args.team ?? (env.PORTAL_ACCESS_TEAM || undefined),
		base: args.base,
		...rest,
	});
	print(`Developer portal release gate for ${config.host}:`);
	for (const result of results) {
		print(`${result.pass ? 'PASS' : 'FAIL'}  ${result.check} · ${result.name}: ${result.detail}`);
	}
	const failed = results.filter((result) => !result.pass).length;
	print(passed ? `Passed: ${results.length} checks.` : `Failed: ${failed} of ${results.length} checks.`);
	return passed;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	main()
		.then((passed) => {
			process.exitCode = passed ? 0 : 1;
		})
		.catch((error) => {
			process.stderr.write(`${error.message}\n`);
			process.exitCode = 1;
		});
}
