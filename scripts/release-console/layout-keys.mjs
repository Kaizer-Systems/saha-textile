/**
 * A layout server's own keys (layouts brief A8; the lead's 7 Dec follow-up h), made on this Mac the way the console's
 * create job and `pnpm server:create` make today's one server's: a deploy key pair (its public half in the first
 * boot, its private half for the deploy) and, new for layouts, the server's SSH host key, set in its first boot so its
 * known_hosts line is known before it starts. The deploy reads a layout server's four names from Infisical
 * /servers/<server>: this saves SSH_HOST, SSH_KNOWN_HOSTS and DEPLOY_SSH_KEY there (layout-names.mjs); PRIVATE_IP
 * follows once the droplet exists (Save layout, or the create job).
 *
 *   ~/.release-console/servers/<project>-<environment>-<server>/deploy_key(.pub), observer_key(.pub), host_key(.pub)
 *
 * Run by the Mac helper; nothing here prints or answers a private half.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { FirstBootError, deployKey, keyFolder, observerKey, passwordHash } from './first-boot.mjs';
import { LayoutError } from '../deploy/layout/yaml.mjs';
import { layoutFirstBoot, withHostKey } from '../server/layout-first-boot.mjs';
import { ServerError } from '../server/servers.mjs';

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** A layout's server name (layout.mjs SERVER_NAME). */
const SERVER = /^[a-z](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
const ENVIRONMENTS = ['development', 'staging', 'production'];
const ZONE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PUBLIC_KEY = /^(ssh-ed25519|ecdsa-sha2-nistp(256|384|521)|ssh-rsa) [A-Za-z0-9+/=]{40,1200}( [^\r\n']{0,100})?$/;

/** The server's SSH name through its own Cloudflare tunnel: `ssh-<environment>-<server>.<zone>`. */
export function layoutSshHost(environment, server, zone) {
	return `ssh-${environment}-${server}.${zone}`;
}

/** Checks the request's project, environment, server and zone; answers the folder key (`<environment>-<server>`). */
function place(input) {
	const body = /** @type {Record<string, unknown>} */ (input ?? {});
	const project = String(body.project ?? '');
	const environment = String(body.environment ?? '');
	const server = String(body.server ?? '');
	if (!ENVIRONMENTS.includes(environment))
		throw new FirstBootError(`Name the environment: ${ENVIRONMENTS.join(', ')}.`);
	if (!SERVER.test(server)) throw new FirstBootError('That is not a server of a layout.');
	// keyFolder checks the project and the pair's length.
	keyFolder(project, `${environment}-${server}`);
	return { project, environment, server, folder: `${environment}-${server}` };
}

/** The server's ed25519 host key pair in its folder: made once, reused after (a create tried again keeps it). */
export async function hostKey(project, folder, { home = homedir(), exec = run } = {}) {
	const dir = keyFolder(project, folder, home);
	const file = join(dir, 'host_key');
	if (!existsSync(file)) {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `host@${project}-${folder}`, '-f', file]);
	}
	return { privateKey: readFileSync(file, 'utf8'), publicKey: readFileSync(`${file}.pub`, 'utf8').trim() };
}

/**
 * Makes (or reuses) the server's deploy and host keys and saves SSH_HOST, SSH_KNOWN_HOSTS and DEPLOY_SSH_KEY in its
 * Infisical folder. Answers the names saved and the public halves only.
 * @param {unknown} input  { project, environment, server, zone }
 * @param {{ home?: string, exec?: typeof run, save: (body: object) => Promise<{ folder: string, saved: string[] }> }} io
 */
export async function layoutServerKeys(input, { home = homedir(), exec = run, save }) {
	const p = place(input);
	const zone = String(/** @type {Record<string, unknown>} */ (input).zone ?? '');
	if (!ZONE.test(zone)) throw new FirstBootError('Name the Cloudflare zone the server’s SSH name goes in.');
	const deploy = await deployKey(p.project, p.folder, { home, exec });
	const host = await hostKey(p.project, p.folder, { home, exec });
	const sshHost = layoutSshHost(p.environment, p.server, zone);
	const knownHosts = `${sshHost} ${host.publicKey.split(' ').slice(0, 2).join(' ')}`;
	const saved = await save({
		environment: p.environment,
		server: p.server,
		names: { SSH_HOST: sshHost, SSH_KNOWN_HOSTS: knownHosts, DEPLOY_SSH_KEY: readFileSync(deploy.file, 'utf8') },
	});
	return {
		folder: saved.folder,
		saved: saved.saved,
		sshHost,
		knownHosts,
		deployPublicKey: deploy.publicKey,
		hostPublicKey: host.publicKey,
	};
}

/**
 * The filled first-boot file of one layout server, as the console's create job needs it: the layout's parts for that
 * server (from the layout text it sends, the branch's), its own deploy and observer keys, the tunnel the job made, and
 * its host key set in advance. Answers the file and the deploy key's public half.
 * @param {unknown} input  { project, environment, server, layout, adminKey, password, tunnelToken, adminUser? }
 * @param {{ root?: string, home?: string, exec?: typeof run, hash?: typeof passwordHash }} [io]
 */
export async function layoutServerFirstBoot(
	input,
	{ root = ROOT, home = homedir(), exec = run, hash = passwordHash } = {},
) {
	const p = place(input);
	const body = /** @type {Record<string, unknown>} */ (input);
	const adminUser = String(body.adminUser ?? 'saha-textile-admin');
	if (!/^[a-z][a-z0-9-]{1,30}$/.test(adminUser)) throw new FirstBootError('That is not a user name.');
	if (typeof body.adminKey !== 'string' || !PUBLIC_KEY.test(body.adminKey.trim()))
		throw new FirstBootError('The admin key is not an SSH public key.');
	if (typeof body.tunnelToken !== 'string' || !/^[A-Za-z0-9+/=_-]{40,}$/.test(body.tunnelToken))
		throw new FirstBootError('The tunnel token is missing or not a tunnel token.');
	if (typeof body.layout !== 'string' || !body.layout.trim() || body.layout.length > 64 * 1024)
		throw new FirstBootError('Send the layout file’s text.');
	const deploy = await deployKey(p.project, p.folder, { home, exec });
	const observer = await observerKey(p.project, p.folder, { home, exec });
	const host = await hostKey(p.project, p.folder, { home, exec });
	const script = (/** @type {string} */ path) => readFileSync(join(root, path)).toString('base64');
	const values = {
		ADMIN_USER: adminUser,
		ADMIN_PASSWORD_HASH: await hash(/** @type {string} */ (body.password)),
		ADMIN_SSH_KEY: body.adminKey.trim(),
		DEPLOY_SSH_KEY: deploy.publicKey,
		OBSERVER_SSH_KEY: observer.publicKey,
		TUNNEL_TOKEN: body.tunnelToken,
		RECEIVE_RELEASE_B64: script('docker/production/bin/receive-release.sh'),
		OBSERVE_B64: script('docker/production/bin/observe.sh'),
	};
	const dir = mkdtempSync(join(tmpdir(), 'layout-first-boot-'));
	try {
		const file = join(dir, `${p.environment}.yaml`);
		writeFileSync(file, body.layout, { mode: 0o600 });
		const made = layoutFirstBoot({ root, environment: p.environment, server: p.server, file }, values);
		return {
			userData: withHostKey(made.userData, host),
			parts: made.parts,
			deployPublicKey: deploy.publicKey,
		};
	} catch (error) {
		// The layout's and the template's own refusals are the request's mistake, in their own words.
		if (error instanceof LayoutError || error instanceof ServerError) throw new FirstBootError(error.message);
		throw error;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
