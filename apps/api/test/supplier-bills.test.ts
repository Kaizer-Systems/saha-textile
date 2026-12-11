import { describe, expect, it, vi } from 'vitest';

import { SupplierBills } from '../src/purchasing/supplier-bills';

/** MC-03 (owner, 12 Dec 2026; CGST rule 46(b)): the supplier's same bill number, sorted by financial year. */
describe('SupplierBills: a supplier’s bill number is unique within a financial year', () => {
	const entry = (id: string, billDate: string) => ({ id, billNumber: 'SK-1', number: null, billDate });

	it('looks the number up however it is typed, leaving the bill’s own entry out', async () => {
		const findByBill = vi.fn(async () => [entry('pe_new', '2027-04-02'), entry('pe_old', '2027-03-28')]);
		const bills = new SupplierBills({ findByBill } as never, { getProfile: async () => null });
		const seen = await bills.seen({ id: 'pe_9', supplierId: 'sup_1', billNumber: 'sk 1', billDate: '2027-04-05' });
		expect(findByBill).toHaveBeenCalledWith('sup_1', 'SK1', 'pe_9');
		// No profile saved yet: the contract's default year, April to March.
		expect(seen.year.label).toBe('2027-28');
		expect(seen.sameYear?.id).toBe('pe_new');
		expect(seen.otherYear?.bill.id).toBe('pe_old');
		expect(seen.otherYear?.year.label).toBe('2026-27');
	});

	it('reads the year from the company’s own setting, never a fixed month', async () => {
		const findByBill = async () => [entry('pe_nov', '2026-11-10')];
		const calendar = new SupplierBills({ findByBill } as never, {
			getProfile: async () => ({ financialYearStartMonth: 1 }) as never,
		});
		// January to December: November 2026 and March 2027 are different years, so March's bill 1 is a new one.
		const seen = await calendar.seen({ id: null, supplierId: 'sup_1', billNumber: 'SK-1', billDate: '2027-03-01' });
		expect(seen.year).toEqual({ from: '2027-01-01', to: '2027-12-31', label: '2027' });
		expect(seen.sameYear).toBeNull();
		expect(seen.otherYear?.year.label).toBe('2026');
	});
});
