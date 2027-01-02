import { createPrivateKey } from 'node:crypto';

import type { ServiceAccountKey } from '@saha-textile/adapters-mail-gmail';
import { z } from 'zod';

/** The parts of Google's JSON key file that a sign-in needs. */
const KeyFile = z.object({
	client_email: z.string().email(),
	private_key_id: z.string().min(1),
	private_key: z.string().min(1),
});

/**
 * Reads GOOGLE_CONTACT_MAIL_KEY: Google's JSON key file as one base64 line. What is wrong with it is never said in detail,
 * because every detail would be a piece of the key. The private key is kept as a key object, which prints as nothing.
 */
export function serviceAccountKey(value: string, ctx: z.RefinementCtx): ServiceAccountKey {
	try {
		const file = KeyFile.parse(JSON.parse(Buffer.from(value, 'base64').toString('utf8')));
		return {
			email: file.client_email,
			keyId: file.private_key_id,
			privateKey: createPrivateKey(file.private_key),
		};
	} catch {
		ctx.addIssue({
			code: 'custom',
			message: 'GOOGLE_CONTACT_MAIL_KEY must be the whole JSON key file Google gave, as one base64 line',
		});
		return z.NEVER;
	}
}
