import { describe, expect, it } from 'vitest';

import { pickDeliveryColumns } from './delivery-list';

/** Split-charge brief DB1: which columns of a delivery partner's list hold what; the list itself is read on the server. */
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
});
