import { Product, ShopEvent } from '@saha-textile/contracts';
import { financialYearOfDay } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { paypalDisputeNotice } from '../src/disputes/paypal-dispute-notice';
import { EventProductsService } from '../src/events/event-products.service';
import { SetOffService } from '../src/returns/set-off.service';

/**
 * A day the API keeps is the day in India. India is 5½ hours ahead of UTC, so from 18:30 UTC to midnight the two
 * differ: each moment below is checked on both sides of 18:30 UTC (midnight in India) and of 00:00 UTC (05:30).
 */
const MOMENTS: ReadonlyArray<[words: string, at: string, day: string]> = [
	['the last minute of the books year', '2027-03-31T18:29:59.999Z', '2027-03-31'],
	['the first minute of the next books year', '2027-03-31T18:30:00.000Z', '2027-04-01'],
	['05:29 on 1 April', '2027-03-31T23:59:59.999Z', '2027-04-01'],
	['05:30 on 1 April', '2027-04-01T00:00:00.000Z', '2027-04-01'],
	['the last minute of a quarter', '2026-12-31T18:29:59.999Z', '2026-12-31'],
	['the first minute of a quarter', '2026-12-31T18:30:00.000Z', '2027-01-01'],
	['the last minute of a month', '2027-02-28T18:29:59.999Z', '2027-02-28'],
	['the first minute of a month', '2027-02-28T18:30:00.000Z', '2027-03-01'],
];

afterEach(() => vi.useRealTimers());

describe('a set-off’s payment is received on the day in India', () => {
	async function receivedOn(at: string): Promise<unknown> {
		const settled: Array<Record<string, unknown>> = [];
		const service = new SetOffService(
			{
				findById: async () => ({ id: 'ord_x', buyer: { name: 'Bose Boutique', businessId: 'biz_1' } }),
				listOpenOnAccount: async () => [{ orderId: 'ord_b', orderNumber: 'ST-B', dueINR: 3_000, dueOn: null }],
			} as never,
			{ listForOrder: async () => [{ status: 'issued', number: 'INV/1', date: '2026-11-02' }] } as never,
			{ listByOrder: async () => [] } as never,
			{ getFeatures: async () => null } as never,
			{
				settleFromReceipt: async (_order: string, share: Record<string, unknown>) => void settled.push(share),
			} as never,
		);
		await service.apply('ord_x', 2_000, 'CN/1', { id: 'adm_1', name: null }, {} as never, new Date(at));
		return settled[0]?.['receivedOn'];
	}

	it.each(MOMENTS)('%s (%s)', async (_words, at, day) => {
		expect(await receivedOn(at)).toBe(day);
	});

	it('so ₹2,000 set off at 02:00 on 1 April is money of the new books year', async () => {
		const day = (await receivedOn('2027-03-31T20:30:00.000Z')) as string;
		expect(financialYearOfDay(day, 4).label).toBe('2027-28');
	});
});

describe('a PayPal dispute is opened on the day in India', () => {
	const event = (create_time?: string) => ({
		event_type: 'CUSTOMER.DISPUTE.CREATED',
		resource: {
			dispute_id: 'PP-D-1',
			dispute_amount: { currency_code: 'USD', value: '120.50' },
			disputed_transactions: [{ seller_transaction_id: 'CAP-9' }],
			...(create_time === undefined ? {} : { create_time }),
		},
	});
	const later = new Date('2027-05-10T08:00:00.000Z');

	it.each(MOMENTS)('%s (%s), by PayPal’s own time', (_words, at, day) => {
		expect(paypalDisputeNotice(event(at), later)?.openedOn).toBe(day);
	});

	it.each(MOMENTS)('%s (%s), by our own clock when PayPal gives no time', (_words, at, day) => {
		expect(paypalDisputeNotice(event(), new Date(at))?.openedOn).toBe(day);
	});

	it('reads a time written with another zone’s offset, and takes our own day for one that is no time', () => {
		// 21:00 in New York (UTC−4) on 31 March is 06:30 on 1 April in India.
		expect(paypalDisputeNotice(event('2027-03-31T21:00:00.000-04:00'), later)?.openedOn).toBe('2027-04-01');
		expect(paypalDisputeNotice(event('soon'), later)?.openedOn).toBe('2027-05-10');
	});

	it('is never a day still to come, when PayPal’s clock runs ahead of ours', () => {
		// 23:59 on 9 May in India; PayPal already has two minutes past midnight.
		const now = new Date('2027-05-09T18:29:00.000Z');
		expect(paypalDisputeNotice(event('2027-05-09T18:32:00.000Z'), now)?.openedOn).toBe('2027-05-09');
	});
});

describe('a sale made from the product list is named by the day in India', () => {
	it.each(MOMENTS)('%s (%s)', async (_words, at, day) => {
		vi.useFakeTimers({ now: new Date(at) });
		const create = vi.fn(async (write: Record<string, unknown>) => ({ ...write, id: 'evt_9', status: 'draft' }));
		const saree = Product.parse({
			id: 'p_plain',
			type: 'simple',
			sku: 'S-1',
			title: { en: 'Tant saree' },
			slug: 'tant-saree',
			basePriceINR: 1000,
			media: { gallery: [], compound: [], altOverrides: {} },
			status: 'live',
		});
		const service = new EventProductsService(
			{ create } as never,
			{ salePrices: async (_event: ShopEvent) => [], overlaps: async () => [] } as never,
			{ thumbnailsFor: async () => new Map() } as never,
			{ findById: async () => saree } as never,
			{ listForProducts: async () => [] } as never,
		);
		await service.addProducts(
			{
				eventId: null,
				dryRun: false,
				lines: [{ productId: 'p_plain', rule: { kind: 'percent', value: 10, skuPrices: {} } }],
			} as never,
			{ userId: 'adm_1', permissions: ['event.create'] } as never,
		);
		expect(create.mock.calls[0]?.[0]).toMatchObject({ name: `Sale from the product list · ${day}` });
	});
});
