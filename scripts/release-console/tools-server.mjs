/**
 * The Release Console's own server made from the console's Create droplet (tools brief, approved 7 Dec 2026): its
 * first-boot file (docker/release-console/first-boot.yaml, `tools-first-boot.mjs`) filled on this Mac for the create
 * job, through the helper's `POST /server/tools-first-boot`. The admin password is hashed here and never kept, the
 * tunnel token is used once, and the deploy key pair is made once in ~/.release-console/servers/saha-textile-tools/
 * (its private half stays on this Mac). Nothing here touches DigitalOcean or Cloudflare.
 */
import { readFileSync } from 'node:fs';

import { FirstBootError, passwordHash } from './first-boot.mjs';
import { toolsFirstBoot } from './tools-first-boot.mjs';

/** The admin's public key comes from the console (the DigitalOcean key picked on the page), not from a file here. */
const SENT_KEY = '(the admin key the console sent)';

/**
 * @param {{ adminKey?: unknown, password?: unknown, tunnelToken?: unknown, volume?: unknown }} body
 * @param {{ hash?: typeof passwordHash, first?: typeof toolsFirstBoot, read?: (path: string) => string,
 *   home?: string, root?: string, exec?: (cmd: string, args: string[]) => Promise<{ stdout: string }> }} [deps]
 */
export async function prepareToolsFirstBoot(
	{ adminKey, password, tunnelToken, volume },
	{ hash = passwordHash, first = toolsFirstBoot, read = (p) => readFileSync(p, 'utf8'), ...deps } = {},
) {
	if (typeof adminKey !== 'string') throw new FirstBootError('The admin key is not an SSH public key.');
	const env = {
		TOOLS_ADMIN_PASSWORD_HASH: await hash(password),
		TOOLS_TUNNEL_TOKEN: typeof tunnelToken === 'string' ? tunnelToken : '',
		TOOLS_ADMIN_SSH_KEY_FILE: SENT_KEY,
		TOOLS_VOLUME_NAME: typeof volume === 'string' ? volume : '',
	};
	const made = await first(env, { ...deps, read: (p) => (p === SENT_KEY ? adminKey : read(p)) });
	return { userData: made.userData, deployPublicKey: made.deployPublicKey };
}
