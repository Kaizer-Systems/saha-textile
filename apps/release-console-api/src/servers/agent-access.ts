import { TOOLS_INFISICAL } from '@saha-textile/release-console-contracts';

import type { AgentDeps } from './droplet-jobs.js';
import type { PublicAddress } from '../server-mode/public-address.js';

/** The name under which the agents' AUD tag is kept for the console's server (tools-release.mjs reads it). */
export const AGENT_AUD_NAME = 'CONSOLE_ACCESS_AGENT_AUD';

/**
 * The agent-access step's two outside pieces: the console's public host from its address (console.sahatextile.com),
 * and the agents' AUD tag saved in saha-textile-tools · /tools by the Mac helper with the owner's login (a value, not a
 * secret; the console's server reads it from there at Deploy tools). A refusal answers false, so the step says what to
 * save by hand instead of failing the create.
 */
export function agentDepsOf(
	address: Pick<PublicAddress, 'url'>,
	post: (path: string, body: Record<string, unknown>) => Promise<unknown>,
): AgentDeps {
	return {
		host: () => {
			const url = address.url();
			return url === null ? null : new URL(url).host;
		},
		saveAud: async (aud) => {
			const answer = (await post('/secrets/save', {
				place: { ...TOOLS_INFISICAL, folder: '/tools' },
				changes: [{ folder: 'tools', name: AGENT_AUD_NAME, value: aud }],
			}).catch(() => null)) as { results?: { saved?: boolean }[] } | null;
			return answer?.results?.[0]?.saved === true;
		},
	};
}
