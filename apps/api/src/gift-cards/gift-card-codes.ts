import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { codeFromBytes } from '@saha-textile/core-domain';

import { TokenHasher } from '../auth/token-hasher';
import { purposeKeys, seal, unseal } from '../common/sealing';
import type { AppConfig } from '../config/app-config';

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
		this.keys = purposeKeys(config, 'saha-textile-gift-card', 'gift card code sealing');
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
	 * The card's own link token (the email's button, the SMS's short link): its id and a keyed signature, so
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

	/** The code under the current key, for Resend and the composed card. */
	seal(code: string): string {
		return seal(this.keys, code);
	}

	/** The code back, under either key; null when it doesn't open (a key gone after a leak). */
	unseal(sealed: string): string | null {
		return unseal(this.keys, sealed);
	}
}
