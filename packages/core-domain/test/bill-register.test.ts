import { describe, expect, it } from 'vitest';

import type { NumberingYears } from '../src/orders/numbering';
import {
	billPhotoKeys,
	BillSeenBeforeError,
	supplierBillYear,
	type SupplierPaper,
	supplierPaperKeys,
} from '../src/purchasing/bill-register';
import { LAW_YEARS } from '../src/templates/law-packs';

/**
 * "Bill seen before": the keys one supplier paper claims, so that the same paper is known again on whichever screen it
 * is typed (CGST rule 46(b): a supplier's number is theirs once within a financial year).
 */

/** The books of this company start in July, the GST year in April whatever the books do. */
const YEARS: NumberingYears = { gstYears: LAW_YEARS.entries, booksStartMonth: 7 };

const paper = (over: Partial<SupplierPaper> = {}): SupplierPaper => ({
	paper: 'bill',
	supplierId: 'sup_nadia',
	supplierGstin: null,
	number: 'NW/26-27/012',
	date: '2026-05-10',
	...over,
});

describe('the year a supplier’s number belongs to', () => {
	it('is the GST year by the paper’s own date, whatever month the books start in', () => {
		expect(supplierBillYear('2027-03-31', YEARS).from).toBe('2026-04-01');
		expect(supplierBillYear('2027-04-01', YEARS).from).toBe('2027-04-01');
	});

	it('is the books’ year for a paper from before GST', () => {
		expect(supplierBillYear('2017-06-30', YEARS)).toMatchObject({ from: '2016-07-01', to: '2017-06-30' });
	});
});

describe('the keys a paper claims', () => {
	it('is one under our record of the supplier and one under the GSTIN, so both screens meet on the same bill', () => {
		const typed = supplierPaperKeys(paper({ supplierGstin: '19aabcu9603r1zm' }), YEARS);
		expect(typed).toEqual([
			'bill|supplier:sup_nadia|NW2627012|2026-04-01',
			'bill|gstin:19AABCU9603R1ZM|NW2627012|2026-04-01',
		]);
		// A petty cash bill knows only the GSTIN, and its number is written another way.
		const petty = paper({ supplierId: null, supplierGstin: '19AABCU9603R1ZM', number: 'nw 26-27 012' });
		expect(supplierPaperKeys(petty, YEARS)).toEqual([typed[1]]);
	});

	it('names only what it knows the supplier by, and claims none with neither', () => {
		expect(supplierPaperKeys(paper(), YEARS)).toEqual(['bill|supplier:sup_nadia|NW2627012|2026-04-01']);
		expect(supplierPaperKeys(paper({ supplierId: null }), YEARS)).toEqual([]);
	});

	it('claims none without a number: a hand bill has none, or only dashes', () => {
		expect(supplierPaperKeys(paper({ number: '' }), YEARS)).toEqual([]);
		expect(supplierPaperKeys(paper({ number: ' - / ' }), YEARS)).toEqual([]);
	});

	it('keeps a bill, a note and next year’s bill of the same number apart', () => {
		const keys = [
			paper(),
			paper({ paper: 'credit_note' }),
			paper({ paper: 'debit_note' }),
			paper({ date: '2027-05-10' }),
		].flatMap((one) => supplierPaperKeys(one, YEARS));
		expect(new Set(keys).size).toBe(4);
	});
});

describe('the keys a bill’s photo claims', () => {
	it('is the stored file, and its content too when the library kept that: the same picture twice is seen', () => {
		expect(billPhotoKeys({ id: 'med_1', sha256: 'abc123' })).toEqual(['photo|file:med_1', 'photo|sha256:abc123']);
		expect(billPhotoKeys({ id: 'med_2', sha256: 'abc123' })).toContain('photo|sha256:abc123');
		expect(billPhotoKeys({ id: 'med_3', sha256: null })).toEqual(['photo|file:med_3']);
	});
});

describe('a paper already in the books', () => {
	it('is raised under its own name, with the keys that were asked for', () => {
		const error = new BillSeenBeforeError(['photo|file:med_1']);
		expect(error).toBeInstanceOf(Error);
		expect(error).toMatchObject({
			name: 'BillSeenBeforeError',
			message: 'this supplier paper is already in the books',
			keys: ['photo|file:med_1'],
		});
	});
});
