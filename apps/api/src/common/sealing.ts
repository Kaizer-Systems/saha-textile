import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

import type { AppConfig } from '../config/app-config';

const SEALED = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;

/**
 * 32-byte keys for one purpose, drawn from the server's token key (never the token key itself): the current one, then
 * the previous one for the 30 days after a planned key change. The salt and the info name the purpose, so a key drawn
 * for one never opens or signs what belongs to another.
 */
export function purposeKeys(config: Pick<AppConfig, 'cookies' | 'jwt'>, salt: string, info: string): readonly Buffer[] {
	const current = config.cookies.csrfSecret ?? config.jwt.refreshSecret;
	const previous = config.cookies.csrfSecret ? config.cookies.csrfSecretPrevious : config.jwt.refreshSecretPrevious;
	return [current, ...(previous && previous !== current ? [previous] : [])].map((secret) =>
		Buffer.from(hkdfSync('sha256', secret, salt, info, 32)),
	);
}

/** AES-256-GCM under the current key: `v1.<iv>.<tag>.<text>`. */
export function seal(keys: readonly Buffer[], text: string): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', keys[0] as Buffer, iv);
	const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
	return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${sealed.toString('base64url')}`;
}

/** The text back, under any of the keys; null when it doesn't open (a key gone after a leak). */
export function unseal(keys: readonly Buffer[], sealed: string): string | null {
	const parts = SEALED.exec(sealed);
	if (!parts) return null;
	const [, iv, tag, text] = parts as unknown as [string, string, string, string];
	for (const key of keys) {
		try {
			const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
			decipher.setAuthTag(Buffer.from(tag, 'base64url'));
			return Buffer.concat([decipher.update(Buffer.from(text, 'base64url')), decipher.final()]).toString('utf8');
		} catch {
			// Not this key: try the next.
		}
	}
	return null;
}
