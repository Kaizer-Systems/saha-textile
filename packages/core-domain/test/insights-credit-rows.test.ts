import type { CreditNoteLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	buildCreditRows,
	creditPartOf,
	type InsightCreditNote,
	type InsightCreditSums,
	insightProfit,
	type InsightSalesRow,
	PIECES_CANCELLED_REASON,
} from '../src';

/**
 * The money truth table of Business Insights' profit: every credit note is taken off once, with the GST and the cost
 * that went back with it, and the steps add up to the profit.
 *
 * The sale behind every case: order o1, line l1, two sarees at ₹5,250 each (₹10,500, GST ₹500 inside), cost ₹2,600 each.
 */

const sale = (lineId = 'l1'): InsightSalesRow =>
	({
		key: `o1:${lineId}`,
		date: '2031-03-10',
		dims: { orderId: 'o1', lineId, state: 'WB', productId: 'p1' },
		metrics: { sales: 10500, gst: 500, cost: 5200, quantity: 2 },
	}) as unknown as InsightSalesRow;

const sales = new Map([[sale().key, sale()]]);

const noteLine = (over: Partial<CreditNoteLine> = {}): CreditNoteLine => ({
	lineId: 'l1',
	sku: 'BAN-1',
	title: 'Red Katan Banarasi',
	hsn: '5007',
	quantity: 1,
	unit: 'PCS',
	unitPriceINR: 5250,
	ratePercent: 5,
	taxableINR: 5000,
	cgstINR: 125,
	sgstINR: 125,
	igstINR: 0,
	totalINR: 5250,
	outcome: 'restock',
	unitCostINR: 2600,
	layerId: null,
	holdId: null,
	delivery: false,
	note: '',
	...over,
});

const note = (over: Partial<InsightCreditNote> = {}): InsightCreditNote => ({
	id: 'cn1',
	status: 'issued',
	kind: 'goods_returned',
	reason: 'Did not like the colour',
	date: '2031-03-20',
	orderId: 'o1',
	debitNoteId: null,
	lines: [noteLine()],
	courierClaim: null,
	...over,
});

describe('creditPartOf', () => {
	it('reads each kind of note as what the money went back for', () => {
		expect(creditPartOf(note())).toBe('returned');
		expect(creditPartOf(note({ kind: 'price_adjustment' }))).toBe('price_cut');
		expect(creditPartOf(note({ kind: 'undelivered' }))).toBe('undelivered');
		expect(creditPartOf(note({ kind: 'lost_in_transit' }))).toBe('undelivered');
	});

	it('gives nothing for pieces cancelled before they left: the order no longer holds them', () => {
		expect(creditPartOf(note({ kind: 'not_sent' }))).toBeNull();
		expect(
			creditPartOf(note({ kind: 'price_adjustment', lines: [noteLine({ piecesCancelled: 1, outcome: null })] })),
		).toBeNull();
		expect(creditPartOf(note({ kind: 'price_adjustment', reason: PIECES_CANCELLED_REASON }))).toBeNull();
	});
});

describe('buildCreditRows', () => {
	it('a saree back on the shelf: its price, its GST and its cost, on the note\u2019s day', () => {
		expect(buildCreditRows([note()], sales)).toEqual([
			{
				key: 'cn1:l1',
				date: '2031-03-20',
				dims: { ...sale().dims, part: 'returned' },
				metrics: { credited: 5250, gst: 250, cost: 2600, claims: 0, delivery: 0 },
			},
		]);
	});

	it.each([
		['restock', 2600],
		['damaged', 2600],
		['write_off', 0],
		[null, 0],
	] as const)('a piece that ends as %s brings %d of cost back', (outcome, cost) => {
		const [row] = buildCreditRows([note({ lines: [noteLine({ outcome })] })], sales);
		expect(row?.metrics.cost).toBe(cost);
	});

	it('a commercial note gives the money back and lowers no GST, on the goods or on the delivery', () => {
		const delivery = noteLine({ lineId: 'delivery', delivery: true, outcome: null, igstINR: 5, totalINR: 105 });
		const lines = [noteLine(), { ...delivery, cgstINR: 0, sgstINR: 0 }];
		const given = (commercial: boolean) =>
			buildCreditRows([note({ commercial, lines })], sales).map(({ metrics }) => [
				metrics.credited,
				metrics.gst,
				metrics.delivery,
			]);
		expect(given(false)).toEqual([
			[5250, 250, 0],
			[0, 0, 100],
		]);
		// The ₹250 on the saree and the ₹5 on the delivery stay paid: ₹255 less profit than a note in time.
		expect(given(true)).toEqual([
			[5250, 0, 0],
			[0, 0, 105],
		]);
	});

	it('a piece sold with no recorded cost brings back the cost the sale was charged', () => {
		const [row] = buildCreditRows([note({ lines: [noteLine({ unitCostINR: null })] })], sales);
		expect(row?.metrics.cost).toBe(2600);
	});

	it('a price agreed lower gives money and GST back, and no cost', () => {
		const lower = noteLine({
			outcome: null,
			unitCostINR: null,
			taxableINR: 400,
			cgstINR: 10,
			sgstINR: 10,
			totalINR: 420,
		});
		const [row] = buildCreditRows([note({ kind: 'price_adjustment', lines: [lower] })], sales);
		expect(row?.dims.part).toBe('price_cut');
		expect(row?.metrics).toEqual({ credited: 420, gst: 20, cost: 0, claims: 0, delivery: 0 });
	});

	it('a parcel that came back undelivered: both sarees, with their cost, and the delivery given back on its own', () => {
		const rows = buildCreditRows(
			[
				note({
					kind: 'undelivered',
					lines: [
						noteLine({
							quantity: 2,
							taxableINR: 10000,
							cgstINR: 0,
							sgstINR: 0,
							igstINR: 500,
							totalINR: 10500,
						}),
						// ₹105 of delivery at 5%: ₹100 was the shop's.
						noteLine({
							lineId: 'delivery',
							delivery: true,
							outcome: null,
							cgstINR: 0,
							sgstINR: 0,
							igstINR: 5,
							totalINR: 105,
						}),
					],
				}),
			],
			sales,
		);
		expect(rows.map((row) => [row.key, row.date, row.metrics])).toEqual([
			['cn1:l1', '2031-03-20', { credited: 10500, gst: 500, cost: 5200, claims: 0, delivery: 0 }],
			['cn1:delivery', '2031-03-20', { credited: 0, gst: 0, cost: 0, claims: 0, delivery: 100 }],
		]);
	});

	it('a parcel the courier lost: no cost comes back, and its payment is a row of its own on the day it came', () => {
		const rows = buildCreditRows(
			[
				note({
					kind: 'lost_in_transit',
					lines: [noteLine({ outcome: 'write_off' })],
					courierClaim: {
						amountINR: 2000,
						receivedOn: '2031-04-05',
						ledgerId: 'bank',
						reference: 'CLM-1',
						voucherId: 'jv1',
						at: '2031-04-05T10:00:00.000Z',
						by: null,
					},
				}),
			],
			sales,
		);
		expect(rows.map((row) => [row.key, row.date, row.metrics])).toEqual([
			['cn1:l1', '2031-03-20', { credited: 5250, gst: 250, cost: 0, claims: 0, delivery: 0 }],
			['cn1:claim', '2031-04-05', { credited: 0, gst: 0, cost: 0, claims: 2000, delivery: 0 }],
		]);
	});

	it.each([
		['a draft', { status: 'draft' as const }],
		['a cancelled note', { status: 'cancelled' as const }],
		['a note a debit note undid', { debitNoteId: 'dn1' }],
		['a note for pieces not sent', { kind: 'not_sent' as const }],
		['a note of another order', { orderId: 'o2' }],
	])('%s gives no row', (_name, over) => {
		expect(buildCreditRows([note(over)], sales)).toEqual([]);
	});

	it('two notes on one line are two rows, each once', () => {
		const rows = buildCreditRows([note(), note({ id: 'cn2', date: '2031-03-25' })], sales);
		expect(rows.map((row) => row.key)).toEqual(['cn1:l1', 'cn2:l1']);
	});
});

describe('insightProfit', () => {
	const input = (credits: InsightCreditSums[]) => ({
		sales: 10500,
		gst: 500,
		cost: 5200,
		credits,
		delivery: 200,
		couriers: 150,
		fees: 210,
		packing: 40,
		running: 1000,
	});
	const added = (steps: ReturnType<typeof insightProfit>) =>
		steps.paid -
		steps.returns -
		steps.priceCuts -
		steps.undelivered -
		steps.gst -
		steps.cost +
		steps.delivery -
		steps.couriers -
		steps.fees -
		steps.packing -
		steps.running;

	it('nothing given back: sales less GST, cost and the running of the shop', () => {
		const steps = insightProfit(input([]));
		// 10,500 − 500 − 5,200 + 200 of delivery − 150 − 210 − 40 − 1,000
		expect(steps).toMatchObject({ returns: 0, priceCuts: 0, undelivered: 0, gst: 500, cost: 5200, profit: 3600 });
	});

	it.each([
		// One saree back on the shelf: 5,250 back, 250 of GST and 2,600 of cost with it. Profit falls by 2,400.
		[
			'a saree returned to the shelf',
			[{ part: 'returned', credited: 5250, gst: 250, cost: 2600, claims: 0, delivery: 0 }],
			1200,
		],
		// The same saree written off: its cost stays spent. Profit falls by 5,000.
		[
			'a saree returned and written off',
			[{ part: 'returned', credited: 5250, gst: 250, cost: 0, claims: 0, delivery: 0 }],
			-1400,
		],
		// ₹420 off the price: 400 of it was the shop's.
		['a price cut', [{ part: 'price_cut', credited: 420, gst: 20, cost: 0, claims: 0, delivery: 0 }], 3200],
		// The whole parcel back undelivered: only the shop's running costs are left.
		[
			'a parcel back undelivered',
			[{ part: 'undelivered', credited: 10500, gst: 500, cost: 5200, claims: 0, delivery: 0 }],
			-1200,
		],
		// One saree lost, the courier paid ₹2,000 for it.
		[
			'a lost parcel with its claim',
			[{ part: 'undelivered', credited: 5250, gst: 250, cost: 0, claims: 2000, delivery: 0 }],
			600,
		],
	] as const)('%s', (_name, credits, profit) => {
		const steps = insightProfit(input(credits.map((row) => ({ ...row }))));
		expect(steps.profit).toBe(profit);
		expect(added(steps)).toBe(steps.profit);
	});

	it('each part lands in its own step, and GST and cost come off once for all of them', () => {
		const steps = insightProfit(
			input([
				{ part: 'returned', credited: 5250, gst: 250, cost: 2600, claims: 0, delivery: 0 },
				{ part: 'price_cut', credited: 420, gst: 20, cost: 0, claims: 0, delivery: 0 },
				{ part: 'undelivered', credited: 1050, gst: 50, cost: 0, claims: 300, delivery: 60 },
			]),
		);
		expect(steps).toEqual({
			paid: 10500,
			returns: 5250,
			priceCuts: 420,
			undelivered: 750,
			gst: 180,
			cost: 2600,
			// ₹200 charged, 60 of it given back.
			delivery: 140,
			couriers: 150,
			fees: 210,
			packing: 40,
			running: 1000,
			// 10,500 − 5,250 − 420 − 750 − 180 − 2,600 + 140 − 150 − 210 − 40 − 1,000
			profit: 40,
		});
		expect(added(steps)).toBe(steps.profit);
	});
});

describe('a piece whose sale kept no count', () => {
	it('comes back at no cost when neither the note nor the sale knows one', () => {
		const none = { ...sale(), metrics: { ...sale().metrics, quantity: 0 } } as InsightSalesRow;
		const [row] = buildCreditRows(
			[note({ lines: [noteLine({ unitCostINR: null })] })],
			new Map([[none.key, none]]),
		);
		expect(row?.metrics).toMatchObject({ credited: 5_250, gst: 250, cost: 0 });
	});
});
