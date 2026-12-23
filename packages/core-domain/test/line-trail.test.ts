import type { Order, OrderLine, OrderLinePieceOutcome } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { lineTrail, replacedByOrders, trailOf } from '../src/orders/line-trail';

/**
 * "Nothing is lost from an order" (Order to Invoice brief, pictures 5 and 6): the money of a line shown in two rows.
 * Whatever the price, the quantity and the pieces left out, the two rows add up to the line's own totals to the
 * paisa, in rupees and in the currency paid, and the pieces add up to the quantity ordered.
 */

const out = (quantity: number, reason: OrderLinePieceOutcome['reason'] = 'damaged'): OrderLinePieceOutcome => ({
	quantity,
	reason,
	comment: '',
	photoAssetIds: [],
	noteNumber: 'SN/26-27/000006',
	at: '2026-12-22T07:20:00.000Z',
	by: null,
	replacedByOrderNumber: null,
});

const line = (over: Partial<OrderLine>): OrderLine =>
	({
		lineId: 'l1',
		productId: 'prd_1',
		variationId: null,
		title: { en: 'Blush Pink Georgette Saree' },
		sku: 'GEOR-PNK-05',
		quantity: 3,
		unitPriceINR: 1800,
		unitPricePaid: 1800,
		lineTotalINR: 5400,
		lineTotalPaid: 5400,
		role: 'product',
		parentLineId: null,
		...over,
	}) as OrderLine;

const paise = (amount: number): number => Math.round(amount * 100);

describe('lineTrail: a line with nothing left out', () => {
	it('is one row, whole, with no "of ordered"', () => {
		const rows = lineTrail({ lines: [line({})] });
		expect(rows).toEqual([
			{
				lineId: 'l1',
				part: 'going',
				quantity: 3,
				ofOrdered: null,
				totalINR: 5400,
				totalPaid: 5400,
				leftOut: [],
				swapped: [],
				invoiced: false,
			},
		]);
	});

	it('says it is invoiced when the line is on an issued tax invoice, and carries its swapped pieces', () => {
		const swapped = [out(1, 'stained')];
		const rows = lineTrail(
			{ lines: [line({ quantity: 1, lineTotalINR: 2100, lineTotalPaid: 2100, swapped })] },
			new Map([['l1', 1]]),
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ part: 'going', quantity: 1, invoiced: true, swapped, totalINR: 2100 });
	});
});

describe('lineTrail: the picture’s order (3 sarees at ₹1,800, 1 left out)', () => {
	const rows = lineTrail({ lines: [line({ leftOut: [out(1)] })] }, new Map([['l1', 2]]));

	it('shows 2 of 3 going for ₹3,600 and 1 of 3 left out for ₹1,800', () => {
		expect(rows.map((row) => [row.part, row.quantity, row.ofOrdered, row.totalINR, row.totalPaid])).toEqual([
			['going', 2, 3, 3600, 3600],
			['left_out', 1, 3, 1800, 1800],
		]);
		expect(rows[0]?.invoiced).toBe(true);
		expect(rows[1]?.invoiced).toBe(false);
		expect(rows[1]?.leftOut).toHaveLength(1);
		expect(rows[0]?.leftOut).toEqual([]);
	});
});

describe('lineTrail: the two rows always add up to the line, to the paisa', () => {
	/** [quantity, pieces left out, line total in rupees, line total in the currency paid] */
	const cases: [number, number, number, number][] = [
		[3, 1, 5400, 5400],
		[3, 1, 1000, 1000], // ₹333.33 left out, ₹666.67 going
		[3, 2, 1000, 1000], // ₹666.67 left out, ₹333.33 going
		[7, 3, 999.99, 9.37], // a foreign order: each currency split by itself
		[2, 1, 0.01, 0.01], // one paisa: half up to the left-out row, nought going
		[6, 5, 12345.67, 148.15],
		[25, 12, 0, 0], // a free line
		[4, 1, 2499.5, 2499.5],
	];

	it.each(cases)('quantity %i, %i left out, ₹%d (paid %d)', (quantity, left, totalINR, totalPaid) => {
		const rows = lineTrail({
			lines: [line({ quantity, lineTotalINR: totalINR, lineTotalPaid: totalPaid, leftOut: [out(left)] })],
		});
		expect(rows.map((row) => row.part)).toEqual(['going', 'left_out']);
		expect(rows.reduce((sum, row) => sum + row.quantity, 0)).toBe(quantity);
		expect(rows.reduce((sum, row) => sum + paise(row.totalINR), 0)).toBe(paise(totalINR));
		expect(rows.reduce((sum, row) => sum + paise(row.totalPaid), 0)).toBe(paise(totalPaid));
		for (const row of rows) {
			expect(row.ofOrdered).toBe(quantity);
			expect(paise(row.totalINR)).toBeGreaterThanOrEqual(0);
			expect(paise(row.totalPaid)).toBeGreaterThanOrEqual(0);
			// Never a third decimal.
			expect(row.totalINR).toBe(paise(row.totalINR) / 100);
			expect(row.totalPaid).toBe(paise(row.totalPaid) / 100);
		}
	});

	it('the left-out share is rounded half up and the going row takes the rest', () => {
		const rows = lineTrail({ lines: [line({ lineTotalINR: 1000, lineTotalPaid: 1000, leftOut: [out(1)] })] });
		expect(rows.map((row) => row.totalINR)).toEqual([666.67, 333.33]);
		const paisa = lineTrail({
			lines: [line({ quantity: 2, lineTotalINR: 0.01, lineTotalPaid: 0.01, leftOut: [out(1)] })],
		});
		expect(paisa.map((row) => row.totalINR)).toEqual([0, 0.01]);
	});

	it('pieces left out by two checks are one left-out row with both reasons', () => {
		const rows = lineTrail({ lines: [line({ leftOut: [out(1, 'damaged'), out(1, 'missing')] })] });
		expect(rows.map((row) => [row.part, row.quantity, row.totalINR])).toEqual([
			['going', 1, 1800],
			['left_out', 2, 3600],
		]);
		expect(rows[1]?.leftOut.map((piece) => piece.reason)).toEqual(['damaged', 'missing']);
	});
});

describe('lineTrail: a line left out whole', () => {
	it('is one crossed-out row with the whole total and no "of ordered"', () => {
		const rows = lineTrail({ lines: [line({ leftOut: [out(3)] })] }, new Map());
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			part: 'left_out',
			quantity: 3,
			ofOrdered: null,
			totalINR: 5400,
			totalPaid: 5400,
		});
	});

	it('never counts more pieces left out than were ordered', () => {
		const rows = lineTrail({
			lines: [line({ quantity: 2, lineTotalINR: 3600, lineTotalPaid: 3600, leftOut: [out(5)] })],
		});
		expect(rows.map((row) => [row.part, row.quantity, row.totalINR])).toEqual([['left_out', 2, 3600]]);
	});
});

describe('lineTrail: several lines keep their order, and an order’s rows add up to its lines', () => {
	const lines = [
		line({ lineId: 'a', quantity: 1, lineTotalINR: 2100, lineTotalPaid: 2100 }),
		line({ lineId: 'b', leftOut: [out(1)] }),
		line({
			lineId: undefined,
			sku: 'OLD-SKU',
			quantity: 2,
			lineTotalINR: 501,
			lineTotalPaid: 501,
			leftOut: [out(1)],
		}),
	];
	const rows = lineTrail({ lines });

	it('lists each line’s rows together, going first', () => {
		expect(rows.map((row) => `${row.lineId}:${row.part}`)).toEqual([
			'a:going',
			'b:going',
			'b:left_out',
			'OLD-SKU:going',
			'OLD-SKU:left_out',
		]);
		expect(trailOf(rows, lines[1] as OrderLine).map((row) => row.quantity)).toEqual([2, 1]);
		expect(trailOf(rows, lines[2] as OrderLine).map((row) => row.totalINR)).toEqual([250.5, 250.5]);
	});

	it('adds up to the order’s goods', () => {
		const goods = lines.reduce((sum, row) => sum + paise(row.lineTotalINR), 0);
		expect(rows.reduce((sum, row) => sum + paise(row.totalINR), 0)).toBe(goods);
	});
});

describe('replacedByOrders', () => {
	const use = (orderId: string, orderNumber: string, amountINR: number) => ({
		orderId,
		orderNumber,
		paymentId: `pay_${orderId}`,
		amountINR,
		at: '2026-12-23T04:45:00.000Z',
	});
	const left = (usedOn: ReturnType<typeof use>[] | undefined): Pick<Order, 'moneyLeft'> => ({
		moneyLeft: {
			amountINR: 0,
			since: '2026-12-22T07:22:00.000Z',
			choice: 'different_item',
			settledAt: null,
			usedOn,
		},
	});

	it('names each order the held money went to once, in the order it went', () => {
		expect(
			replacedByOrders(
				left([
					use('o2', 'ST-2612-418851', 1500),
					use('o3', 'ST-2612-418860', 200),
					use('o2', 'ST-2612-418851', 100),
				]),
			),
		).toEqual([
			{ orderId: 'o2', orderNumber: 'ST-2612-418851' },
			{ orderId: 'o3', orderNumber: 'ST-2612-418860' },
		]);
	});

	it('names none when the money was not used on another order', () => {
		expect(replacedByOrders(left(undefined))).toEqual([]);
		expect(replacedByOrders(left([]))).toEqual([]);
		expect(replacedByOrders({ moneyLeft: null })).toEqual([]);
		expect(replacedByOrders({})).toEqual([]);
	});
});
