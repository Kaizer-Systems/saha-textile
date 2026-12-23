import { createPrivateKey, sign } from 'node:crypto';

import type { AgentEnvelope } from '@saha-textile/release-console-contracts';

/**
 * Every frame leaves signed with the server's own Ed25519 key (brief D1); the console keeps the public
 * half from enrolment and drops anything else. The key is PKCS#8 in base64, read from the environment
 * (Infisical /servers/<name>/AGENT_KEY) and held in memory only.
 */
export function signer(privateKeyBase64: string): (frame: string) => AgentEnvelope {
	const key = createPrivateKey({ key: Buffer.from(privateKeyBase64, 'base64'), format: 'der', type: 'pkcs8' });
	if (key.asymmetricKeyType !== 'ed25519') throw new Error('AGENT_KEY is not an Ed25519 private key.');
	return (frame) => ({ frame, sig: sign(null, Buffer.from(frame), key).toString('base64') });
}
