import { NewsletterConfirmRequest } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { TokenHasher } from '../src/auth/token-hasher';
import { OfferLinks } from '../src/consent/offer-links';

const config = { cookies: { csrfSecret: 'links-key' }, jwt: { refreshSecret: 'r' } };
const links = new OfferLinks(config as never);
/** A token with any body, signed as the server signs, to try what the reader accepts. */
const signed = (payload: unknown) => {
	const body = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf8').toString(
		'base64url',
	);
	return `${body}.${new TokenHasher(config as never).hash(`offers-link\n${body}`).slice(0, 32)}`;
};

describe('the personal links (consent brief, 23 Dec 2026)', () => {
	it('reads back every kind it signs', () => {
		const stop = {
			kind: 'stop' as const,
			recordId: 'mc_1',
			channel: 'sms' as const,
			fingerprint: links.fingerprint('+919876543210'),
		};
		expect(links.read(links.sign(stop))).toEqual(stop);
		const undo = {
			kind: 'undo' as const,
			recordId: 'mc_1',
			eventId: 'mce_1',
			channels: ['email' as const, 'sms' as const],
			fingerprints: ['a', 'b'],
		};
		expect(links.read(links.sign(undo))).toEqual(undo);
		for (const subject of ['guest', 'customer'] as const) {
			for (const [couponMentioned, words] of [
				[true, null],
				[false, { place: 'newsletter_popup', locale: 'bn', date: '2026-12-25', section: null }],
				[
					false,
					{
						place: 'newsletter_box',
						locale: 'en',
						date: null,
						section: { revisionId: 'rev_1', sectionId: 'news' },
					},
				],
			] as const) {
				const confirm = {
					kind: 'confirm' as const,
					subject,
					id: 'x',
					fingerprint: 'f',
					issuedAt: 1,
					couponMentioned,
					words,
				};
				expect(links.read(links.sign(confirm))).toEqual(confirm);
			}
		}
	});

	it('fits the longest confirm link in what the confirm request takes, and carries no text', () => {
		const token = links.sign({
			kind: 'confirm',
			subject: 'customer',
			id: `cus_${'0'.repeat(36)}`,
			fingerprint: links.fingerprint('riya@example.com'),
			issuedAt: Date.now(),
			couponMentioned: true,
			words: {
				place: 'newsletter_box',
				locale: 'bn',
				date: null,
				section: { revisionId: `rev_${'0'.repeat(36)}`, sectionId: 'আ'.repeat(40) },
			},
		});
		expect(NewsletterConfirmRequest.safeParse({ token }).success).toBe(true);
	});

	it('opens a confirm link made before links named their words, or naming words it cannot read', () => {
		const link = { k: 'n', s: 'c', i: 'cus_1', f: 'f', t: 1, w: 1 };
		expect(links.read(signed(link))).toMatchObject({ kind: 'confirm', id: 'cus_1', words: null });
		expect(links.read(signed({ ...link, q: { place: 'offers_box' } }))).toMatchObject({ words: null });
	});

	it('matches a fingerprint to its address only, and none to no address', () => {
		const fingerprint = links.fingerprint('riya@example.com');
		expect(links.fingerprintMatches('riya@example.com', fingerprint)).toBe(true);
		expect(links.fingerprintMatches('other@example.com', fingerprint)).toBe(false);
		expect(links.fingerprintMatches(null, fingerprint)).toBe(false);
	});

	it('opens links made with the previous key for its 30 days, and refuses forged or broken ones', () => {
		const old = new OfferLinks({ cookies: { csrfSecret: 'old-key' }, jwt: { refreshSecret: 'r' } } as never);
		const rotated = new OfferLinks({
			cookies: { csrfSecret: 'new-key', csrfSecretPrevious: 'old-key' },
			jwt: { refreshSecret: 'r' },
		} as never);
		const token = old.sign({
			kind: 'stop',
			recordId: 'mc_1',
			channel: 'email',
			fingerprint: old.fingerprint('a@x.in'),
		});
		const link = rotated.read(token);
		expect(link).not.toBeNull();
		expect(rotated.fingerprintMatches('a@x.in', (link as { fingerprint: string }).fingerprint)).toBe(true);
		expect(links.read(token)).toBeNull();
		expect(links.read('only-one-part')).toBeNull();
		expect(links.read('a.b.c')).toBeNull();
		expect(links.read(`${token.split('.')[0]}.`)).toBeNull();
	});

	it('refuses a signed body that is not one of its links', () => {
		for (const payload of [
			'not json',
			{ k: 'x' },
			{ k: 's', r: 'mc', c: 'x', f: 'f' },
			{ k: 's', r: '', c: 'e', f: 'f' },
			{ k: 's', r: 'mc', c: 'e', f: '' },
			{ k: 'u', r: 'mc', e: 'mce', c: [], f: [] },
			{ k: 'u', r: 'mc', e: 'mce', c: 'e', f: 'f' },
			{ k: 'u', r: 'mc', e: 'mce', c: ['e', 'q'], f: ['a', 'b'] },
			{ k: 'u', r: 'mc', e: 'mce', c: ['e'], f: ['a', 'b'] },
			{ k: 'u', r: 'mc', e: 'mce', c: ['e'], f: [''] },
			{ k: 'u', r: '', e: 'mce', c: ['e'], f: ['a'] },
			{ k: 'u', r: 'mc', e: '', c: ['e'], f: ['a'] },
			{ k: 'n', s: 'q', i: 'x', f: 'f', t: 1 },
			{ k: 'n', s: 'g', i: '', f: 'f', t: 1 },
			{ k: 'n', s: 'g', i: 'x', f: '', t: 1 },
			{ k: 'n', s: 'c', i: 'x', f: 'f', t: '1' },
		]) {
			expect(links.read(signed(payload))).toBeNull();
		}
	});
});
