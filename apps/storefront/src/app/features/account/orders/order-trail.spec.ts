import { describe, expect, it } from 'vitest';

import { orderMoney, parcelPill, roundOffMoney } from './order-money';
import { parcelBlocks } from './order-parcels';
import { lineParts, notSentKey, piecesNotSent } from './order-trail';

import type { ShopOrderLine, ShopOrderView } from '@saha-textile/contracts';

/** Order to Invoice brief, picture 6: what the buyer reads of pieces that couldn't be sent. */

const line = (over: Partial<ShopOrderLine> = {}) =>
	({ lineId: 'l1', quantity: 3, lineTotal: 4_500, ...over }) as ShopOrderLine;
type TrailRow = NonNullable<ShopOrderLine['trail']>[number];
const row = (over: Partial<TrailRow>) =>
	({ part: 'sent', quantity: 2, total: 3_000, ofOrdered: 3, reasons: [], ...over }) as TrailRow;

describe('an order line’s rows', () => {
	it('is one row while every piece goes, or on an older answer with no trail', () => {
		const whole = [{ key: 'l1', left: false, quantity: 3, total: 4_500, ofOrdered: null, reason: null }];
		expect(lineParts(line())).toEqual(whole);
		expect(lineParts(line({ trail: [] }))).toEqual(whole);
	});

	it('is two rows when some pieces couldn’t be sent: each with its own key, share and reason', () => {
		const parts = lineParts(
			line({
				trail: [row({}), row({ part: 'left_out', quantity: 1, total: 1_500, reasons: ['damaged', 'stained'] })],
			}),
		);
		expect(parts).toEqual([
			{ key: 'l1:sent', left: false, quantity: 2, total: 3_000, ofOrdered: 3, reason: null },
			{ key: 'l1:left_out', left: true, quantity: 1, total: 1_500, ofOrdered: 3, reason: 'damaged' },
		]);
		expect(parts.reduce((sum, part) => sum + part.total, 0)).toBe(4_500);
	});

	it('says how many of the line couldn’t be sent and why, by what is known', () => {
		expect(notSentKey({ ofOrdered: 3, reason: 'damaged' })).toBe('my_order_not_sent_of_why');
		expect(notSentKey({ ofOrdered: 3, reason: null })).toBe('my_order_not_sent_of');
		expect(notSentKey({ ofOrdered: null, reason: 'stained' })).toBe('my_order_not_sent_why');
		expect(notSentKey({ ofOrdered: null, reason: null })).toBe('my_order_not_sent');
	});

	it('counts the pieces that couldn’t be sent over every line', () => {
		expect(
			piecesNotSent([
				line(),
				line({ trail: [row({}), row({ part: 'left_out', quantity: 1 })] }),
				line({ trail: [row({ part: 'left_out', quantity: 2, ofOrdered: null })] }),
			]),
		).toBe(3);
		expect(piecesNotSent([])).toBe(0);
	});
});

describe('the order page’s money and parcels', () => {
	it('writes the Round off row with its sign, always in rupees (picture 26)', () => {
		expect(roundOffMoney(-0.25)).toBe('− ₹ 0.25');
		expect(roundOffMoney(0.1)).toBe('+ ₹ 0.10');
	});

	it('writes an amount with its code when the currency is not one the browser knows', () => {
		expect(orderMoney(12.5, 'NOT-A-CODE')).toBe('NOT-A-CODE 12.50');
	});

	it('gives each parcel the pill of where it ended', () => {
		expect((['delivered', 'returned', 'lost', 'shipped', 'out_for_delivery'] as const).map(parcelPill)).toEqual([
			'delivered',
			'cancelled',
			'cancelled',
			'processing',
			'processing',
		]);
	});

	it('says a parcel came back or was lost on its own day, and the day it left while that day is not known', () => {
		const parcel = (status: string, over: object = {}) => ({
			number: `ST-1/${status}`,
			status,
			courierName: 'Courier',
			trackingNumber: 'T1',
			trackingUrl: null,
			shippedOn: '2026-11-20',
			deliveredOn: null,
			endedOn: null,
			items: 1,
			pieces: [],
			...over,
		});
		const order = {
			parcels: [
				parcel('delivered', { deliveredOn: '2026-11-22' }),
				parcel('returned', { endedOn: '2026-11-24' }),
				parcel('lost', { endedOn: '2026-11-25' }),
				parcel('returned'),
				parcel('lost'),
			],
			orderItems: 5,
			shippedItems: 5,
		} as unknown as ShopOrderView;
		expect(parcelBlocks(order).map(({ at, ended, day }) => [at, ended, day?.key, day?.date])).toEqual([
			[2, false, 'my_order_parcel_delivered_on', '2026-11-22'],
			[0, true, 'my_order_parcel_returned_on', '2026-11-24'],
			[0, true, 'my_order_parcel_lost_on', '2026-11-25'],
			[0, true, 'my_order_parcel_shipped_on', '2026-11-20'],
			[0, true, 'my_order_parcel_shipped_on', '2026-11-20'],
		]);
	});
});
