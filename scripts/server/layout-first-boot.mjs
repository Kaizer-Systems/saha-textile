#!/usr/bin/env node
/**
 * The first-boot file of one server of an environment's layout (docker/production/layouts/<environment>.yaml;
 * Servers Anywhere brief A7), made from docker/production/first-boot.yaml with the parts that server runs:
 *
 *   mongo     MongoDB's host settings (Transparent Huge Pages, swappiness, readahead), only where the layout puts mongo
 *   edge      the public port and the certificate timer, only where a public part runs (the server's edge)
 *   backup    the nightly encrypted backup, where MongoDB or Redis runs (each server backs up what it runs)
 *   volume    its attached DigitalOcean volume, formatted when empty and mounted where its data parts keep their data
 *   private   the private firewall, only where other servers reach this one (the layout's firewall plan)
 *
 * Every server keeps the rest: the users, SSH through its own Cloudflare tunnel, Docker, UFW, swap, patches.
 * Without a layout file the environment's one server gets exactly what `pnpm server:create` gives it.
 *
 *   pnpm layout:first-boot -- <environment> <server> --out <file> [--layout <file>]
 *       Writes the filled file (0600) for the droplet's user data. The values come from the terminal, as for
 *       `pnpm server:create` (SERVER_ADMIN_SSH_KEY_FILE, SERVER_DEPLOY_SSH_KEY_FILE, SERVER_OBSERVER_SSH_KEY_FILE,
 *       SERVER_ADMIN_PASSWORD_HASH, SERVER_TUNNEL_TOKEN), one server at a time: each server has its own tunnel and
 *       its own deploy key (brief A8). Nothing is printed but names.
 *   pnpm layout:first-boot -- <environment> <server> --preview [--layout <file>]
 *       Prints the file with the layout's values in and the secret markers left as they are.
 *
 * The server's volume, when the layout gives it one, is the DigitalOcean volume saha-textile-<environment>-<server>-data,
 * which mounts at the release's DATA_VOLUME_PATH (/mnt/ and its name with underscores).
 */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { list } from '../deploy/layout/checks.mjs';
import { loadLayout } from '../deploy/layout/layout.mjs';
import { ENVIRONMENTS } from '../deploy/layout/parts.mjs';
import { buildPlan } from '../deploy/layout/plan.mjs';
import { LayoutError } from '../deploy/layout/yaml.mjs';
import { ROOT, ServerError, fillMarkers, firstBootValues, renderFirstBoot, shapeFirstBoot } from './servers.mjs';

export const TEMPLATE = 'docker/production/first-boot.yaml';

/** DigitalOcean's limit on a volume's name. */
export const VOLUME_NAME_MAX = 64;

/**
 * The first-boot parts one server of the plan runs.
 * @param {import('../deploy/layout/plan.mjs').ServerPlan} server
 */
export function firstBootParts(server) {
	return [
		...(server.parts.includes('mongo') ? ['mongo'] : []),
		...(server.edge ? ['edge'] : []),
		// backup.sh saves what its server runs: the database where MongoDB runs, Redis where Redis runs.
		...(server.parts.includes('mongo') || server.parts.includes('redis') ? ['backup'] : []),
		...(server.dataVolume ? ['volume'] : []),
		...(server.inbound.length > 0 ? ['private'] : []),
	];
}

/**
 * A server's DigitalOcean volume. DigitalOcean mounts a volume at /mnt/ and its name with underscores for dashes,
 * which is the plan's dataVolumePath.
 * @param {string} environment
 * @param {string} server
 */
export function dataVolumeName(environment, server) {
	return `saha-textile-${environment}-${server}-data`;
}

/**
 * The layout's own values for one server's parts: names and ports only, nothing secret.
 * @param {import('../deploy/layout/plan.mjs').ServerPlan} server
 * @param {string} environment
 * @returns {Record<string, string>}
 */
export function layoutValues(server, environment) {
	/** @type {Record<string, string>} */
	const values = {};
	if (server.dataVolume) {
		const name = dataVolumeName(environment, server.name);
		if (name.length > VOLUME_NAME_MAX) {
			throw new LayoutError(
				`${server.name}'s volume would be named ${name}, longer than DigitalOcean's ${VOLUME_NAME_MAX} characters: give the server a shorter name.`,
			);
		}
		values.DATA_VOLUME_NAME = name;
		values.DATA_VOLUME_PATH = server.dataVolume;
	}
	if (server.inbound.length > 0) {
		values.PRIVATE_PORTS = server.inbound.map((item) => item.port).join(' ');
		values.PRIVATE_PARTS = list(server.inbound.map((item) => `${item.part} (${item.port}) for ${list(item.from)}`));
	}
	return values;
}

/**
 * One layout server's first-boot file with the layout's values in and the secret markers left.
 * @param {{ root?: string, environment: string, server: string, file?: string }} options
 */
export function layoutFirstBootTemplate({ root = ROOT, environment, server, file }) {
	if (!ENVIRONMENTS.includes(environment)) throw new LayoutError(`Name the environment: ${ENVIRONMENTS.join(', ')}.`);
	if (environment === 'tools') {
		throw new LayoutError('The tools server has its own first boot: pnpm console:first-boot -- --out <file>.');
	}
	const { layout, problems } = loadLayout({ root, environment, file });
	if (!layout) throw new LayoutError(`The layout file is not valid: ${problems.join(' ')}`);
	const found = buildPlan(layout).servers.find((item) => item.name === server);
	if (!found) {
		throw new LayoutError(
			`Name one of the layout's servers: ${layout.servers.map((item) => item.name).join(', ')}.`,
		);
	}
	const parts = firstBootParts(found);
	let text = fillMarkers(
		shapeFirstBoot(readFileSync(join(root, TEMPLATE), 'utf8'), parts),
		layoutValues(found, environment),
	);
	if (layout.source === 'file') {
		const runs = [...found.parts, ...(found.edge ? ['edge'] : []), ...(found.link ? ['link'] : [])];
		text = text.replace(
			/^#cloud-config\n/,
			`#cloud-config\n# ${found.name}, in ${environment}'s layout: runs ${list(runs)}; first-boot parts: ${parts.length > 0 ? list(parts) : 'none'}.\n`,
		);
	}
	return { text, parts, server: found };
}

/**
 * The filled first-boot file of one layout server.
 * @param {{ root?: string, environment: string, server: string, file?: string }} options
 * @param {Record<string, string>} values  the secrets and keys (firstBootValues)
 */
export function layoutFirstBoot(options, values) {
	const made = layoutFirstBootTemplate(options);
	const userData = renderFirstBoot(made.text, values, []);
	if (Buffer.byteLength(userData) > 64 * 1024) throw new ServerError('The first-boot file is over 64 KB.');
	return { ...made, userData };
}

/** An OpenSSH private key as ssh-keygen writes it, and an ed25519 public key. */
const HOST_PRIVATE =
	/^-----BEGIN OPENSSH PRIVATE KEY-----\n[A-Za-z0-9+/=\n]{40,4000}-----END OPENSSH PRIVATE KEY-----\n?$/;
const HOST_PUBLIC = /^ssh-ed25519 [A-Za-z0-9+/=]{40,200}(?: [A-Za-z0-9@._-]{1,100})?$/;

/**
 * A layout server's first-boot file with its SSH host key set in advance (cloud-init `ssh_keys`), so the deploy's
 * known_hosts line (/servers/<server>/SSH_KNOWN_HOSTS) is right from its first boot instead of read off the server
 * afterwards. Only that ed25519 key is kept: cloud-init deletes the image's keys and makes no others.
 * @param {string} userData  the filled file (layoutFirstBoot)
 * @param {{ privateKey: string, publicKey: string }} hostKey  ssh-keygen's two files
 */
export function withHostKey(userData, { privateKey, publicKey }) {
	const pub = String(publicKey).trim();
	if (!HOST_PRIVATE.test(String(privateKey)) || !HOST_PUBLIC.test(pub)) {
		throw new ServerError("The server's host key is not an ed25519 key pair.");
	}
	const anchor = '\nssh_pwauth: false\n';
	if (userData.split(anchor).length !== 2)
		throw new ServerError('The first-boot file has no single ssh_pwauth line.');
	const indented = String(privateKey)
		.trim()
		.split('\n')
		.map((line) => `    ${line}`)
		.join('\n');
	const block = [
		"# The server's own SSH host key, made on the owner's Mac (scripts/release-console/layout-keys.mjs), so the",
		"# deploy's known_hosts line is right from the first boot.",
		'ssh_deletekeys: true',
		'ssh_genkeytypes: []',
		'ssh_keys:',
		'  ed25519_private: |',
		indented,
		`  ed25519_public: '${pub}'`,
		'',
	].join('\n');
	const out = userData.replace(anchor, `${anchor}${block}`);
	if (Buffer.byteLength(out) > 64 * 1024) throw new ServerError('The first-boot file is over 64 KB.');
	return out;
}

/** @param {string[]} args @param {string} name */
function option(args, name) {
	const at = args.indexOf(name);
	if (at < 0) return undefined;
	const value = args[at + 1];
	if (!value || value.startsWith('--')) throw new LayoutError(`${name} needs a value.`);
	return value;
}

/**
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, root?: string, read?: (path: string) => string,
 *   stdout: (text: string) => void }} io
 * @returns {string[]} what was done, in words
 */
export function main(argv, { env = process.env, root = ROOT, read, stdout }) {
	const valued = ['--out', '--layout'];
	const words = argv.filter((word, at) => !word.startsWith('--') && !valued.includes(argv[at - 1] ?? ''));
	const [environment, server] = words;
	if (!environment || !server) {
		throw new LayoutError(
			'Use: pnpm layout:first-boot -- <environment> <server> --out <file> | --preview [--layout <file>]',
		);
	}
	const layoutPath = option(argv, '--layout');
	const options = { root, environment, server, file: layoutPath && resolve(layoutPath) };
	// The environment, the server and its layout first: they say more than a missing --out.
	const preview = layoutFirstBootTemplate(options).text;
	if (argv.includes('--preview')) {
		stdout(preview);
		return [];
	}
	const out = option(argv, '--out');
	if (!out) throw new LayoutError('Say where to write it: --out <file> (or --preview to see it).');
	const made = layoutFirstBoot(options, firstBootValues(env, read));
	writeFileSync(resolve(out), made.userData, { mode: 0o600 });
	return [
		`Wrote ${server}'s first-boot file to ${out} (0600): paste it as the droplet's user data.`,
		`First-boot parts: ${made.parts.length > 0 ? list(made.parts) : 'none'}.`,
		...(made.parts.includes('volume')
			? [`Attach its volume ${dataVolumeName(environment, server)} when you create the droplet.`]
			: []),
	];
}

/**
 * The command: prints what was done, or why not; returns the exit code.
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, root?: string, read?: (path: string) => string,
 *   stdout: (text: string) => void, stderr: (line: string) => void }} io
 */
export function command(argv, io) {
	try {
		for (const line of main(argv, io)) io.stdout(`${line}\n`);
		return 0;
	} catch (error) {
		const known = error instanceof LayoutError || error instanceof ServerError;
		const { code, name } = /** @type {{ code?: string, name?: string }} */ (error);
		// Never another error's own words: they could quote a file that holds a value.
		io.stderr(known ? `FAILED: ${error.message}` : `FAILED: unexpected failure (${code ?? name}).`);
		return 1;
	}
}

// Run as a command (the real path: a temporary folder on macOS sits behind a symbolic link).
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = command(process.argv.slice(2), {
		stdout: (text) => process.stdout.write(text),
		stderr: (line) => console.error(line),
	});
}
