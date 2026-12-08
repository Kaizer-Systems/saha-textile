import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

import { codeFromBytes } from '@saha-textile/core-domain';

import { TokenHasher } from '../auth/token-hasher';
import type { AppConfig } from '../config/app-config';

const SEALED = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;

/** A 32-byte key for sealing codes, drawn from a token key (never the token key itself). */
const sealingKey = (secret: string): Buffer =>
	Buffer.from(hkdfSync('sha256', secret, 'saha-textile-gift-card', 'gift card code sealing', 32));

/**
 * Gift card codes (brief "Gift cards", 7 Dec 2026): long and random, kept as the server's keyed hash for adding (so a
 * database copy alone can't be turned back into codes) and as a sealed copy for Resend and the composed card. Both keys
 * come from the server's token key, so a planned key change keeps every card working for its 30 days.
 */
export class GiftCardCodes {
	private readonly hasher: TokenHasher;
	private readonly keys: readonly Buffer[];

	constructor(config: Pick<AppConfig, 'cookies' | 'jwt'>) {
		this.hasher = new TokenHasher(config);
		const current = config.cookies.csrfSecret ?? config.jwt.refreshSecret;
		const previous = config.cookies.csrfSecret
			? config.cookies.csrfSecretPrevious
			: config.jwt.refreshSecretPrevious;
		this.keys = [current, ...(previous && previous !== current ? [previous] : [])].map(sealingKey);
	}

	/** A new code: 16 characters from the readable alphabet. */
	newCode(source: (size: number) => Uint8Array = randomBytes): string {
		for (;;) {
			const code = codeFromBytes(source(32));
			if (code) return code;
		}
	}

	/** The hash a new card is stored under. */
	hash(code: string): string {
		return this.hasher.hash(code);
	}

	/** Every hash a typed code may be stored under (the current key's first). */
	candidates(code: string): string[] {
		return this.hasher.candidates(code);
	}

	/**
	 * The card's own link token (the email's button, the text message's short link): its id and a keyed signature, so
	 * the link needs nothing stored and can't be made up for another card.
	 */
	link(cardId: string): string {
		return `${cardId}.${this.signature(cardId, 0)}`;
	}

	/** The card a link token names, when its signature holds under either key; null otherwise. */
	cardOfLink(token: string): string | null {
		const dot = token.lastIndexOf('.');
		if (dot <= 0) return null;
		const cardId = token.slice(0, dot);
		const given = Buffer.from(token.slice(dot + 1));
		const matches = this.keys.some((_, index) => {
			const expected = Buffer.from(this.signature(cardId, index));
			return expected.length === given.length && timingSafeEqual(expected, given);
		});
		return matches ? cardId : null;
	}

	private signature(cardId: string, keyIndex: number): string {
		return createHmac('sha256', this.keys[keyIndex] as Buffer)
			.update(`gift-card-link:${cardId}`)
			.digest('base64url')
			.slice(0, 32);
	}

	/** AES-256-GCM under the current key: `v1.<iv>.<tag>.<text>`. */
	seal(code: string): string {
		const iv = randomBytes(12);
		const cipher = createCipheriv('aes-256-gcm', this.keys[0] as Buffer, iv);
		const text = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
		return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${text.toString('base64url')}`;
	}

	/** The code back, under either key; null when it doesn't open (a key gone after a leak). */
	unseal(sealed: string): string | null {
		const parts = SEALED.exec(sealed);
		if (!parts) return null;
		const [, iv, tag, text] = parts as unknown as [string, string, string, string];
		for (const key of this.keys) {
			try {
				const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
				decipher.setAuthTag(Buffer.from(tag, 'base64url'));
				return Buffer.concat([decipher.update(Buffer.from(text, 'base64url')), decipher.final()]).toString(
					'utf8',
				);
			} catch {
				// Not this key: try the next.
			}
		}
		return null;
	}
}
