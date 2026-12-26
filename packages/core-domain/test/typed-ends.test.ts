import type { ScheduleEntry, ShopEvent, ZoneRule } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { heldOfferSmsEventCheck } from '../src/consent/held-offer-sms';
import { earliestOpenEnd, endMoment, firstMomentAfter, indiaMoment, lastDayOf, lastMomentOf } from '../src/days/days';
import { dueTransition, nextBoundary, publicShopEvent, saleRunsAt, windowsOverlap } from '../src/events/index';
import {
	couponRefusal,
	welcomeCouponOnOffer,
	type CouponContext,
	type CouponDefinition,
} from '../src/orders/coupon-engine';
import { zonePriceFor, type ZoneForPricing, type ZoneLineFacts } from '../src/orders/zone-pricing';
import { nextContentChangeAt, shopSections } from '../src/page-builder/shop-layout';
import { layoutStatus, liveEntry, nextSwitchAt } from '../src/page-builder/schedule';

import { onEveryClock } from './every-zone';

/**
 * An end typed by a person, to the second: a sale that ends at 11:59 pm runs through that whole minute, and the price,
 * the coupon, the zone, the shop's countdown, the page and the offer SMS all stop at the same moment, midnight in India.
 */
const START = indiaMoment('2027-03-20', '10:00');
const just = (iso: string, ms: number) => new Date(Date.parse(iso) + ms);

const sale = (endsAt: string): ShopEvent =>
	({
		id: 'evt_1',
		type: 'sale',
		title: { en: 'Year-end sale' },
		message: { en: 'Up to 30% off' },
		startsAt: START,
		endsAt,
		status: 'live',
		showPopup: true,
		showCountdown: true,
		popupImageSide: 'right',
		linkHref: null,
	}) as unknown as ShopEvent;
const coupon = (validUntil: string) =>
	({
		enabled: true,
		newsletterWelcome: true,
		validFrom: START,
		validUntil,
		totalUses: null,
		channels: { shop: true, admin: true },
		audience: { kind: 'everyone' },
		usesPerCustomer: null,
	}) as unknown as CouponDefinition;
const zone = (validUntil: string): ZoneForPricing => ({
	retail: false,
	live: true,
	rules: [
		{
			id: 'z',
			name: 'z',
			enabled: true,
			when: null,
			scope: { tier: 'allProducts' },
			price: { kind: 'flatPrice', amountINR: 3_000, skuPrices: {} },
			rounding: 'none',
			floorINR: null,
			ceilingINR: null,
			minQuantityPerLine: null,
			validFrom: START,
			validUntil,
			addOns: false,
		} as ZoneRule,
	],
});
const facts: ZoneLineFacts = {
	productId: 'p1',
	sku: 'S1',
	categoryPaths: [],
	regularSellingINR: 10_000,
	currentSaleINR: null,
	mrpINR: 12_000,
	purchaseCostINR: 1_000,
	quantity: 1,
	metres: null,
	orderGoodsINR: 10_000,
};
const switched = (until: string): ScheduleEntry[] => [
	{ revisionId: 'everyday', layoutId: 'l1', from: '2026-11-01T00:00:00.000Z', until: null, by: null },
	{ revisionId: 'sale', layoutId: 'l2', from: START, until, by: null },
];
const section = (until: string) =>
	({ id: 's', type: 'newsletter', title: null, hidden: false, languages: 'all', from: null, until }) as never;

/** Everything that reads the end, asked at one moment: true while it still counts. */
function counts(end: string, now: Date): Record<string, boolean> {
	const context = { now: now.toISOString(), channel: 'shop' } as unknown as CouponContext;
	return {
		price: saleRunsAt(sale(end), now),
		clock: dueTransition(sale(end), now) === null,
		countdown: publicShopEvent(sale(end), 'en', now, []) !== null,
		coupon: couponRefusal(coupon(end), context) !== 'expired',
		welcome: welcomeCouponOnOffer(coupon(end), now.toISOString()),
		zone: zonePriceFor(zone(end), facts, now).trace.includes('rule:z'),
		page: liveEntry(switched(end), now)?.revisionId === 'sale',
		layout: layoutStatus('l2', switched(end), now).status === 'live',
		section: shopSections([section(end)], { locale: 'en', now, image: () => null }).length === 1,
		offer: heldOfferSmsEventCheck(sale(end), now) === null,
		query: end >= earliestOpenEnd(now).toISOString(),
	};
}
const all = (value: boolean) => Object.fromEntries(Object.keys(counts(START, new Date(START))).map((k) => [k, value]));

describe('an end typed by a person', () => {
	onEveryClock(() => {
		it.each([
			// 31 March, 11:59 pm: the year's last minute counts whole, and nothing of 1 April does.
			['2027-03-31', '23:59', '2027-03-31T18:30:00.000Z'],
			['2028-02-29', '23:59', '2028-02-29T18:30:00.000Z'],
			['2027-12-26', '23:59', '2027-12-26T18:30:00.000Z'],
			['2027-03-31', '05:59', '2027-03-31T00:30:00.000Z'],
			// Any other time is the moment itself.
			['2027-03-31', '18:00', '2027-03-31T12:30:00.000Z'],
			['2027-04-01', '00:00', '2027-03-31T18:30:00.000Z'],
			['2027-04-01', '05:29', '2027-03-31T23:59:00.000Z'],
		])('ends %s %s everywhere at %s', (day, time, over) => {
			const end = indiaMoment(day, time);
			expect(endMoment(end).toISOString()).toBe(over);
			expect(counts(end, just(over, -1))).toEqual(all(true));
			expect(counts(end, new Date(over))).toEqual(all(false));
			expect(nextBoundary(sale(end))).toBe(over);
			expect(publicShopEvent(sale(end), 'en', new Date(START), [])).toMatchObject({
				endsAt: end,
				countdownTo: over,
				stripUntil: over,
				popupUntil: over,
			});
			expect(nextSwitchAt(switched(end), new Date(START))?.toISOString()).toBe(over);
			expect(nextContentChangeAt([section(end)], new Date(START))?.toISOString()).toBe(over);
		});

		it('takes an end kept at 23:59:59 by an older form for the same minute', () => {
			expect(endMoment('2027-03-31T18:29:59.000Z').toISOString()).toBe('2027-03-31T18:30:00.000Z');
		});

		it('leaves an end the program set itself where it is ("End now" pressed at 11:59 pm and some seconds)', () => {
			for (const pressed of ['2027-03-31T18:29:10.123Z', '2027-03-31T18:29:59.001Z', '2027-03-31T18:29:00.001Z'])
				expect(endMoment(new Date(pressed)).toISOString()).toBe(pressed);
		});

		it('gives a query the same answer at every minute of an hour and around it', () => {
			const hour = Date.parse(indiaMoment('2027-03-31', '23:00'));
			for (let minute = -2; minute < 63; minute += 1)
				for (const ms of [0, 1, 29_500, 59_999]) {
					const now = new Date(hour + minute * 60_000 + ms);
					for (let typed = -3; typed < 64; typed += 1) {
						const end = new Date(hour + typed * 60_000);
						expect(end >= earliestOpenEnd(now)).toBe(now < endMoment(end));
					}
				}
		});
	});

	it('lets the next sale start at midnight without an overlap', () => {
		const first = { startsAt: START, endsAt: indiaMoment('2027-03-31', '23:59') };
		expect(windowsOverlap(first, { startsAt: indiaMoment('2027-04-01', '00:00'), endsAt: null })).toBe(false);
		expect(windowsOverlap(first, { startsAt: indiaMoment('2027-03-31', '23:59'), endsAt: null })).toBe(true);
	});
});

it('the last day an end still counts on is its own, and for an end at midnight the day before', () => {
	expect(lastDayOf(indiaMoment('2027-03-31', '23:59'))).toBe('2027-03-31');
	expect(lastDayOf(lastMomentOf('2027-03-31'))).toBe('2027-03-31');
	expect(lastDayOf(indiaMoment('2027-03-31', '18:00'))).toBe('2027-03-31');
	expect(lastDayOf(indiaMoment('2027-04-01', '00:00'))).toBe('2027-03-31');
	expect(lastDayOf(firstMomentAfter('2027-03-31'))).toBe('2027-03-31');
});
