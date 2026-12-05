#!/usr/bin/env node
/**
 * The tools deploy's files (.github/workflows/deploy-tools.yml; Servers Anywhere brief C1): what the Release Console's
 * own server receives, written into one folder the job ships over SSH to receive-console.sh.
 *
 *   node scripts/release-console/tools-release.mjs --image ghcr.io/<owner>/saha-textile-release-console@sha256:… --out <dir>
 *
 *   server.compose.yaml   docker/release-console/server.compose.yaml, as it is
 *   compose.env           CONSOLE_IMAGE (pinned by digest), and CONSOLE_MEMORY / CONSOLE_HEAP_MB when set (the $12 size)
 *   env/server.env        the console's settings: its address, its Infisical machine identity, the Access check (0600)
 *   env/tunnel-token      the console tunnel's token, one line (0600; the server makes it cloudflared's own, 0400)
 *
 * Values come from Infisical, saha-textile-local · dev · /tools (the folder `pnpm console:tunnel`
 * reads on the Mac too), read as the tools environment's deploy identity (INFISICAL_TOKEN, scripts/secrets/
 * github-login.mjs). The tunnel token never goes into server.env, so the console never holds it. Nothing is printed
 * but names.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { exportFolder } from '../secrets/infisical.mjs';
import { ROOT, SecretsError, describeError, loadInventory } from '../secrets/inventory.mjs';

export const SERVER_FOLDER = 'tools';
/** The console's settings on its server (apps/release-console-api/src/server-mode/server-env.ts reads them). */
export const SERVER_ENV_NAMES = [
	'CONSOLE_ORIGIN',
	'CONSOLE_INFISICAL_CLIENT_ID',
	'CONSOLE_INFISICAL_CLIENT_SECRET',
	'CONSOLE_INFISICAL_PROJECT_ID',
	'CONSOLE_INFISICAL_ENV',
	'CONSOLE_ACCESS_TEAM',
	'CONSOLE_ACCESS_AUD',
];
export const OPTIONAL_SERVER_ENV_NAMES = [
	'CONSOLE_ACCESS_AGENT_AUD',
	'CONSOLE_ACCESS_READER_ID',
	'CONSOLE_INFISICAL_SITE',
	'CONSOLE_INFISICAL_PATH',
	// The push key pair (brief D5): push alerts stay off on the server until it is in /tools.
	'CONSOLE_PUSH_PUBLIC_KEY',
	'CONSOLE_PUSH_PRIVATE_KEY',
	'CONSOLE_PUSH_SUBJECT',
];
/** Compose's own settings on that server (server.compose.yaml's sizes). */
export const COMPOSE_NAMES = ['CONSOLE_MEMORY', 'CONSOLE_HEAP_MB'];
const IMAGE = /^ghcr\.io\/[a-z0-9-]+\/saha-textile-release-console@sha256:[0-9a-f]{64}$/;
const TOKEN = /^[A-Za-z0-9+/=_-]{40,}$/;

export class ToolsReleaseError extends Error {}

/**
 * The folder's files as text, checked: every needed name filled, no line breaks, an https address, a tunnel token.
 * @param {Map<string, string>} values
 * @param {string} image
 */
export function toolsFiles(values, image) {
	if (!IMAGE.test(image)) throw new ToolsReleaseError('The image must be the console image pinned by digest.');
	const missing = [...SERVER_ENV_NAMES, 'CONSOLE_TUNNEL_TOKEN'].filter((name) => !values.get(name));
	if (missing.length) throw new ToolsReleaseError(`Infisical /${SERVER_FOLDER} is missing ${missing.join(', ')}.`);
	for (const [name, value] of values)
		if (/[\r\n]/.test(value)) throw new ToolsReleaseError(`${name} holds a line break.`);
	if (!/^https:\/\/[a-z0-9.-]+$/.test(/** @type {string} */ (values.get('CONSOLE_ORIGIN'))))
		throw new ToolsReleaseError('CONSOLE_ORIGIN must be the console’s https address.');
	const token = /** @type {string} */ (values.get('CONSOLE_TUNNEL_TOKEN'));
	if (!TOKEN.test(token)) throw new ToolsReleaseError('CONSOLE_TUNNEL_TOKEN is not a tunnel token.');
	const lines = (names) => names.filter((n) => values.get(n)).map((n) => `${n}=${values.get(n)}`);
	return {
		serverEnv: `${lines([...SERVER_ENV_NAMES, ...OPTIONAL_SERVER_ENV_NAMES]).join('\n')}\n`,
		composeEnv: `${[`CONSOLE_IMAGE=${image}`, ...lines(COMPOSE_NAMES)].join('\n')}\n`,
		tunnelToken: `${token}\n`,
		names: [...SERVER_ENV_NAMES, ...OPTIONAL_SERVER_ENV_NAMES, ...COMPOSE_NAMES].filter((n) => values.get(n)),
	};
}

/**
 * Writes the folder.
 * @param {{ image: string, out: string, root?: string, read?: () => Map<string, string> }} options
 */
export function writeToolsRelease({ image, out, root = ROOT, read }) {
	const values = (
		read ??
		(() => {
			const project = loadInventory().projects.local;
			return exportFolder({
				projectId: project.projectId,
				environment: project.environment,
				folder: SERVER_FOLDER,
			});
		})
	)();
	const files = toolsFiles(values, image);
	mkdirSync(join(out, 'env'), { recursive: true, mode: 0o700 });
	copyFileSync(join(root, 'docker/release-console/server.compose.yaml'), join(out, 'server.compose.yaml'));
	writeFileSync(join(out, 'compose.env'), files.composeEnv, { mode: 0o600 });
	writeFileSync(join(out, 'env/server.env'), files.serverEnv, { mode: 0o600 });
	writeFileSync(join(out, 'env/tunnel-token'), files.tunnelToken, { mode: 0o600 });
	return files.names;
}

/** `--image <ref> --out <dir>`. */
export function parseArgs(argv) {
	const at = (flag) => {
		const i = argv.indexOf(flag);
		return i >= 0 ? argv[i + 1] : undefined;
	};
	const image = at('--image');
	const out = at('--out');
	if (!image || !out) throw new ToolsReleaseError('Use: tools-release.mjs --image <ref@sha256:…> --out <dir>');
	return { image, out: resolve(out) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		const names = writeToolsRelease(parseArgs(process.argv.slice(2)));
		console.error(`Tools release written: ${names.join(', ')}.`);
	} catch (error) {
		console.error(
			error instanceof ToolsReleaseError || error instanceof SecretsError ? error.message : describeError(error),
		);
		process.exitCode = 1;
	}
}
