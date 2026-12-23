import { describe, expect, it } from 'vitest';

import { invoicedTotalINR, noteHeldAs } from '../src/orders/stock-out-notes';

/**
 * The order page's "On the invoice" (audit verdict OA-06, 23 Dec 2026): what the order's issued tax invoices state,
 * added by one rule on the server so no screen adds invoices up itself. A truth table of amounts.
 */
describe('what an order’s issued tax invoices come to', () => {
	const cases: [string, { status: 'issued' | 'cancelled'; totalINR: number }[], number | null][] = [
		['no invoice yet', [], null],
		['only a cancelled one', [{ status: 'cancelled', totalINR: 4200 }], null],
		['one issued, whole rupees', [{ status: 'issued', totalINR: 4200 }], 4200],
		[
			'two locations, one invoice each',
			[
				{ status: 'issued', totalINR: 2100 },
				{ status: 'issued', totalINR: 3575 },
			],
			5675,
		],
		[
			'a cancelled invoice beside an issued one counts for nothing',
			[
				{ status: 'issued', totalINR: 2100 },
				{ status: 'cancelled', totalINR: 3575 },
			],
			2100,
		],
		[
			'paise are added as paise, never as floating rupees',
			[
				{ status: 'issued', totalINR: 0.1 },
				{ status: 'issued', totalINR: 0.2 },
				{ status: 'issued', totalINR: 1050.35 },
			],
			1050.65,
		],
		['an issued invoice of nothing is still an invoice', [{ status: 'issued', totalINR: 0 }], 0],
	];
	it.each(cases)('%s', (_name, invoices, expected) => {
		expect(invoicedTotalINR(invoices)).toBe(expected);
	});
});

describe('the pieces of a note that can’t go, by what happens to their stock', () => {
	it('counts each can’t-go row under how it is held, and nothing else', () => {
		expect(
			noteHeldAs([
				{ check: 'good', reason: null, quantity: 3 },
				{ check: 'unchecked', reason: null, quantity: 1 },
				{ check: 'cant_go', reason: 'damaged', quantity: 1 },
				{ check: 'cant_go', reason: 'stained', quantity: 2 },
				{ check: 'cant_go', reason: 'missing', quantity: 1 },
				{ check: 'cant_go', reason: 'wrong_item', quantity: 1 },
				{ check: 'cant_go', reason: 'other', quantity: 4 },
				// Marked Can't go with no reason yet: not counted until it has one.
				{ check: 'cant_go', reason: null, quantity: 9 },
			]),
		).toEqual({ damaged: 3, missing: 2, check: 4 });
	});

	it('is all noughts for a note with nothing wrong', () => {
		expect(noteHeldAs([{ check: 'good', reason: null, quantity: 2 }])).toEqual({
			damaged: 0,
			missing: 0,
			check: 0,
		});
	});
});
