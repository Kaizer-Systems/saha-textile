import type { CreditNote, Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { piecesGone, standingSalesINR, type SoldEntry } from '../src/commission/index';

/** What of a salesman's month still stands: the figure a commission rule reads as the salesman's sales this month. */

const sold = (over: Partial<SoldEntry> = {}): SoldEntry => ({
	employeeId: 'emp_asha',
	orderId: 'ord_1',
	invoiceId: 'ti_1',
	lineId: 'silk',
	taxableINR: 30_000,
	createdAt: '2026-11-02T08:00:00.000Z',
	...over,
});
type Note = Parameters<typeof standingSalesINR>[0]['notes'][number];
const note = (lines: object[], over: object = {}): Note =>
	({ invoiceId: 'ti_1', status: 'issued', debitNoteId: null, kind: 'sales_return', lines, ...over }) as never;
const INVOICE = {
	id: 'ti_1',
	lines: [
		{ lineId: 'silk', quantity: 3 },
		{ lineId: 'cotton', quantity: 1 },
	],
};
const NOTHING = { changed: [], notes: [], invoices: [] };

describe('pieces gone', () => {
	it('come from the notes in force only, never a note’s delivery charge as a piece', () => {
		const silk = { lineId: 'silk', quantity: 1 };
		const gone = piecesGone([
			note([silk, { lineId: 'delivery', quantity: 1, delivery: true }]),
			note([silk]),
			note([silk], { status: 'cancelled' }),
			note([silk], { debitNoteId: 'dn_1' }),
			// A price adjustment takes back only the pieces it cancelled.
			note(
				[
					{ ...silk, piecesCancelled: 1 },
					{ lineId: 'cotton', quantity: 1 },
				],
				{ kind: 'price_adjustment' },
			),
		]);
		expect([...gone]).toEqual([['silk', 3]]);
	});
});

describe('a salesman’s sales as they stand', () => {
	it('count a line once, however many steps worked it out, whatever it earns', () => {
		const lines = [
			sold(),
			sold(),
			sold({ lineId: 'cotton', taxableINR: 500.5 }),
			sold({ invoiceId: null, orderId: 'ord_2' }),
		];
		expect(standingSalesINR({ ...NOTHING, sold: lines })).toBe(60_500.5);
		expect(standingSalesINR({ ...NOTHING, sold: [] })).toBe(0);
	});

	it('leave out the pieces that came back, and count them again once the note is undone', () => {
		const lines = [sold(), sold({ lineId: 'cotton', taxableINR: 1_000 })];
		const back = [note([{ lineId: 'silk', quantity: 1 }]), note([{ lineId: 'cotton', quantity: 1 }])];
		const month = (notes: Note[]) => standingSalesINR({ ...NOTHING, sold: lines, notes, invoices: [INVOICE] });
		expect(month(back)).toBe(20_000);
		expect(month(back.map((one) => ({ ...one, status: 'cancelled' }) as Note))).toBe(31_000);
		// More than was sold never counts below nothing.
		expect(month([note([{ lineId: 'silk', quantity: 9 }] as CreditNote['lines'])])).toBe(1_000);
	});

	it('leave out a bill given to another salesman, and count it for the one who has it now', () => {
		const changed = (employeeId: string) =>
			[
				{
					id: 'ord_1',
					salesman: { employeeId },
					history: [{ kind: 'salesman', at: '2026-11-05T08:00:00.000Z' }],
				},
			] as unknown as Order[];
		const before = sold();
		const since = { createdAt: '2026-11-05T08:00:00.000Z' };
		expect(standingSalesINR({ ...NOTHING, sold: [before], changed: changed('emp_bijoy') })).toBe(0);
		const bijoy = sold({ employeeId: 'emp_bijoy', ...since });
		expect(standingSalesINR({ ...NOTHING, sold: [bijoy], changed: changed('emp_bijoy') })).toBe(30_000);
		// Put back on the bill: once, from the entry made then.
		expect(standingSalesINR({ ...NOTHING, sold: [before, sold(since)], changed: changed('emp_asha') })).toBe(
			30_000,
		);
	});
});
