import { describe, expect, it } from 'vitest';

import {
	ActivateCustomerRequest,
	CONSENT_TEXT_MAX,
	CONSENT_WORDINGS,
	ConsentWording,
	ConsentWordingKey,
	CouponFields,
	CouponListQuery,
	CouponWrite,
	FinaliseSignupRequest,
	MarketingConsentEvent,
	NewsletterSubscribeRequest,
	PasswordResetToken,
	consentWording,
	titleAndLine,
} from '../src/index';

describe('consent wordings', () => {
	it('gives the newest words, or the version named, in either language', () => {
		expect(consentWording('offers_box', 'en')).toEqual({
			key: 'offers_box',
			date: '2026-12-23',
			locale: 'en',
			text: 'Send me offers by email and SMS.',
		});
		expect(consentWording('offers_box', 'bn', '2026-12-23')?.text).toBe('ইমেল ও SMS-এ অফার পাঠান।');
		expect(consentWording('offers_box', 'en', '2020-01-01')).toBeNull();
	});

	it('has English and Bengali for every key', () => {
		for (const key of ConsentWordingKey.options) {
			for (const version of CONSENT_WORDINGS[key]) {
				expect(version.text.en.length).toBeGreaterThan(0);
				expect(version.text.bn.length).toBeGreaterThan(0);
			}
		}
	});

	it('falls back to English for a version without Bengali', () => {
		const versions = CONSENT_WORDINGS.undo as unknown as Array<{ date: string; text: Record<string, string> }>;
		versions.push({ date: '2030-01-01', text: { en: 'Undo', bn: '' } });
		try {
			expect(consentWording('undo', 'bn', '2030-01-01')?.text).toBe('Undo');
		} finally {
			versions.pop();
		}
	});
});

describe('the newsletter’s words', () => {
	it('keeps the box’s first words under their own date, and its title and line from 25 Dec 2026', () => {
		expect(consentWording('newsletter_box', 'en', '2026-12-23')?.text).toBe(
			'Join our newsletter: offers and news by email.',
		);
		expect(consentWording('newsletter_box', 'en')).toEqual({
			key: 'newsletter_box',
			date: '2026-12-25',
			locale: 'en',
			text: 'Join Our Newsletter\nNew arrivals and offers, straight to your inbox',
		});
		expect(consentWording('newsletter_box', 'bn')?.text.split('\n')[0]).toBe('আমাদের নিউজলেটারে যোগ দিন');
	});

	it('gives the popup a key and words of its own', () => {
		expect(consentWording('newsletter_popup', 'en')?.text.split('\n')[0]).toBe('Subscribe to our newsletter');
		expect(consentWording('newsletter_popup', 'bn')?.text.split('\n')[0]).toBe('আমাদের নিউজলেটার সাবস্ক্রাইব করুন');
		expect(consentWording('newsletter_popup', 'en', '2026-12-23')).toBeNull();
	});

	it('puts a title over its line as plain text, and leaves out a part that shows nothing', () => {
		expect(titleAndLine('  Join\n the  <b>list</b> ', '\tNews\u0000 by email ')).toBe(
			'Join the <b>list</b>\nNews by email',
		);
		expect(titleAndLine('শুধু শিরোনাম', null)).toBe('শুধু শিরোনাম');
		expect(titleAndLine(null, 'Only a line')).toBe('Only a line');
		// Bengali's joiners are letters’ shapes, not spaces: they stay.
		expect(titleAndLine('র\u200d্যাম', '')).toBe('র\u200d্যাম');
	});

	it('ends a text longer than a row keeps in "…", never inside a character', () => {
		const exact = titleAndLine('T', 'x'.repeat(CONSENT_TEXT_MAX - 2));
		expect(exact).toHaveLength(CONSENT_TEXT_MAX);
		expect(exact.endsWith('x')).toBe(true);
		const long = titleAndLine('T', 'x'.repeat(CONSENT_TEXT_MAX));
		expect(long).toHaveLength(CONSENT_TEXT_MAX);
		expect(long.endsWith('x…')).toBe(true);
		const emoji = titleAndLine('T', `${'x'.repeat(CONSENT_TEXT_MAX - 4)}🎉🎉`);
		expect(emoji.endsWith('x…')).toBe(true);
		expect(
			ConsentWording.safeParse({ key: 'newsletter_box', date: '2026-12-25', locale: 'en', text: long }).success,
		).toBe(true);
	});

	it('takes the names of the words a page showed, and no text', () => {
		const asked = {
			email: 'g@x.in',
			place: 'newsletter_box',
			section: { revisionId: 'rev_1', sectionId: 'news' },
			locale: 'bn',
		};
		expect(NewsletterSubscribeRequest.parse({ ...asked, text: 'I agree to anything' })).toEqual(asked);
		expect(NewsletterSubscribeRequest.parse({ email: 'g@x.in' })).toEqual({ email: 'g@x.in' });
		expect(NewsletterSubscribeRequest.safeParse({ ...asked, place: 'offers_box' }).success).toBe(false);
		expect(
			NewsletterSubscribeRequest.safeParse({ ...asked, section: { revisionId: 'r'.repeat(65), sectionId: 'n' } })
				.success,
		).toBe(false);
	});
});

describe('consent rows', () => {
	it('names one or both channels', () => {
		const row = {
			id: 'mce_1',
			consentId: 'mc_1',
			channels: ['email'],
			action: 'off',
			source: 'email_link',
			destinations: { email: 'a@x.in' },
			at: '2026-12-23T06:00:00.000Z',
		};
		expect(MarketingConsentEvent.parse(row)).toMatchObject({
			destinations: { sms: null },
			wording: null,
			admin: null,
		});
		expect(MarketingConsentEvent.safeParse({ ...row, channels: [] }).success).toBe(false);
	});
});

describe('sign-up and activation take the boxes', () => {
	it('needs the terms box at sign-up; the offers box is optional and off', () => {
		expect(FinaliseSignupRequest.safeParse({}).success).toBe(false);
		expect(FinaliseSignupRequest.parse({ termsAccepted: true })).toMatchObject({ offers: false });
	});

	it('takes an optional password only when typed twice the same', () => {
		const base = { token: 't', termsAccepted: true };
		expect(ActivateCustomerRequest.parse(base)).toMatchObject({ offers: false });
		expect(
			ActivateCustomerRequest.safeParse({ ...base, password: 'a-long-password-1', passwordConfirm: 'x' }).success,
		).toBe(false);
		expect(
			ActivateCustomerRequest.safeParse({
				...base,
				password: 'a-long-password-1',
				passwordConfirm: 'a-long-password-1',
			}).success,
		).toBe(true);
		expect(ActivateCustomerRequest.safeParse({ ...base, termsAccepted: false }).success).toBe(false);
	});

	it('marks a link row as a reset unless it says otherwise', () => {
		const row = PasswordResetToken.parse({
			id: 'prt_1',
			userId: 'cus_1',
			tokenHash: 'h',
			audience: 'storefront',
			createdAt: '2026-12-23T06:00:00.000Z',
			expiresAt: '2026-12-24T06:00:00.000Z',
		});
		expect(row).toMatchObject({ purpose: 'password_reset', channel: null, usableUntil: null });
	});
});

describe('coupon offer limits', () => {
	const fields = { code: 'NEWS15', title: 'News', kind: 'percentOff', value: 15 };

	it('defaults to no limit and not the welcome coupon', () => {
		expect(CouponFields.parse(fields)).toMatchObject({
			newsletterWelcome: false,
			onlyForOffersBy: { email: false, sms: false },
		});
	});

	it('refuses the limit with chosen businesses', () => {
		const result = CouponWrite.safeParse({
			...fields,
			audience: { kind: 'businesses', businessIds: ['b1'] },
			onlyForOffersBy: { email: true, sms: false },
		});
		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.message).toBe('offers_not_for_businesses');
		expect(
			CouponWrite.safeParse({ ...fields, audience: { kind: 'businesses', businessIds: ['b1'] } }).success,
		).toBe(true);
		expect(CouponWrite.safeParse({ ...fields, onlyForOffersBy: { email: false, sms: true } }).success).toBe(true);
	});

	it('lets the list ask for the welcome coupon only', () => {
		expect(CouponListQuery.parse({ welcome: 'true' }).welcome).toBe(true);
		expect(CouponListQuery.parse({ welcome: 'false' }).welcome).toBe(false);
		expect(CouponListQuery.parse({}).welcome).toBeUndefined();
	});
});
