import type { MarketingConsent } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	applyOfferChange,
	communicationUseForTemplate,
	couponRefusal,
	emptyOfferRecord,
	joinGuestToAccount,
	maskEmail,
	maskPhone,
	NEWSLETTER_CONFIRM_DAYS,
	offerAllowedTo,
	offerDestination,
	offersOn,
	refreshGuestWait,
	turnedOffSince,
	welcomeCouponOnOffer,
	type CouponContext,
	type CouponDefinition,
} from '../src/index';

const NOW = '2026-12-23T06:00:00.000Z';
const ids = { eventId: 'mce_1', now: NOW };
const customer = () => emptyOfferRecord({ customerId: 'cus_1' }, 'mc_1', NOW);
const guest = () => emptyOfferRecord({ guestEmail: 'riya@example.com' }, 'mc_g', NOW);
const wording = { key: 'offers_box' as const, date: '2026-12-23', locale: 'en' as const, text: 'Send me offers.' };

describe('the consent record', () => {
	it('starts with both switches off, for a customer or a guest', () => {
		expect(customer()).toMatchObject({ customerId: 'cus_1', guestEmail: null, email: { state: 'off' } });
		expect(guest()).toMatchObject({ customerId: null, guestEmail: 'riya@example.com', sms: { state: 'off' } });
		expect(offersOn(null)).toEqual({ email: false, sms: false });
	});

	it('turns both on in one row naming both, with the words, hashes and request key', () => {
		const result = applyOfferChange(
			customer(),
			{
				channels: ['email', 'sms'],
				action: 'on',
				source: 'signup',
				addresses: { email: 'riya@example.com', sms: '+919876543210' },
				wording,
				ipHash: 'ip',
				userAgentHash: 'ua',
				requestKey: 'rk',
			},
			ids,
		);
		expect(result?.event).toMatchObject({
			channels: ['email', 'sms'],
			action: 'on',
			destinations: { email: 'riya@example.com', sms: '+919876543210' },
			wording,
			ipHash: 'ip',
			userAgentHash: 'ua',
			requestKey: 'rk',
			admin: null,
		});
		expect(result?.record.email).toEqual({
			state: 'on',
			since: NOW,
			address: 'riya@example.com',
			eventId: 'mce_1',
		});
		expect(result?.record.expireAt).toBeNull();
		expect(offersOn(result?.record ?? null)).toEqual({ email: true, sms: true });
	});

	it('writes nothing for a channel already in that state at that address, and only names the ones that change', () => {
		const on = applyOfferChange(
			customer(),
			{ channels: ['email'], action: 'on', source: 'account', addresses: { email: 'a@x.in' } },
			ids,
		)!.record;
		expect(
			applyOfferChange(
				on,
				{ channels: ['email'], action: 'on', source: 'account', addresses: { email: 'a@x.in' } },
				ids,
			),
		).toBeNull();
		const both = applyOfferChange(
			on,
			{
				channels: ['email', 'sms'],
				action: 'on',
				source: 'signup',
				addresses: { email: 'a@x.in', sms: '+91900' },
			},
			{ eventId: 'mce_2', now: NOW },
		);
		expect(both?.event.channels).toEqual(['sms']);
		expect(both?.event.destinations).toEqual({ email: null, sms: '+91900' });
		// A missing address counts as none.
		const stop = applyOfferChange(
			on,
			{ channels: ['email'], action: 'off', source: 'mail_app', addresses: {} },
			ids,
		);
		expect(stop?.record.email).toMatchObject({ state: 'off', address: null });
	});

	it('keeps a waiting guest for 7 days, never makes SMS wait, and keeps a confirmed guest', () => {
		const waiting = applyOfferChange(
			guest(),
			{
				channels: ['email', 'sms'],
				action: 'waiting',
				source: 'newsletter_box',
				addresses: { email: 'riya@example.com' },
			},
			ids,
		)!;
		expect(waiting.event.channels).toEqual(['email']);
		expect(waiting.record.expireAt).toBe(
			new Date(Date.parse(NOW) + NEWSLETTER_CONFIRM_DAYS * 86_400_000).toISOString(),
		);
		const confirmed = applyOfferChange(
			waiting.record,
			{
				channels: ['email'],
				action: 'on',
				source: 'newsletter_confirm',
				addresses: { email: 'riya@example.com' },
			},
			ids,
		)!;
		expect(confirmed.record.expireAt).toBeNull();
		expect(
			applyOfferChange(
				guest(),
				{ channels: ['sms'], action: 'waiting', source: 'newsletter_box', addresses: {} },
				ids,
			),
		).toBeNull();
		const later = '2026-12-25T06:00:00.000Z';
		expect(refreshGuestWait(waiting.record, later)).toMatchObject({
			updatedAt: later,
			expireAt: new Date(Date.parse(later) + NEWSLETTER_CONFIRM_DAYS * 86_400_000).toISOString(),
		});
	});

	it('writes a waiting guest who asks again a row only when the words are other ones', () => {
		const ask = {
			channels: ['email' as const],
			action: 'waiting' as const,
			source: 'newsletter_box' as const,
			addresses: { email: 'riya@example.com' },
		};
		const first = applyOfferChange(guest(), ask, ids)!;
		const later = { eventId: 'mce_again', now: '2026-12-25T06:00:00.000Z' };
		expect(applyOfferChange(first.record, ask, later)).toBeNull();
		expect(applyOfferChange(first.record, { ...ask, inOtherWords: false }, later)).toBeNull();
		const again = applyOfferChange(first.record, { ...ask, inOtherWords: true }, later)!;
		expect(again.event).toMatchObject({ id: 'mce_again', action: 'waiting', channels: ['email'] });
		expect(again.record).toMatchObject({
			email: { state: 'waiting', since: later.now, eventId: 'mce_again' },
			expireAt: new Date(Date.parse(later.now) + NEWSLETTER_CONFIRM_DAYS * 86_400_000).toISOString(),
		});
	});

	it('records a staff stop with who and how', () => {
		const on = applyOfferChange(
			customer(),
			{ channels: ['sms'], action: 'on', source: 'account', addresses: { sms: '+919876543210' } },
			ids,
		)!.record;
		const admin = { staffId: 'adm_1', staffName: 'Manager', how: 'phone' as const, note: null };
		expect(
			applyOfferChange(
				on,
				{ channels: ['sms'], action: 'off', source: 'admin', addresses: { sms: '+919876543210' }, admin },
				ids,
			)?.event.admin,
		).toEqual(admin);
	});

	it('joins a guest to the account it signs up as', () => {
		const joined = joinGuestToAccount({ ...guest(), expireAt: NOW }, 'cus_9', '2026-12-24T00:00:00.000Z');
		expect(joined).toMatchObject({ customerId: 'cus_9', guestEmail: null, expireAt: null });
	});
});

describe('a channel turned off since a link was made', () => {
	const MADE = Date.parse('2026-12-25T10:00:05.500Z');
	const off = (since: string | null, state: 'off' | 'on' = 'off') => ({
		...emptyOfferRecord({ customerId: 'cus_1' }, 'mc_1', '2026-12-01T00:00:00.000Z'),
		email: { state, since, address: 'riya@example.com', eventId: null },
	});

	it.each([
		['off a day later', off('2026-12-26T10:00:05.500Z'), true],
		['off a moment before, in the same second', off('2026-12-25T10:00:05.000Z'), true],
		['off a moment after, in the same second', off('2026-12-25T10:00:05.999Z'), true],
		['off in the second before', off('2026-12-25T10:00:04.999Z'), false],
		['never touched', off(null), false],
		['turned on since', off('2026-12-26T10:00:05.500Z', 'on'), false],
	])('%s', (_case, record, expected) => {
		expect(turnedOffSince(record, 'email', MADE)).toBe(expected);
		// Each channel is its own: the SMS switch was never touched.
		expect(turnedOffSince(record, 'sms', MADE)).toBe(false);
	});
});

describe('where an offer may go', () => {
	const account = { email: 'a@x.in', emailVerified: true, phone: '+919876543210', phoneVerified: true };
	const onBoth = (record: MarketingConsent = customer()) =>
		applyOfferChange(
			record,
			{
				channels: ['email', 'sms'],
				action: 'on',
				source: 'signup',
				addresses: { email: 'a@x.in', sms: '+919876543210' },
			},
			ids,
		)!.record;

	it('goes to a proven address the yes was given for, an SMS to a mobile of any country', () => {
		const record = onBoth();
		expect(offerDestination(record, 'email', account)).toBe('a@x.in');
		expect(offerDestination(record, 'sms', account)).toBe('+919876543210');
		expect(offerDestination(record, 'email', { ...account, emailVerified: false })).toBeNull();
		expect(offerDestination(record, 'email', { ...account, email: 'new@x.in' })).toBeNull();
		expect(offerDestination(record, 'sms', { ...account, phoneVerified: false })).toBeNull();
		expect(offerDestination(record, 'sms', { ...account, phone: '+447700900123' })).toBeNull();
		expect(offerDestination(record, 'email', null)).toBeNull();
		expect(offerDestination(customer(), 'email', account)).toBeNull();
		const abroad = applyOfferChange(
			customer(),
			{ channels: ['sms'], action: 'on', source: 'account', addresses: { sms: '+447700900123' } },
			ids,
		)!.record;
		// Owner, 24 Dec 2026: offer SMS go abroad too, each in its own country's window (checked apart).
		expect(offerDestination(abroad, 'sms', { ...account, phone: '+447700900123' })).toBe('+447700900123');
	});

	it('sends a guest email only, at the confirmed address', () => {
		const confirmed = applyOfferChange(
			guest(),
			{
				channels: ['email'],
				action: 'on',
				source: 'newsletter_confirm',
				addresses: { email: 'riya@example.com' },
			},
			ids,
		)!.record;
		expect(offerDestination(confirmed, 'email', null)).toBe('riya@example.com');
		expect(offerDestination({ ...confirmed, guestEmail: 'other@example.com' }, 'email', null)).toBeNull();
		const sms = { ...confirmed, sms: { state: 'on' as const, since: NOW, address: '+919876543210', eventId: 'x' } };
		expect(offerDestination(sms, 'sms', null)).toBeNull();
	});

	it("is the provider's last check: on, for exactly this address", () => {
		const record = onBoth();
		expect(offerAllowedTo(record, 'email', 'a@x.in')).toBe(true);
		expect(offerAllowedTo(record, 'email', 'b@x.in')).toBe(false);
		expect(offerAllowedTo(record, 'sms', '+919876543210')).toBe(true);
		expect(offerAllowedTo(null, 'email', 'a@x.in')).toBe(false);
		expect(offerAllowedTo(customer(), 'email', 'a@x.in')).toBe(false);
		const abroad = { ...record, sms: { ...record.sms, address: '+447700900123' } };
		expect(offerAllowedTo(abroad, 'sms', '+447700900123')).toBe(true);
		expect(offerAllowedTo(abroad, 'sms', '+919876543210')).toBe(false);
	});

	it('part-hides an address for a page with no sign-in', () => {
		expect(maskEmail('riya.sen@example.com')).toBe('ri•••@example.com');
		expect(maskEmail('r@example.com')).toBe('r•••@example.com');
		expect(maskEmail('broken')).toBe('•••');
		expect(maskPhone('+919876543210')).toBe('+91 ••••• •3210');
		expect(maskPhone('9876543210')).toBe('••••• •3210');
	});
});

const coupon = (over: Partial<CouponDefinition> = {}): CouponDefinition => ({
	id: 'c1',
	code: 'NEWS15',
	title: 'News',
	kind: 'percentOff',
	value: 15,
	capINR: null,
	scope: { kind: 'wholeOrder' },
	excludedProductIds: [],
	includeSaleItems: false,
	includeSets: true,
	minOrderINR: 0,
	audience: { kind: 'everyone' },
	channels: { shop: true, admin: true },
	usesPerCustomer: 1,
	totalUses: null,
	validFrom: null,
	validUntil: null,
	combines: false,
	usableOnZonePrices: false,
	enabled: true,
	...over,
});
const person = (offers?: { email: boolean; sms: boolean }): CouponContext => ({
	channel: 'shop',
	now: NOW,
	buyer: { kind: 'person', customerId: 'cus_1', isFirstOrder: true, ...(offers ? { offers } : {}) },
	usesByThisBuyer: 0,
	usesInAll: 0,
	deliveryINR: 0,
});

describe('coupons only for customers who get our offers', () => {
	it('has no limit with neither tick, or on a coupon saved before', () => {
		expect(couponRefusal(coupon(), person({ email: false, sms: false }))).toBeNull();
		expect(couponRefusal(coupon({ onlyForOffersBy: { email: false, sms: false } }), person())).toBeNull();
	});

	it('works only with a ticked channel on; either one with both ticked', () => {
		const email = coupon({ onlyForOffersBy: { email: true, sms: false } });
		expect(couponRefusal(email, person({ email: true, sms: false }))).toBeNull();
		expect(couponRefusal(email, person({ email: false, sms: true }))).toBe('needsOffers');
		const sms = coupon({ onlyForOffersBy: { email: false, sms: true } });
		expect(couponRefusal(sms, person({ email: false, sms: true }))).toBeNull();
		expect(couponRefusal(sms, person({ email: true, sms: false }))).toBe('needsOffers');
		const both = coupon({ onlyForOffersBy: { email: true, sms: true } });
		expect(couponRefusal(both, person({ email: false, sms: true }))).toBeNull();
		expect(couponRefusal(both, person({ email: false, sms: false }))).toBe('needsOffers');
	});

	it('refuses a business, skips the builder’s Try it, and comes after "who" and before uses', () => {
		const email = coupon({ onlyForOffersBy: { email: true, sms: false } });
		expect(couponRefusal(email, { ...person(), buyer: { kind: 'business', businessId: 'b1' } })).toBe(
			'needsOffers',
		);
		expect(couponRefusal(email, person())).toBeNull();
		expect(
			couponRefusal(
				{ ...email, audience: { kind: 'firstOrder' } },
				{
					...person({ email: false, sms: false }),
					buyer: {
						kind: 'person',
						customerId: 'cus_1',
						isFirstOrder: false,
						offers: { email: false, sms: false },
					},
				},
			),
		).toBe('firstOrderOnly');
		expect(couponRefusal(email, { ...person({ email: false, sms: false }), usesByThisBuyer: 5 })).toBe(
			'needsOffers',
		);
	});
});

describe('the welcome coupon on offer now', () => {
	const welcome = (over: Partial<CouponDefinition & { usedCount: number }> = {}) =>
		coupon({ newsletterWelcome: true, ...over });

	it('needs the mark, the switch, the dates and uses left', () => {
		expect(welcomeCouponOnOffer(welcome(), NOW)).toBe(true);
		expect(welcomeCouponOnOffer(null, NOW)).toBe(false);
		expect(welcomeCouponOnOffer(coupon(), NOW)).toBe(false);
		expect(welcomeCouponOnOffer(welcome({ enabled: false }), NOW)).toBe(false);
		expect(welcomeCouponOnOffer(welcome({ validFrom: '2026-12-24T00:00:00Z' }), NOW)).toBe(false);
		expect(welcomeCouponOnOffer(welcome({ validUntil: '2026-12-22T00:00:00Z' }), NOW)).toBe(false);
		const lastDay = welcome({ validUntil: '2026-12-23T18:29:00.000Z' });
		expect(welcomeCouponOnOffer(lastDay, '2026-12-23T18:29:59.999Z')).toBe(true);
		expect(welcomeCouponOnOffer(lastDay, '2026-12-23T18:30:00.000Z')).toBe(false);
		expect(
			welcomeCouponOnOffer(
				welcome({ validFrom: '2026-12-01T00:00:00Z', validUntil: '2027-01-01T00:00:00Z' }),
				NOW,
			),
		).toBe(true);
		expect(welcomeCouponOnOffer({ ...welcome({ totalUses: 10 }), usedCount: 10 }, NOW)).toBe(false);
		expect(welcomeCouponOnOffer({ ...welcome({ totalUses: 10 }), usedCount: 9 }, NOW)).toBe(true);
		expect(welcomeCouponOnOffer(welcome({ totalUses: 10 }), NOW)).toBe(true);
	});
});

describe('the newsletter messages on Settings › Communications', () => {
	it('send under the newsletter row', () => {
		expect(communicationUseForTemplate('newsletter_issue')).toBe('newsletter');
		expect(communicationUseForTemplate('newsletter_confirm')).toBe('newsletter');
	});
});

describe('consent store refusals', () => {
	it('name a repeated request and a record that lost the race', async () => {
		const { ConsentRecordTakenError, RepeatedConsentRequestError } = await import('../src/index.js');
		const repeated = new RepeatedConsentRequestError('rk_1');
		expect(repeated).toMatchObject({ name: 'RepeatedConsentRequestError', requestKey: 'rk_1' });
		expect(new ConsentRecordTakenError().name).toBe('ConsentRecordTakenError');
		const { WelcomeCouponTakenError } = await import('../src/index.js');
		expect(new WelcomeCouponTakenError().name).toBe('WelcomeCouponTakenError');
	});
});
