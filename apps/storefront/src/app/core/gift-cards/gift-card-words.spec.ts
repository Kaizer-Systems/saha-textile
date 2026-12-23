import { describe, expect, it } from 'vitest';

import {
	addRefusalWords,
	amountChips,
	amountProblemOf,
	artSrcset,
	artUrl,
	bagLineKey,
	bagLineParams,
	clockTime,
	currencySign,
	daysLeft,
	drawChip,
	lotChip,
	monthYear,
	orderGiftWords,
	refusalParams,
	rupees2,
	sendAtOf,
	sendMoment,
	shortDay,
	signedRupees2,
	statementAmount,
	todayInIndia,
	typedCode,
	wholeMoney,
} from './gift-card-words';

import type { CartGiftCard, GiftCardArtSize } from '@saha-textile/contracts';

const refusal = (code: string, params?: unknown) => ({ error: { error: { issues: [{ code, params }] } } });

describe('gift card words on the shop', () => {
	it('writes money as the pictures do', () => {
		expect(wholeMoney(5000)).toBe('₹5,000');
		expect(wholeMoney(250000, 'INR', '₹')).toBe('₹2,50,000');
		expect(wholeMoney(1200, 'GBP', '£')).toBe('£1,200');
		expect(rupees2(3200)).toBe('₹3,200.00');
		expect(signedRupees2(1200)).toBe('+ ₹1,200.00');
		expect(signedRupees2(-3000)).toBe('− ₹3,000.00');
		expect(currencySign('GBP')).toBe('£');
		expect(currencySign('INR')).toBe('₹');
	});

	it('offers the settings’ amounts in rupees, and four hundreds of another currency within the range', () => {
		const page = { amountsINR: [1000, 2500, 5000], minINR: 500, maxINR: 50_000 };
		expect(amountChips(page, 'INR', 1)).toEqual([1000, 2500, 5000]);
		expect(amountChips(page, 'GBP', 0.0094)).toEqual([100, 200, 300, 400]);
		expect(amountChips({ ...page, minINR: 50, maxINR: 20_000 }, 'GBP', 0.0094)).toEqual([100]);
		expect(amountChips({ ...page, maxINR: 5_000 }, 'GBP', 0.0094)).toEqual([]);
	});

	it('says why an amount can’t be a card: missing, not hundreds, or out of range', () => {
		const page = { minINR: 500, maxINR: 50_000 };
		expect(amountProblemOf(null, 'INR', 1, page)?.key).toBe('gc_amount_needed');
		expect(amountProblemOf(Number.NaN, 'INR', 1, page)?.key).toBe('gc_amount_needed');
		expect(amountProblemOf(0, 'INR', 1, page)?.key).toBe('gc_amount_needed');
		expect(amountProblemOf(2550, 'INR', 1, page)).toEqual({
			key: 'gc_amount_hundreds',
			params: { below: '2500', above: '2600' },
		});
		expect(amountProblemOf(250.5, 'INR', 1, page)?.key).toBe('gc_amount_hundreds');
		expect(amountProblemOf(400, 'INR', 1, page)?.key).toBe('gc_amount_range');
		expect(amountProblemOf(60_000, 'INR', 1, page)?.key).toBe('gc_amount_range');
		expect(amountProblemOf(5000, 'INR', 1, page)).toBeNull();
		expect(amountProblemOf(100, 'GBP', 0.0094, page)).toBeNull();
		expect(amountProblemOf(1000, 'GBP', 0.0094, page)?.key).toBe('gc_amount_range');
	});

	it('takes the send moment in India time, and only a whole day and time', () => {
		expect(sendAtOf('2026-10-21', '08:00')).toBe('2026-10-21T02:30:00.000Z');
		expect(sendAtOf('', '08:00')).toBeNull();
		expect(sendAtOf('2026-10-21', '')).toBeNull();
	});

	it('writes days and moments in the page’s language', () => {
		expect(shortDay('2027-01-10', 'en')).toBe('10 Jan');
		expect(shortDay('2027-01-10', 'en', true)).toBe('10 Jan 2027');
		expect(shortDay('2027-01-10', 'bn', true)).toContain('2027');
		expect(sendMoment('2026-10-21T02:30:00.000Z', 'en')).toBe('21 Oct');
		expect(sendMoment('2026-10-21T02:30:00.000Z', 'bn')).toContain('21');
		expect(clockTime('2026-12-07T05:15:00Z', 'en')).toBe('10:45 am');
		expect(clockTime('2026-12-07T05:15:00Z', 'bn')).toContain('10');
	});

	it('writes a card’s last month as its code band does, from a day or a moment', () => {
		expect(monthYear('2027-12-07', 'en')).toBe('Dec 2027');
		// A moment late on the last day in India is still that day's month: only the day part is read.
		expect(monthYear('2027-12-31T23:30:00.000Z', 'en')).toBe('Dec 2027');
		expect(monthYear('2028-01-01', 'en')).toBe('Jan 2028');
		// বাংলা: the month by its full Bengali name, with English digits for the year.
		expect(monthYear('2027-12-07', 'bn')).toContain('ডিসেম্বর');
		expect(monthYear('2027-12-07', 'bn')).toContain('2027');
	});

	it('counts days to a lot’s last day and knows today in India', () => {
		const now = new Date('2026-12-07T20:00:00Z');
		expect(todayInIndia(now)).toBe('2026-12-08');
		expect(todayInIndia()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(daysLeft('2027-01-10', now)).toBe(33);
		expect(typeof daysLeft('2027-01-10')).toBe('number');
	});

	it('picks the art’s best size and lists a format’s sizes', () => {
		const sizes: GiftCardArtSize[] = [
			{ format: 'webp', width: 512, key: 'k', url: 'w512' },
			{ format: 'webp', width: 256, key: 'k', url: 'w256' },
			{ format: 'avif', width: 1024, key: 'k', url: 'a1024' },
		];
		expect(artUrl(sizes, 'webp', 300)).toBe('w512');
		expect(artUrl(sizes, 'webp', 2000)).toBe('w512');
		expect(artUrl(sizes, 'jpeg', 300)).toBe('');
		expect(artSrcset(sizes, 'webp')).toBe('w256 256w, w512 512w');
	});

	it('words the bag line by how the card goes', () => {
		const card = {
			amount: 5000,
			currency: 'INR',
			recipientName: 'Riya',
			sendAt: '2026-10-21T02:30:00.000Z',
			designName: 'Durga Puja',
			delivery: 'send',
		} as CartGiftCard;
		expect(bagLineKey(card)).toBe('gc_bag_line_date');
		expect(bagLineKey({ ...card, sendAt: null })).toBe('gc_bag_line_now');
		expect(bagLineKey({ ...card, delivery: 'self' })).toBe('gc_bag_line_self');
		expect(bagLineParams(card, '£', 'en')).toEqual({
			amount: '₹5,000',
			name: 'Riya',
			when: '21 Oct',
			design: 'Durga Puja',
		});
		expect(bagLineParams({ ...card, currency: 'GBP', amount: 100, sendAt: null }, '£', 'en')).toMatchObject({
			amount: '£100',
			when: '',
		});
	});

	it('reads a refusal’s figures, whatever shape the error has', () => {
		expect(refusalParams(refusal('gift_card_hundreds', { below: 2500, above: 2600 }))).toEqual({
			below: 2500,
			above: 2600,
		});
		expect(refusalParams(refusal('x', null))).toEqual({});
		expect(refusalParams({ error: {} })).toEqual({});
		expect(refusalParams(null)).toEqual({});
	});

	it('formats a code as it is typed, without putting back a deleted dash', () => {
		expect(typedCode('k9tm', false)).toBe('K9TM-');
		expect(typedCode('K9TM', true)).toBe('K9TM');
		expect(typedCode('k9tm 4wq2', true)).toBe('K9TM-4WQ2');
	});

	it('chips a lot and a draw by its state and kind', () => {
		const lot = { kind: 'loaded' as const, state: 'active' as const, expiresOn: '2027-01-10' };
		expect(lotChip(lot, 'en')).toEqual({ tone: '', key: 'gc_chip_expires', params: { day: '10 Jan 2027' } });
		expect(lotChip({ ...lot, kind: 'refund' }, 'en').tone).toBe('ok');
		expect(lotChip({ ...lot, state: 'used_up' }, 'en')).toEqual({
			tone: 'gone',
			key: 'gc_chip_used_up',
			params: {},
		});
		expect(lotChip({ ...lot, state: 'expired' }, 'en').key).toBe('gc_chip_expired');
		expect(lotChip({ ...lot, state: 'blocked' }, 'en').key).toBe('gc_chip_stopped');
		const now = new Date('2026-12-07T06:00:00Z');
		expect(drawChip({ kind: 'loaded', expiresOn: '2027-01-10' }, 'en', now)).toEqual({
			tone: '',
			key: 'gc_chip_expires_in',
			params: { day: '10 Jan', days: 34 },
		});
		expect(drawChip({ kind: 'refund', expiresOn: '2027-04-05' }, 'en')).toEqual({
			tone: 'ok',
			key: 'gc_chip_usable_until',
			params: { day: '5 Apr' },
		});
	});

	it('shows an added card’s balance on the statement, every other row as it moved', () => {
		expect(statementAmount({ kind: 'added', amountINR: 0, cardBalanceINR: 5000 })).toBe(5000);
		expect(statementAmount({ kind: 'spent', amountINR: -3000, cardBalanceINR: 2000 })).toBe(-3000);
	});

	it('words a refused code, with when adding opens again', () => {
		// Transloco answers the key itself for words it doesn't have.
		const t = (key: string, params?: Record<string, string | number>) =>
			key === 'gc_add_unknown' || key.startsWith('gc_add_gift_card')
				? `words:${key}${params?.['until'] ? `(${params['until']})` : ''}`
				: key;
		expect(addRefusalWords(t, refusal('gift_card_code_wrong'), 'en')).toBe('words:gc_add_gift_card_code_wrong');
		expect(addRefusalWords(t, refusal('gift_card_adding_paused', { until: '2026-12-07T05:15:00Z' }), 'en')).toBe(
			'words:gc_add_gift_card_adding_paused(10:45 am)',
		);
		expect(addRefusalWords(t, refusal('server_error'), 'en')).toBe('words:gc_add_unknown');
		expect(addRefusalWords(t, new Error('offline'), 'en')).toBe('words:gc_add_unknown');
	});

	it('words an order’s gift cards: paid, back and bought', () => {
		const words = orderGiftWords(
			{
				currency: 'GBP',
				giftCardPaid: [{ amountINR: 3000, last4s: ['7Q4R', '2KX9'] }],
				giftCardBack: [{ amountINR: 1200, until: '2027-04-05' }],
				giftCards: [
					{
						designName: 'Durga Puja',
						amount: 100,
						recipientName: 'Riya',
						delivery: 'send',
						sendAt: null,
						refunded: true,
					},
				],
			},
			'en',
		);
		expect(words).toEqual({
			paid: [{ amount: '₹3,000', cards: '7Q4R, 2KX9' }],
			back: [{ amount: '₹1,200', day: '5 Apr 2027' }],
			bought: [
				{
					key: 'gc_bag_line_now',
					params: { amount: '£100', name: 'Riya', when: '', design: 'Durga Puja' },
					refunded: true,
				},
			],
		});
		expect(orderGiftWords({ currency: 'INR' }, 'en')).toEqual({ paid: [], back: [], bought: [] });
	});
});
