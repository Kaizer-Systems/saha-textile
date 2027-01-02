import type { TaxInvoice } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { leftBeforeInvoice } from '../src/orders/shipped-on';

/** A saree of ₹1,000 with 5% GST in the price: 952.38 + 23.81 + 23.81. */
const line = (lineId: string, over: object = {}) =>
	({ lineId, cgstINR: 23.81, sgstINR: 23.81, igstINR: 0, ...over }) as TaxInvoice['lines'][number];
const invoice = (number: string, date: string, lines: TaxInvoice['lines']) => ({ number, date, lines });
const parcel = { shippedOn: '2026-05-05', lineIds: ['a', 'b'] };

describe('a parcel that left before its invoice', () => {
	it('names the invoice, its day and the GST of the parcel’s own lines on it', () => {
		// The third saree went in another parcel: its 47.62 is not this one's.
		expect(leftBeforeInvoice(parcel, [invoice('INV/7', '2026-05-07', [line('a'), line('b'), line('c')])])).toEqual({
			invoices: 'INV/7 (2026-05-07)',
			later: [{ number: 'INV/7', date: '2026-05-07' }],
			taxINR: 95.24,
		});
	});

	it('adds up two invoices, one to another State, and leaves out one made in time', () => {
		expect(
			leftBeforeInvoice({ ...parcel, lineIds: ['a', 'b', 'c'] }, [
				invoice('INV/5', '2026-05-05', [line('c')]),
				invoice('INV/6', '2026-05-06', [line('a')]),
				invoice('INV/7', '2026-05-07', [line('b', { cgstINR: 0, sgstINR: 0, igstINR: 47.62 })]),
			]),
		).toEqual({
			invoices: 'INV/6 (2026-05-06), INV/7 (2026-05-07)',
			later: [
				{ number: 'INV/6', date: '2026-05-06' },
				{ number: 'INV/7', date: '2026-05-07' },
			],
			taxINR: 95.24,
		});
	});

	it('is none when the invoice came first or the same day, or holds none of its pieces', () => {
		expect(leftBeforeInvoice(parcel, [])).toBeNull();
		expect(leftBeforeInvoice(parcel, [invoice('INV/5', '2026-05-05', [line('a')])])).toBeNull();
		expect(leftBeforeInvoice(parcel, [invoice('INV/7', '2026-05-07', [line('c')])])).toBeNull();
	});
});
