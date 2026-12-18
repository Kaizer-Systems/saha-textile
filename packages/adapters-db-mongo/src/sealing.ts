import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Secrets sealed at rest with a 32-byte server key (AES-256-GCM): a fresh IV per write, and the tag checked on read, so
 * a row changed by hand or sealed with another key reads as nothing instead of as wrong text.
 */
const ALGORITHM = 'aes-256-gcm';

export type Sealed = { iv: string; tag: string; data: string };

export function seal(key: Buffer, text: string): Sealed {
	const iv = randomBytes(12);
	const cipher = createCipheriv(ALGORITHM, key, iv);
	const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
	return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

/** The sealed text, or null when this key does not open it. */
export function open(key: Buffer, sealed: Sealed): string | null {
	try {
		const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(sealed.iv, 'base64'));
		decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
		return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
	} catch {
		return null;
	}
}

/** A server key and the one before a planned change, both 32 bytes; `name` is the setting's name for the message. */
export function sealingKeys(
	name: string,
	key: Uint8Array,
	previousKey?: Uint8Array,
): { key: Buffer; previous: Buffer | null } {
	if (key.length !== 32) throw new Error(`${name} must be 32 bytes`);
	if (previousKey && previousKey.length !== 32) throw new Error(`${name}_PREVIOUS must be 32 bytes`);
	return { key: Buffer.from(key), previous: previousKey ? Buffer.from(previousKey) : null };
}
