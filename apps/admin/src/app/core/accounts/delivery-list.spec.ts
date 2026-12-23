import { describe, expect, it } from 'vitest';

import { listAmount, pickDeliveryColumns, readDeliveryList } from './delivery-list';

/** Split-charge brief DB1: a delivery partner's list, read in the browser. */
describe('a delivery partner’s list (DB1)', () => {
	it('uses the partner’s remembered headings, else guesses them from the headings', () => {
		const heading = ['Date', 'AWB No', 'Weight', 'Freight (₹)', 'COD'];
		expect(pickDeliveryColumns(heading, null)).toEqual({ tracking: 1, amount: 3 });
		expect(pickDeliveryColumns(heading, { tracking: ' awb no ', amount: 'COD' })).toEqual({
			tracking: 1,
			amount: 4,
		});
		// A remembered heading no longer in the file is guessed again.
		expect(pickDeliveryColumns(heading, { tracking: 'Waybill', amount: 'Total' })).toEqual({
			tracking: 1,
			amount: 3,
		});
		// The amount is never the tracking column, and nothing is guessed from headings that say neither.
		expect(pickDeliveryColumns(['Shipment value'], null)).toEqual({ tracking: 0, amount: null });
		expect(pickDeliveryColumns(['Date', 'Note'], null)).toEqual({ tracking: null, amount: null });
	});

	it('reads an amount however the list writes it', () => {
		expect(listAmount('₹1,234.567')).toBe(1_234.57);
		expect(listAmount('Rs. 96')).toBe(96);
		expect(listAmount('INR 0')).toBe(0);
		expect(listAmount('')).toBeNull();
		expect(listAmount('n/a')).toBeNull();
		expect(listAmount('-5')).toBeNull();
	});

	it('reads the rows under the heading, and names the rows it skipped as a spreadsheet numbers them', () => {
		const table = [
			['AWB', 'Freight'],
			["'14329987650012", '168'],
			['14329987650029', '₹212.50'],
			['', '40'],
			['14329987650036', 'refund'],
			['14329987650043'],
		];
		expect(readDeliveryList(table, { tracking: 0, amount: 1 })).toEqual({
			rows: [
				{ trackingNumber: '14329987650012', amountINR: 168 },
				{ trackingNumber: '14329987650029', amountINR: 212.5 },
			],
			skipped: [4, 5, 6],
		});
		// A short row with no tracking cell at all is skipped too.
		expect(readDeliveryList([['Freight', 'AWB'], ['168']], { tracking: 1, amount: 0 })).toEqual({
			rows: [],
			skipped: [2],
		});
		expect(readDeliveryList(table, { tracking: null, amount: 1 })).toEqual({ rows: [], skipped: [] });
		expect(readDeliveryList(table, { tracking: 0, amount: null })).toEqual({ rows: [], skipped: [] });
	});
});
