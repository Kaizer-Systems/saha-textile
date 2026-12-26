import type { Order } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { bringOpenedOrdersToTheirOwnFigures } from '../src/migrations/open-orders-own-figures';
import { OrderModel } from '../src/models/order.model';
import { MongoAdminOrderRepository } from '../src/repositories/orders-build.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Release step 0130: an order that was kept open gets its own figures. The orders here hold what the API really wrote
 * before the fault was put right: opened with a ₹12,500 saree at ₹114.37 a pound and a 6% mark-up, then two cotton
 * sarees and three sets of three pieces added, and closed with ₹1,755 of delivery. Two runs at once write each once, a
 * second run changes nothing, and nothing in rupees that was asked, paid or due moves. On a test database only.
 */
describe.skipIf(!hasMongoEnv())('orders kept open before their totals followed their pieces (integration, rs0)', () => {
	const scope = runPrefix('s46_open');
	const at = '2026-12-20T06:00:00.000Z';
	const orders = new MongoAdminOrderRepository();
	const read = async (id: string) => (await orders.findById(`${scope}${id}`)) as Order;
	const line = (lineId: string, quantity: number, unitINR: number, totalINR: number, over: object = {}) => ({
		lineId,
		productId: `p_${lineId}`,
		variationId: null,
		title: { en: lineId },
		sku: lineId,
		quantity,
		unitPriceINR: unitINR,
		unitPricePaid: unitINR,
		lineTotalINR: totalINR,
		lineTotalPaid: totalINR,
		...over,
	});
	const set = (lineId: string, over: object = {}) => ({ role: 'piece', parentLineId: lineId, ...over });
	const added = [
		line('cotton', 2, 7_333, 14_666),
		line('set', 3, 0, 0, { role: 'bundle' }),
		line('set~saree', 3, 5_586.33, 16_758.99, set('set')),
		line('set~blouse', 3, 1_353.73, 4_061.19, set('set')),
		line('set~shawl', 3, 1_560.94, 4_682.82, set('set')),
	];
	const balance = {
		goodsINR: 52_669,
		couponINR: 0,
		shippingINR: 1_755,
		totalINR: 54_424,
		paidINR: 20_000,
		dueINR: 34_424,
		paidAheadINR: 0,
		refundedINR: 0,
		giftCardsINR: 0,
	};
	const silk = (paid: number) => line('silk', 1, 12_500, 12_500, { unitPricePaid: paid, lineTotalPaid: paid });
	const rate = (code: string, inrPerUnit: number, markupPercent: number) => ({
		code,
		rateFromINR: 1 / inrPerUnit,
		inrPerUnit,
		source: 'fetch',
		rateSetAt: null,
		markupPercent,
		pricedAt: at,
	});
	const base = {
		status: 'awaiting_payment',
		paymentStatus: 'part_paid',
		openedAt: at,
		wholeRupees: true,
		balance,
		revision: 4,
		createdAt: at,
	};
	const POUNDS = {
		...base,
		currency: 'GBP',
		currencyRecord: rate('GBP', 114.37, 6),
		lines: [silk(115.85), ...added],
		shipping: { value: 1_755, currency: 'INR', chargeINR: 1_755 },
		subtotalINR: 12_500,
		subtotalPaid: 115.85,
		totalINR: 12_617,
		totalPaid: 116.94,
	};
	const RUPEES = {
		...base,
		currency: 'INR',
		currencyRecord: rate('INR', 1, 0),
		lines: [silk(12_500), ...added],
		shipping: { value: 1_755, currency: 'INR', chargeINR: 1_755 },
		subtotalINR: 12_500,
		subtotalPaid: 12_500,
		totalINR: 12_617,
		totalPaid: 12_617,
	};
	/** Closed at its right totals; ₹14,666 of cotton sarees cancelled after that. */
	const CANCELLED = {
		...RUPEES,
		lines: RUPEES.lines.filter((row) => row.lineId !== 'cotton'),
		balance: { ...balance, goodsINR: 38_003, totalINR: 39_758, dueINR: 19_758 },
		subtotalINR: 52_669,
		subtotalPaid: 52_669,
		totalINR: 54_424,
		totalPaid: 54_424,
		history: [
			{
				at,
				by: null,
				byName: null,
				kind: 'lineRemoved',
				from: null,
				to: null,
				comment: null,
				messages: [],
				detail: { waiting: true, amountINR: 14_666 },
			},
		],
	};
	const kept: Record<string, object> = {
		pounds: POUNDS,
		rupees: RUPEES,
		// ₹300 more for a parcel sent separately, charged since: beside the total on every screen, never in it.
		split: { ...RUPEES, balance: { ...balance, shippingINR: 2_055, totalINR: 54_724, dueINR: 34_724 } },
		cancelled: CANCELLED,
		cancelledStale: {
			...CANCELLED,
			subtotalINR: 12_500,
			subtotalPaid: 12_500,
			totalINR: 12_617,
			totalPaid: 12_617,
		},
		// Closed with nothing added and the same delivery: only the delivery's currency is wrong.
		delivery: {
			...POUNDS,
			lines: [silk(115.85)],
			shipping: { value: 117, currency: 'INR', chargeINR: 117 },
			balance: { ...balance, goodsINR: 12_500, shippingINR: 117, totalINR: 12_617, dueINR: 0, paidINR: 12_617 },
		},
		noRate: { ...POUNDS, currencyRecord: undefined },
		noBalance: { ...RUPEES, balance: undefined },
		placedAtOnce: { ...RUPEES, openedAt: null },
	};
	const all = async () =>
		Object.fromEntries(await Promise.all(Object.keys(kept).map(async (id) => [id, await read(id)])));

	beforeAll(async () => {
		await connectMongo();
		for (const [id, doc] of Object.entries(kept))
			await insertRaw(OrderModel, { _id: `${scope}${id}`, orderNumber: `${scope}${id}`, ...doc });
	});
	afterAll(async () => {
		await OrderModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await disconnectMongo();
	});

	it('gives each its own totals once, in both currencies, and leaves the right ones alone', async () => {
		const before = await all();
		const answers = await Promise.all([bringOpenedOrdersToTheirOwnFigures(), bringOpenedOrdersToTheirOwnFigures()]);
		const after = await all();

		// In pounds each piece and the delivery are at the rate it was opened at; the set's pieces add up to it.
		expect(after.pounds).toMatchObject({
			subtotalINR: 52_669,
			subtotalPaid: 488.15,
			totalINR: 54_424,
			totalPaid: 504.41,
			shipping: { value: 16.27, currency: 'GBP', chargeINR: 1_755 },
			revision: 5,
		});
		expect(after.pounds.lines.map((row: Order['lines'][number]) => [row.unitPricePaid, row.lineTotalPaid])).toEqual(
			[
				[115.85, 115.85],
				[67.96, 135.93],
				[0, 0],
				[51.78, 155.33],
				[12.55, 37.64],
				[14.47, 43.4],
			],
		);
		expect(after.rupees).toMatchObject({
			subtotalINR: 52_669,
			subtotalPaid: 52_669,
			totalINR: 54_424,
			totalPaid: 54_424,
			revision: 5,
		});
		expect(after.rupees.lines).toEqual(before.rupees.lines);
		expect(after.rupees.shipping).toEqual(before.rupees.shipping);
		expect(after.split).toMatchObject({ totalINR: 54_424, totalPaid: 54_424 });
		expect(after.cancelledStale).toMatchObject({ subtotalINR: 38_003, totalINR: 39_758, totalPaid: 39_758 });
		expect(after.delivery).toMatchObject({
			totalINR: 12_617,
			totalPaid: 116.94,
			shipping: { value: 1.08, currency: 'GBP' },
		});
		// Nothing that was asked, paid or due moves on any of them.
		for (const id of Object.keys(kept)) expect(after[id].balance, id).toEqual(before[id].balance);
		for (const id of ['cancelled', 'noRate', 'noBalance', 'placedAtOnce'])
			expect(after[id], id).toEqual(before[id]);

		const said = answers.join(' ');
		expect(said).toContain(`${scope}pounds (₹12617 → ₹54424, GBP 116.94 → 504.41)`);
		expect(said).toContain(`${scope}rupees (₹12617 → ₹54424)`);
		expect(said).toContain(`${scope}noRate`);
		for (const id of ['cancelled ', 'noBalance', 'placedAtOnce']) expect(said).not.toContain(`${scope}${id}`);

		await bringOpenedOrdersToTheirOwnFigures();
		expect(await all()).toEqual(after);
	});
});
