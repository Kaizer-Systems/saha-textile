import { timingSafeEqual } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
	ConsentLocale,
	NewsletterPlace,
	NewsletterSectionRef,
	type OfferChannel,
	WordingDate,
} from '@saha-textile/contracts';
import { z } from 'zod';

import { TokenHasher } from '../auth/token-hasher';
import { APP_CONFIG, type AppConfig } from '../config/app-config';

/**
 * The personal links in offers and in the newsletter's confirmation email (consent brief, approved 23 Dec 2026).
 *
 * Signed by our server and never stored: each link holds the record, the channel and a fingerprint of the address it
 * was sent to, sealed with the server's token key, so nobody can make one for someone else and a link stops working
 * when that address changes. No email or number is ever in a link. The key is the one every other token uses
 * (`CSRF_SECRET`, else `JWT_REFRESH_SECRET`), with a label of its own; during the 30 days after a planned change the
 * previous key still opens links made before it (see `TokenHasher`).
 */

/** A stop link: the record, the channel it came by, the address fingerprint. */
export interface StopLink {
	kind: 'stop';
	recordId: string;
	channel: OfferChannel;
	fingerprint: string;
}

/** The done page's Undo: the stop's history row, the channels it turned off and their address fingerprints. */
export interface UndoLink {
	kind: 'undo';
	recordId: string;
	eventId: string;
	channels: OfferChannel[];
	fingerprints: string[];
}

/**
 * Which words a newsletter box or popup showed, by name and never as text: the place, the language, and either the
 * version of our own words (`date`) or the published section staff wrote them in (`section`).
 */
export const ShownNewsletterWords = z.object({
	place: NewsletterPlace,
	locale: ConsentLocale,
	date: WordingDate.nullable(),
	section: NewsletterSectionRef.nullable(),
});
export type ShownNewsletterWords = z.infer<typeof ShownNewsletterWords>;

/**
 * A guest's "confirm your email" link: whose request (a guest's waiting record, or a customer who already holds the
 * email), the email's fingerprint, when it was made, and whether the email mentioned a welcome coupon (kept as issued on
 * purpose: a sent email never changes).
 *
 * `words` is set for a customer only. An address with an account gets no waiting row: anyone may type it, and nothing
 * is written about an account until its owner taps. So the link carries which words were shown. It names them, sealed
 * with the rest of the link, instead of carrying the text: the link stays short, and the text saved at the tap is again
 * the server's own. Null for a guest, whose waiting row has the words, and in a link made before links named them.
 */
export interface ConfirmLink {
	kind: 'confirm';
	subject: 'guest' | 'customer';
	id: string;
	fingerprint: string;
	issuedAt: number;
	couponMentioned: boolean;
	words: ShownNewsletterWords | null;
}

export type OfferLink = StopLink | UndoLink | ConfirmLink;

const SIGNATURE_LENGTH = 32;
const FINGERPRINT_LENGTH = 16;
const channelCode = (channel: OfferChannel) => (channel === 'email' ? 'e' : 's');
const channelOf = (code: unknown): OfferChannel | null => (code === 'e' ? 'email' : code === 's' ? 'sms' : null);

const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

@Injectable()
export class OfferLinks {
	private readonly tokens: TokenHasher;

	constructor(@Inject(APP_CONFIG) config: AppConfig) {
		this.tokens = new TokenHasher(config);
	}

	/** The address's fingerprint under the current key. */
	fingerprint(address: string): string {
		return this.tokens.hash(`offers-address\n${address}`).slice(0, FINGERPRINT_LENGTH);
	}

	/** Whether a fingerprint was made from this address, under the current or the previous key. */
	fingerprintMatches(address: string | null, fingerprint: string): boolean {
		if (!address) return false;
		return this.tokens
			.candidates(`offers-address\n${address}`)
			.some((hash) => safeEquals(hash.slice(0, FINGERPRINT_LENGTH), fingerprint));
	}

	sign(link: OfferLink): string {
		const payload =
			link.kind === 'stop'
				? { k: 's', r: link.recordId, c: channelCode(link.channel), f: link.fingerprint }
				: link.kind === 'undo'
					? {
							k: 'u',
							r: link.recordId,
							e: link.eventId,
							c: link.channels.map(channelCode),
							f: link.fingerprints,
						}
					: {
							k: 'n',
							s: link.subject === 'guest' ? 'g' : 'c',
							i: link.id,
							f: link.fingerprint,
							t: link.issuedAt,
							w: link.couponMentioned ? 1 : 0,
							q: link.words,
						};
		const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
		return `${body}.${this.signature(body)}`;
	}

	/** The link inside a token, or null when it is broken, forged or of another kind. */
	read(token: string): OfferLink | null {
		const [body, signature, extra] = token.split('.');
		if (!body || !signature || extra !== undefined) return null;
		const signed = this.tokens
			.candidates(`offers-link\n${body}`)
			.some((hash) => safeEquals(hash.slice(0, SIGNATURE_LENGTH), signature));
		if (!signed) return null;
		let raw: Record<string, unknown>;
		try {
			raw = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
		} catch {
			return null;
		}
		return parse(raw);
	}

	private signature(body: string): string {
		return this.tokens.hash(`offers-link\n${body}`).slice(0, SIGNATURE_LENGTH);
	}
}

function parse(raw: Record<string, unknown>): OfferLink | null {
	if (raw['k'] === 's') {
		const channel = channelOf(raw['c']);
		if (!text(raw['r']) || !channel || !text(raw['f'])) return null;
		return { kind: 'stop', recordId: raw['r'], channel, fingerprint: raw['f'] };
	}
	if (raw['k'] === 'u') {
		const codes = Array.isArray(raw['c']) ? raw['c'] : [];
		const channels = codes.map(channelOf);
		const fingerprints = Array.isArray(raw['f']) ? raw['f'] : [];
		if (
			!text(raw['r']) ||
			!text(raw['e']) ||
			!channels.length ||
			channels.some((channel) => channel === null) ||
			fingerprints.length !== channels.length ||
			!fingerprints.every(text)
		)
			return null;
		return {
			kind: 'undo',
			recordId: raw['r'],
			eventId: raw['e'],
			channels: channels as OfferChannel[],
			fingerprints: fingerprints as string[],
		};
	}
	if (raw['k'] === 'n') {
		const subject = raw['s'] === 'g' ? 'guest' : raw['s'] === 'c' ? 'customer' : null;
		if (!subject || !text(raw['i']) || !text(raw['f']) || typeof raw['t'] !== 'number') return null;
		return {
			kind: 'confirm',
			subject,
			id: raw['i'],
			fingerprint: raw['f'],
			issuedAt: raw['t'],
			couponMentioned: raw['w'] === 1,
			words: ShownNewsletterWords.safeParse(raw['q']).data ?? null,
		};
	}
	return null;
}

function safeEquals(a: string, b: string): boolean {
	const left = Buffer.from(a, 'utf8');
	const right = Buffer.from(b, 'utf8');
	return left.length === right.length && timingSafeEqual(left, right);
}
