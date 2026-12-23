/**
 * The Release Console's server agent in a server release (Servers Anywhere brief D1; owner decision E2 A,
 * 6 Dec 2026: "Every deploy brings the agent's Compose part and starts it whenever
 * /servers/<server>/AGENT_KEY exists").
 *
 * A release carries the agent only when the environment's Infisical project holds a filled AGENT_KEY in
 * /servers/<server>. It then gets `agent/compose.yaml` (the agent's Compose part, copied as it is),
 * `agent/env/agent.env` beside it (the agent's six settings, mode 0600, where the Compose part mounts them) and
 * AGENT_IMAGE in release.env; deploy.sh starts or updates the agent once the stack is live. Without the key
 * the release has no `agent/` at all, and deploy.sh stops an agent still running (its key may have been
 * revoked).
 *
 *   /servers/<server>/AGENT_KEY                  the server's Ed25519 key (PKCS#8, base64), from the console's
 *                                                enrolment
 *   /servers/<server>/AGENT_ACCESS_CLIENT_ID, AGENT_ACCESS_CLIENT_SECRET
 *                                                that server's own Access service token, revocable alone (both,
 *                                                or neither for a console with no Access in front)
 *   /release-console-agent/AGENT_CONSOLE_URL     where every agent of the project sends (https, through Access)
 *
 * The agent never stops a deploy: a key whose companions are missing or wrong leaves the agent out with a
 * warning that names the setting, never its value. Everything here is pure, so the rules are tested with
 * made-up values; reading Infisical and writing files happen in the callers.
 */
import { createPrivateKey } from 'node:crypto';

import { serverOf } from '../server/servers.mjs';
import { isBlank, renderEnvFile } from './render.mjs';

/** The Infisical folder, in each server project, that every agent of that project shares. */
export const AGENT_SETTINGS_FOLDER = 'release-console-agent';

/** Its one name, in variable-names.json (otherFolders) as well. */
export const AGENT_SETTINGS = ['AGENT_CONSOLE_URL'];

/** The names in each server's own folder, /servers/<server>. */
export const AGENT_SERVER_NAMES = ['AGENT_KEY', 'AGENT_ACCESS_CLIENT_ID', 'AGENT_ACCESS_CLIENT_SECRET'];

/** The release folder's agent files: the Compose part mounts `./env/agent.env` from its own folder. */
export const AGENT_ENV_FILE = 'agent/env/agent.env';
export const AGENT_COMPOSE_FILE = 'agent/compose.yaml';

/** The images file's name for the agent's image; optional there, written to release.env only with the agent. */
export const AGENT_IMAGE = 'AGENT_IMAGE';

/** The console's own rule for a server or environment name (agentNameSchema in release-console-contracts). */
const AGENT_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;

/**
 * The server a deploy of this environment reaches, for its agent's key folder and AGENT_SERVER. The one place
 * a deploy names it: today one server per environment, named by `pnpm server:create`'s own rule
 * (scripts/server/servers.mjs serverOf: `saha-textile-<environment>`, as the console's droplet jobs name it).
 * Layouts with several servers per environment (web-1, app-1, db-1) replace this function.
 * @param {string} tier
 */
export function agentServerName(tier) {
	return serverOf(tier).name;
}

/** @param {string} server  the server's key folder, as Infisical's `--path` takes it without its slash */
export function agentKeyFolder(server) {
	return `servers/${server}`;
}

/** @param {string} value */
function isEd25519Key(value) {
	try {
		return (
			createPrivateKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'pkcs8' }).asymmetricKeyType ===
			'ed25519'
		);
	} catch {
		return false;
	}
}

/** @param {string} value */
function isHttps(value) {
	try {
		return new URL(value).protocol === 'https:';
	} catch {
		return false;
	}
}

/**
 * The agent part of one server release. Names only in every line.
 * @param {object} options
 * @param {string} options.tier                    development, staging or production
 * @param {string} options.server                  the server's name (agentServerName)
 * @param {Map<string, string> | null} options.keys      /servers/<server>, null when it could not be read
 * @param {Map<string, string> | null} options.settings  /release-console-agent, null when it could not be read
 * @param {string | undefined} options.image       AGENT_IMAGE from the images file
 * @param {() => string} options.compose           reads the agent's Compose part (docker/release-console-agent/compose.yaml),
 *                                                 only when the release carries the agent
 * @param {string} options.source                  the project, for the file's header
 * @returns {{ files: Map<string, string>, image: string | null, line: string, warning: string | null }}
 *   `files` and `image` are empty unless the agent is in the release; `line` says what happened;
 *   `warning` is set when a key is there but the agent was left out.
 */
export function buildAgentPart({ tier, server, keys, settings, image, compose, source }) {
	const keyPath = `/${agentKeyFolder(server)}`;
	const none = (line, warning = null) => ({ files: new Map(), image: null, line, warning });
	if (keys === null)
		return none(`Server agent: ${keyPath} could not be read (not made yet?), so this release carries none.`);
	const key = (keys.get('AGENT_KEY') ?? '').replace(/\s/g, '');
	if (key === '') return none(`Server agent: no AGENT_KEY in ${keyPath}, so this release carries none.`);

	const problems = [];
	if (!AGENT_NAME.test(server) || !AGENT_NAME.test(tier))
		problems.push('the server or environment name is not one the console takes');
	if (isBlank(image))
		problems.push(`the images file has no ${AGENT_IMAGE} (this commit's agent image was not found in GHCR)`);
	else if (!/@sha256:[0-9a-f]{64}$/.test(/** @type {string} */ (image)))
		problems.push(`${AGENT_IMAGE} is not pinned by digest`);
	if (!isEd25519Key(key)) problems.push(`${keyPath}/AGENT_KEY is not an Ed25519 private key (PKCS#8, base64)`);
	const accessId = keys.get('AGENT_ACCESS_CLIENT_ID')?.trim() ?? '';
	const accessSecret = keys.get('AGENT_ACCESS_CLIENT_SECRET')?.trim() ?? '';
	if ((accessId === '') !== (accessSecret === '')) {
		problems.push(
			`${keyPath}/AGENT_ACCESS_CLIENT_ID and AGENT_ACCESS_CLIENT_SECRET go together: fill both or neither`,
		);
	}
	const folder = `/${AGENT_SETTINGS_FOLDER}`;
	const url = settings?.get('AGENT_CONSOLE_URL')?.trim() ?? '';
	if (settings === null) problems.push(`${folder} could not be read`);
	else if (url === '') problems.push(`${folder}/AGENT_CONSOLE_URL is blank`);
	else if (!isHttps(url)) problems.push(`${folder}/AGENT_CONSOLE_URL must be an https:// address`);
	/** @type {Array<[string, string]>} */
	const entries = [
		['CONSOLE_URL', url],
		['AGENT_SERVER', server],
		['AGENT_ENVIRONMENT', tier],
		['AGENT_KEY', key],
		['CF_ACCESS_CLIENT_ID', accessId],
		['CF_ACCESS_CLIENT_SECRET', accessSecret],
	];
	let text = '';
	if (problems.length === 0) {
		try {
			// Plain values only: node --env-file reads the file, and deploy.sh reads it with sed.
			text = renderEnvFile(entries, {
				header: [
					`Written from Infisical ${source}, folders ${keyPath} and ${folder}.`,
					'Change values in Infisical, never here.',
				],
				plainOnly: true,
			});
		} catch (error) {
			problems.push(/** @type {Error} */ (error).message.replace(/\.$/, ''));
		}
	}
	if (problems.length > 0) {
		return none(
			`Server agent: left out of this release.`,
			`The server agent is left out of this release: ${problems.join('; ')}. The deploy goes ahead without it, and an agent still running on the server is stopped.`,
		);
	}
	return {
		files: new Map([
			[AGENT_COMPOSE_FILE, compose()],
			[AGENT_ENV_FILE, text],
		]),
		image: /** @type {string} */ (image),
		line: `Server agent: in this release for ${server} (${AGENT_COMPOSE_FILE}, ${AGENT_ENV_FILE}, ${AGENT_IMAGE} in release.env).`,
		warning: null,
	};
}
