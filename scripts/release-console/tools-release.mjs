#!/usr/bin/env node
/**
 * The tools deploy's files (.github/workflows/deploy-tools.yml; Servers Anywhere brief C1): what the Release Console's
 * own server receives, written into one folder the job ships over SSH to receive-console.sh.
 *
 *   node scripts/release-console/tools-release.mjs --image ghcr.io/<owner>/saha-textile-release-console@sha256:… --out <dir>
 *
 *   server.compose.yaml   docker/release-console/server.compose.yaml, as it is
 *   compose.env           CONSOLE_IMAGE (pinned by digest), and CONSOLE_MEMORY / CONSOLE_HEAP_MB when set (the $12 size)
 *   env/server.env        the console's settings: its address, the Access check, the push key pair (0600)
 *   env/console.env       the console's own keys, from /release-console: the key file the console reads, as on the
 *                         Mac (0600; the server makes it the console's own, 0400)
 *   env/tunnel-token      the console tunnel's token, one line (0600; the server makes it cloudflared's own, 0400)
 *
 * Values come from Infisical, saha-textile-tools · prod · /tools and /release-console (the console's own project, owner
 * 7 Dec 2026; the folders `pnpm console:tunnel` and `pnpm console:env` read on the Mac too), read as the tools
 * environment's deploy identity github-deploy-tools (INFISICAL_TOKEN, scripts/secrets/github-login.mjs). Infisical's
 * Free plan allows no third identity, so the console on its server has none: changing one of its keys is saving it in
 * Infisical, then running Deploy tools · start. The tunnel token never goes into server.env or the key file, so the
 * console never holds it. Nothing is printed but names.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { CONSOLE_FOLDER, buildConsoleEnv } from './env.mjs';
import { exportFolder } from '../secrets/infisical.mjs';
import { ROOT, SecretsError, describeError, loadInventory, toolsProject } from '../secrets/inventory.mjs';

export const SERVER_FOLDER = 'tools';
/** The console's settings on its server (apps/release-console-api/src/server-mode/server-env.ts reads them). */
export const SERVER_ENV_NAMES = ['CONSOLE_ORIGIN', 'CONSOLE_ACCESS_TEAM', 'CONSOLE_ACCESS_AUD'];
export const OPTIONAL_SERVER_ENV_NAMES = [
	'CONSOLE_ACCESS_AGENT_AUD',
	'CONSOLE_ACCESS_READER_ID',
	// A machine identity of the console's own, should the Infisical plan ever allow one; without it, the key file.
	'CONSOLE_INFISICAL_CLIENT_ID',
	'CONSOLE_INFISICAL_CLIENT_SECRET',
	'CONSOLE_INFISICAL_PROJECT_ID',
	'CONSOLE_INFISICAL_ENV',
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
 * Names the key file never carries: the Mac's own (the Mac reading Fleet from this very server), and the tunnel's token,
 * which the console never holds.
 */
const NOT_IN_KEY_FILE = /^(CONSOLE_FLEET_[A-Z_]+|CONSOLE_TUNNEL_TOKEN)$/;

/**
 * The console's key file from /release-console: every filled name but the Mac's own, in the Mac key file's own form
 * (env.mjs), so the console reads it the same way on both.
 * @param {Map<string, string>} keys
 */
export function serverKeyFile(keys) {
	const kept = new Map([...keys].filter(([name]) => !NOT_IN_KEY_FILE.test(name)));
	const built = buildConsoleEnv(kept, {
		source: `Infisical saha-textile-tools, folder /${CONSOLE_FOLDER}`,
		by: 'Deploy tools (tools-release.mjs)',
	});
	return { text: built.text, names: built.names };
}

/**
 * The folder's files as text, checked: every needed name filled, no line breaks, an https address, a tunnel token.
 * @param {Map<string, string>} values
 * @param {string} image
 * @param {Map<string, string>} [keys] the console's own keys (/release-console)
 */
export function toolsFiles(values, image, keys = new Map()) {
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
	const keyFile = serverKeyFile(keys);
	return {
		serverEnv: `${lines([...SERVER_ENV_NAMES, ...OPTIONAL_SERVER_ENV_NAMES]).join('\n')}\n`,
		composeEnv: `${[`CONSOLE_IMAGE=${image}`, ...lines(COMPOSE_NAMES)].join('\n')}\n`,
		consoleEnv: keyFile.text,
		tunnelToken: `${token}\n`,
		names: [...SERVER_ENV_NAMES, ...OPTIONAL_SERVER_ENV_NAMES, ...COMPOSE_NAMES].filter((n) => values.get(n)),
		keyNames: keyFile.names,
	};
}

/** What Deploy tools says when /release-console gave no key: the console still starts, with none (a GitHub warning). */
export const NO_KEYS_WARNING =
	'::warning::Infisical saha-textile-tools /release-console holds no keys, so the console on its server starts with none: its vendor screens say Not connected and its daily snapshot cannot run. Save the keys there, then run Deploy tools · start again.';

/**
 * Writes the folder.
 * @param {{ image: string, out: string, root?: string, read?: (folder: string) => Map<string, string>,
 *   exportImpl?: typeof exportFolder, warn?: (line: string) => void }} options
 */
export function writeToolsRelease({
	image,
	out,
	root = ROOT,
	read,
	exportImpl = exportFolder,
	warn = (line) => console.log(line),
}) {
	const from =
		read ??
		((folder) => {
			const project = toolsProject(loadInventory());
			return exportImpl({ projectId: project.projectId, environment: project.environment, folder });
		});
	const files = toolsFiles(from(SERVER_FOLDER), image, from(CONSOLE_FOLDER));
	mkdirSync(join(out, 'env'), { recursive: true, mode: 0o700 });
	copyFileSync(join(root, 'docker/release-console/server.compose.yaml'), join(out, 'server.compose.yaml'));
	writeFileSync(join(out, 'compose.env'), files.composeEnv, { mode: 0o600 });
	writeFileSync(join(out, 'env/server.env'), files.serverEnv, { mode: 0o600 });
	writeFileSync(join(out, 'env/console.env'), files.consoleEnv, { mode: 0o600 });
	writeFileSync(join(out, 'env/tunnel-token'), files.tunnelToken, { mode: 0o600 });
	if (files.keyNames.length === 0) warn(NO_KEYS_WARNING);
	return [...files.names, ...files.keyNames];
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

/**
 * The program Deploy tools runs: writes the folder and names what it wrote, never a value; ends 1 on a refusal.
 * @param {string[]} argv
 * @param {{ write?: typeof writeToolsRelease, error?: (line: string) => void }} [io]
 */
export function main(argv, { write = writeToolsRelease, error = console.error } = {}) {
	try {
		const names = write(parseArgs(argv));
		error(`Tools release written: ${names.join(', ')}.`);
		return 0;
	} catch (failure) {
		error(
			failure instanceof ToolsReleaseError || failure instanceof SecretsError
				? failure.message
				: describeError(failure),
		);
		return 1;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	process.exitCode = main(process.argv.slice(2));
