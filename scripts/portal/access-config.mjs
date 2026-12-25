/**
 * The developer portal's Cloudflare Tunnel and Access settings (Servers Anywhere brief B; DEC-PORTAL-PRIVATE-ACCESS,
 * answered Q6 A on 3 Dec 2026; a passkey in place of WARP, 25 Dec 2026), kept in docker/developer-portal/cloudflare/access.json. Nothing here writes to a
 * Cloudflare account: the file is checked against the decision's locked baseline (default deny over the whole host,
 * no "Everyone" rule, people only with a Cloudflare passkey, machines only by a named service token) and printed as
 * the steps to take in Zero Trust. The release gate (access-gate.mjs) reads the same file.
 *
 * One narrow exception (the developer, 23 Dec 2026, "Emailed code, no WARP"): an allow policy may take Cloudflare's
 * emailed one-time code instead of a passkey when it lets in a named Access group and says, in `temporary`,
 * when it goes. It exists for the live CA questionnaire's owner and CA and is deleted once it is answered.
 *
 *   node scripts/portal/access-config.mjs [--file <access.json>]     (pnpm portal:access)
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ACCESS_FILE = join(
	dirname(fileURLToPath(import.meta.url)),
	'..',
	'..',
	'docker',
	'developer-portal',
	'cloudflare',
	'access.json',
);
/** Where the tunnel sends: the Compose part's service and port (docker/developer-portal/compose.yaml). */
export const PORTAL_SERVICE = 'http://portal:8081';

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const DURATION = /^(\d{1,4})h$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;
/** Cloudflare's own names for the login methods the portal may use, with the words its screens show. */
const LOGIN_METHODS = new Map([
	['passkeys', 'Passkeys'],
	['one-time-pin', 'One-time PIN'],
]);
const SHOP_HOSTS = new Set([
	'sahatextile.com',
	'www.sahatextile.com',
	'api.sahatextile.com',
	'admin.sahatextile.com',
	'origin.sahatextile.com',
]);

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A secret's place in Infisical: `{ folder: '/tools', name: 'NAME' }`. */
function checkSecretRef(ref, where, problems) {
	if (
		!isObject(ref) ||
		typeof ref.folder !== 'string' ||
		!ref.folder.startsWith('/') ||
		!SECRET_NAME.test(ref.name)
	) {
		problems.push(`${where} must name an Infisical folder and secret, as { "folder": "/tools", "name": "NAME" }.`);
	}
}

/** Every way `config` breaks the locked baseline, in words; empty when it holds. `text` is the file as written. */
export function problemsOf(config, text = JSON.stringify(config)) {
	const problems = [];
	if (text.includes('@')) problems.push('The file holds an e-mail address; people are named in Zero Trust only.');
	if (!isObject(config)) return [...problems, 'The file must hold one JSON object.'];
	if (config.version !== 1) problems.push('version must be 1.');
	const host = config.host;
	if (typeof host !== 'string' || !HOST.test(host)) problems.push('host must be a host name.');
	else if (SHOP_HOSTS.has(host)) problems.push(`host may not be the shop's own ${host}.`);

	const tunnel = isObject(config.tunnel) ? config.tunnel : {};
	if (typeof tunnel.name !== 'string' || !/^saha-textile-[a-z0-9-]+$/.test(tunnel.name)) {
		problems.push('tunnel.name must be a saha-textile-… name.');
	}
	if (tunnel.publicHostname !== host) problems.push('tunnel.publicHostname must be the host.');
	if (tunnel.service !== PORTAL_SERVICE)
		problems.push(`tunnel.service must be ${PORTAL_SERVICE} (the Compose part).`);
	checkSecretRef(tunnel.token, 'tunnel.token', problems);

	const app = isObject(config.application) ? config.application : {};
	if (app.type !== 'self-hosted') problems.push('application.type must be self-hosted.');
	if (app.domain !== host) problems.push('application.domain must be the host.');
	if (app.path !== '') problems.push('application.path must be empty: Access covers the whole host.');
	const hours = DURATION.exec(String(app.sessionDuration ?? ''));
	if (!hours || Number(hours[1]) < 1 || Number(hours[1]) > 24) {
		problems.push('application.sessionDuration must be between 1h and 24h.');
	}
	const methods = Array.isArray(app.loginMethods) ? app.loginMethods : [];
	if (!methods.includes('passkeys') || methods.some((method) => !LOGIN_METHODS.has(method))) {
		problems.push('application.loginMethods must hold passkeys, and only passkeys or one-time-pin.');
	}
	if (app.appLauncherVisible !== false) problems.push('application.appLauncherVisible must be false.');
	const cookies = isObject(app.cookies) ? app.cookies : {};
	if (cookies.httpOnly !== true) problems.push('application.cookies.httpOnly must be true.');
	// The AUD tag is kept in the tools project's /tools as PORTAL_ACCESS_AUD (access.json names the place).
	checkSecretRef(app.audienceTag, 'application.audienceTag', problems);

	const tokens = Array.isArray(config.serviceTokens) ? config.serviceTokens : [];
	if (tokens.length === 0)
		problems.push("serviceTokens must hold CI's link checker (the release gate reads with it).");
	const tokenNames = new Set();
	for (const [index, token] of tokens.entries()) {
		const where = `serviceTokens[${index}]`;
		if (!isObject(token) || typeof token.name !== 'string' || !/^saha-textile-[a-z0-9-]+$/.test(token.name)) {
			problems.push(`${where}.name must be a saha-textile-… name.`);
			continue;
		}
		tokenNames.add(token.name);
		if (typeof token.usedBy !== 'string' || token.usedBy.trim() === '') {
			problems.push(`${where}.usedBy must say which job uses it.`);
		}
		checkSecretRef(token.clientId, `${where}.clientId`, problems);
		checkSecretRef(token.clientSecret, `${where}.clientSecret`, problems);
		// The owner's rule (7 Dec 2026): service tokens never expire; one is revoked by deleting it in Zero Trust.
		if (token.duration !== undefined && token.duration !== 'non-expiring') {
			problems.push(`${where}.duration must be non-expiring (the owner's rule for service tokens).`);
		}
	}

	const policies = Array.isArray(config.policies) ? config.policies : [];
	let people = 0;
	for (const [index, policy] of policies.entries()) {
		const where = `policies[${index}]`;
		const include = isObject(policy?.include) ? policy.include : {};
		if ('everyone' in include || 'emailDomain' in include || 'anyValidServiceToken' in include) {
			problems.push(`${where} may not let in everyone, a whole e-mail domain or any service token.`);
		}
		if (policy?.action === 'allow') {
			people += 1;
			if (typeof include.accessGroup !== 'string' || include.accessGroup === '') {
				problems.push(`${where} lets people in by an Access group only.`);
			}
			const method = policy.require?.loginMethod;
			const emailedCode =
				method === 'one-time-pin' && typeof policy.temporary === 'string' && policy.temporary.trim() !== '';
			if (method !== 'passkeys' && !emailedCode) {
				problems.push(
					`${where} must require a passkey, or the emailed code with a temporary note saying when it goes.`,
				);
			} else if (!methods.includes(method)) {
				problems.push(`${where} requires ${method}, which application.loginMethods does not offer.`);
			}
		} else if (policy?.action === 'service-auth') {
			if (!tokenNames.has(include.serviceToken)) {
				problems.push(`${where} must name one of serviceTokens.`);
			}
		} else {
			problems.push(`${where}.action must be allow or service-auth (no bypass).`);
		}
	}
	if (people === 0) problems.push('policies must let the owner in (one allow policy).');

	const gate = isObject(config.releaseGate) ? config.releaseGate : {};
	const others = Array.isArray(gate.otherHosts) ? gate.otherHosts : [];
	if (others.some((other) => typeof other !== 'string' || !HOST.test(other) || other === host)) {
		problems.push('releaseGate.otherHosts must be other host names.');
	}
	const ports = Array.isArray(gate.originPorts) ? gate.originPorts : [];
	if (!ports.includes(8081) || ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65_535)) {
		problems.push("releaseGate.originPorts must be port numbers and include the portal's 8081.");
	}
	return problems;
}

/** Reads and checks the file; throws with every problem named. */
export function loadAccessConfig(file = ACCESS_FILE, read = readFileSync) {
	const text = read(file, 'utf8');
	let config;
	try {
		config = JSON.parse(text);
	} catch {
		throw new Error(`${file} is not JSON.`);
	}
	const problems = problemsOf(config, text);
	if (problems.length > 0)
		throw new Error(`${file} breaks the portal's access baseline:\n- ${problems.join('\n- ')}`);
	return config;
}

/** Where a value is kept: the portal's values live in the tools project (owner, 7 Dec 2026). */
const place = (ref) => `Infisical saha-textile-tools ${ref.folder}/${ref.name}`;

/** The owner's steps in Cloudflare Zero Trust, in order, from a checked file. */
export function stepsOf(config) {
	const app = config.application;
	const steps = [
		`Networks › Tunnels: create a Cloudflare tunnel "${config.tunnel.name}". Save its token in ${place(config.tunnel.token)}; the deploy writes it to env/tunnel-token beside compose.yaml.`,
		`On that tunnel, add the public hostname ${config.tunnel.publicHostname} with the service ${config.tunnel.service}. No other hostname, no open port.`,
	];
	for (const group of config.accessGroups ?? []) {
		steps.push(`Access › Access groups: create "${group.name}". ${group.members}`);
	}
	for (const token of config.serviceTokens) {
		steps.push(
			`Access › Service auth: create the service token "${token.name}" (${token.duration ?? 'non-expiring'}). Save its Client ID in ${place(token.clientId)} and its Client Secret in ${place(token.clientSecret)}. ${token.usedBy}`,
		);
	}
	steps.push(
		`Integrations › Identity providers: turn on ${app.loginMethods.map((method) => LOGIN_METHODS.get(method)).join(' and ')} (Add an identity provider).`,
		`Access › Applications: add a self-hosted application "${app.name}" for ${app.domain} with no path (the whole host), session ${app.sessionDuration}, hidden in the App Launcher, cookies HttpOnly${app.cookies.sameSite ? `, SameSite ${app.cookies.sameSite}` : ''}${app.cookies.bindingCookie ? ', binding cookie on' : ''}. Save its Application Audience (AUD) tag in ${place(app.audienceTag)}.`,
		`  Login methods: turn "Accept all available identity providers" off and choose ${app.loginMethods.map((method) => LOGIN_METHODS.get(method)).join(' and ')} only.`,
	);
	for (const policy of config.policies) {
		steps.push(
			policy.action !== 'allow'
				? `  Policy "${policy.name}": Service Auth; include the service token ${policy.include.serviceToken}.`
				: `  Policy "${policy.name}": Allow; include the Access group ${policy.include.accessGroup}; require the login method ${LOGIN_METHODS.get(policy.require.loginMethod)}${policy.sessionDuration ? `; session ${policy.sessionDuration}` : ''}.${policy.temporary ? ` Temporary: ${policy.temporary}` : ''}`,
		);
	}
	steps.push(
		'  Nothing else: no Bypass, no Everyone rule. Anyone the policies do not let in gets the sign-in page.',
		`Then run the release gate: pnpm portal:gate (it reads ${config.host} without access and expects Cloudflare's sign-in for every file).`,
	);
	return steps;
}

export function main(argv = process.argv.slice(2), { print = console.log } = {}) {
	const index = argv.indexOf('--file');
	const config = loadAccessConfig(index >= 0 ? argv[index + 1] : ACCESS_FILE);
	print(`The developer portal's tunnel and Access, for ${config.host} (nothing is changed in Cloudflare):`);
	let number = 0;
	for (const step of stepsOf(config)) {
		if (step.startsWith('  ')) print(step);
		else print(`${(number += 1)}. ${step}`);
	}
	return config;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		main();
	} catch (error) {
		process.stderr.write(`${error.message}\n`);
		process.exitCode = 1;
	}
}
