import { describe, expect, it, vi } from 'vitest';

import { SupplierBills } from '../src/purchasing/supplier-bills';

/** MC-03 (owner, 12 Dec 2026; CGST rule 46(b)): the supplier's same bill number, sorted by GST financial year. */
describe('SupplierBills: a supplier’s bill number is unique within a financial year', () => {
	it('asks the store for the number however it is typed, by the bill’s date, leaving its own entry out', async () => {
		const seen = {
			year: { from: '2027-04-01', to: '2028-03-31', label: '2027-28' },
			sameYear: null,
			otherYear: null,
		};
		const findByBill = vi.fn(async () => seen);
		const bills = new SupplierBills({ findByBill });
		expect(await bills.seen({ id: 'pe_9', supplierId: 'sup_1', billNumber: 'sk 1', billDate: '2027-04-05' })).toBe(
			seen,
		);
		expect(findByBill).toHaveBeenCalledWith('sup_1', 'SK1', 'pe_9', '2027-04-05');
	});
});
