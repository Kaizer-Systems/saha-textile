import { describe, expect, it } from 'vitest';

import { ReturnsService } from '../src/returns/returns.service';

/**
 * Brief 26 B13: a counter sale has no parcel; it is handed over at the counter, so it counts as delivered on the day
 * of its bill (India's day) and its return window opens then. A parcel's delivery still decides it when there is one;
 * an order that isn't a counter sale and has no delivered parcel has no window yet.
 */

/** Bill at 12:30 in Kolkata on 14 August 2026; seven days to return, the store's setting. */
const BILLED = '2026-08-14T07:00:00.000Z';

const parcel = (id: string, deliveredOn: string | null) => ({
	id,
	number: `P-${id}`,
	lineIds: [] as string[],
	courierName: 'DTDC',
	trackingNumber: '',
	shippedOn: '2026-08-15',
	deliveredOn,
	challans: [],
});

function view(
	order: { channel: string; createdAt?: string },
	shipments: ReturnType<typeof parcel>[],
	today: string,
	windowDays = 7,
) {
	const none = { listForOrder: async () => [] };
	const unused = {} as never;
	const service = new ReturnsService(
		{ findById: async (id: string) => ({ id, lines: [], createdAt: BILLED, ...order }) } as never,
		{ listByOrder: async () => shipments } as never,
		none as never,
		none as never,
		none as never,
		none as never,
		unused,
		unused,
		unused,
		unused,
		{ get: async () => ({ windowDays }) } as never,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		{ listByOrder: async () => [] } as never,
		unused,
		none as never,
	);
	return service.view('ord_1', today);
}

describe('a counter sale’s return window (B13)', () => {
	it('opens on the day of its bill, in India’s time, and closes after the store’s days', async () => {
		const last = await view({ channel: 'counter' }, [], '2026-08-21');
		expect([last.deliveredOn, last.windowEnds, last.windowOpen]).toEqual(['2026-08-14', '2026-08-21', true]);
		const after = await view({ channel: 'counter' }, [], '2026-08-22');
		expect([after.deliveredOn, after.windowOpen]).toEqual(['2026-08-14', false]);
		// Billed at 00:30 on 15 August in Kolkata (still the 14th in UTC): the 15th is its day.
		const late = await view({ channel: 'counter', createdAt: '2026-08-14T19:00:00.000Z' }, [], '2026-08-22');
		expect([late.deliveredOn, late.windowEnds, late.windowOpen]).toEqual(['2026-08-15', '2026-08-22', true]);
	});

	it('follows its latest delivered parcel when it has one', async () => {
		const sent = await view(
			{ channel: 'counter' },
			[parcel('a', '2026-08-18'), parcel('b', null), parcel('c', '2026-08-20')],
			'2026-08-25',
		);
		expect([sent.deliveredOn, sent.windowEnds, sent.windowOpen]).toEqual(['2026-08-20', '2026-08-27', true]);
	});

	it('leaves a shop order with no delivered parcel without a window', async () => {
		for (const shipments of [[], [parcel('a', null)]]) {
			const shop = await view({ channel: 'shop' }, shipments, '2026-08-15');
			expect([shop.deliveredOn, shop.windowEnds, shop.windowOpen]).toEqual([null, null, false]);
		}
	});
});
