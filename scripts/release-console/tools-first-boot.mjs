/**
 * `pnpm console:first-boot -- --out <file>` — the first-boot file of the Release Console's own "tools" server
 * (docker/release-console/first-boot.yaml; Servers Anywhere brief C1), filled on this Mac, for the droplet's user data.
 * The owner makes the droplet and its volume; nothing here touches DigitalOcean or Cloudflare.
 *
 *   TOOLS_TUNNEL_TOKEN          this server's own Cloudflare tunnel token (SSH only; not the console's tunnel)
 *   TOOLS_ADMIN_PASSWORD_HASH   openssl passwd -6 (the Recovery Console's password; its master copy in NordPass)
 *   TOOLS_ADMIN_SSH_KEY_FILE    the admin's public key (default ~/.ssh/id_ed25519.pub)
 *   TOOLS_ADMIN_USER            default saha-textile-admin
 *   TOOLS_VOLUME_NAME           the DigitalOcean volume, default saha-textile-release-console-data
 *
 * The deploy key pair is made once in ~/.release-console/servers/saha-textile-tools/ (its private half goes to the
 * `tools` GitHub environment as DEPLOY_SSH_KEY). The file is written 0600 and never printed.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { FirstBootError, deployKey } from './first-boot.mjs';
import { ServerError, renderFirstBoot } from '../server/servers.mjs';
import { ROOT } from '../secrets/inventory.mjs';

export const TOOLS_TEMPLATE = 'docker/release-console/first-boot.yaml';
const PUBLIC_KEY = /^(ssh-ed25519|ecdsa-sha2-nistp(256|384|521)|ssh-rsa) [A-Za-z0-9+/=]{40,1200}( [^\r\n']{0,100})?$/;

/**
 * The filled first-boot file and the deploy key's public half.
 * @param {NodeJS.ProcessEnv} env
 * @param {{ root?: string, home?: string, exec?: Parameters<typeof deployKey>[2]['exec'], read?: (path: string) => string }} [options]
 */
export async function toolsFirstBoot(
	env,
	{ root = ROOT, home = homedir(), exec, read = (p) => readFileSync(p, 'utf8') } = {},
) {
	const adminUser = env.TOOLS_ADMIN_USER || 'saha-textile-admin';
	if (!/^[a-z][a-z0-9-]{1,30}$/.test(adminUser)) throw new FirstBootError('TOOLS_ADMIN_USER is not a user name.');
	const adminKey = read(env.TOOLS_ADMIN_SSH_KEY_FILE || join(home, '.ssh/id_ed25519.pub')).trim();
	if (!PUBLIC_KEY.test(adminKey)) throw new FirstBootError('The admin key is not one public SSH key.');
	const hash = env.TOOLS_ADMIN_PASSWORD_HASH ?? '';
	if (!/^\$6\$[^\s'$]+\$[^\s'$]+$/.test(hash))
		throw new FirstBootError('TOOLS_ADMIN_PASSWORD_HASH must be a SHA-512 crypt hash (openssl passwd -6).');
	const tunnel = env.TOOLS_TUNNEL_TOKEN ?? '';
	if (!/^[A-Za-z0-9+/=_-]{40,}$/.test(tunnel))
		throw new FirstBootError('TOOLS_TUNNEL_TOKEN is missing or not a tunnel token.');
	const volume = env.TOOLS_VOLUME_NAME || 'saha-textile-release-console-data';
	if (!/^[a-z0-9][a-z0-9-]{2,62}$/.test(volume)) throw new FirstBootError('TOOLS_VOLUME_NAME is not a volume name.');
	const deploy = await deployKey('saha-textile', 'tools', { home, ...(exec ? { exec } : {}) });
	try {
		const userData = renderFirstBoot(read(join(root, TOOLS_TEMPLATE)), {
			ADMIN_USER: adminUser,
			ADMIN_PASSWORD_HASH: hash,
			ADMIN_SSH_KEY: adminKey,
			DEPLOY_SSH_KEY: deploy.publicKey,
			TUNNEL_TOKEN: tunnel,
			VOLUME_NAME: volume,
			RECEIVE_CONSOLE_B64: Buffer.from(
				read(join(root, 'docker/release-console/bin/receive-console.sh')),
			).toString('base64'),
		});
		if (Buffer.byteLength(userData) > 64 * 1024) throw new FirstBootError('The first-boot file is over 64 KB.');
		return { userData, deployPublicKey: deploy.publicKey, deployKeyFile: deploy.file };
	} catch (error) {
		throw error instanceof ServerError ? new FirstBootError(error.message) : error;
	}
}

/** Writes the file (0600) and says where the deploy key is; `--out <file>`. */
export async function main(argv, env = process.env, deps = {}) {
	const i = argv.indexOf('--out');
	const out = i >= 0 ? argv[i + 1] : undefined;
	if (!out) throw new FirstBootError('Use: pnpm console:first-boot -- --out <file>');
	const made = await toolsFirstBoot(env, deps);
	writeFileSync(resolve(out), made.userData, { mode: 0o600 });
	return [
		`Wrote the tools server's first-boot file to ${out} (0600): paste it as the droplet's user data.`,
		`Its deploy key: ${made.deployKeyFile} (private half → the tools GitHub environment's DEPLOY_SSH_KEY).`,
	];
}

/**
 * The command: prints what was done, or why not (never another error's own words); returns the exit code.
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, deps?: Parameters<typeof toolsFirstBoot>[1],
 *   stdout?: (line: string) => void, stderr?: (line: string) => void }} [io]
 */
export async function command(
	argv,
	{ env = process.env, deps = {}, stdout = console.log, stderr = console.error } = {},
) {
	try {
		for (const line of await main(argv, env, deps)) stdout(line);
		return 0;
	} catch (error) {
		const { code, name } = /** @type {{ code?: string, name?: string }} */ (error);
		stderr(error instanceof FirstBootError ? error.message : `Unexpected failure (${code ?? name}).`);
		return 1;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await command(process.argv.slice(2));
}
