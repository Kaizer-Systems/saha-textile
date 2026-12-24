import { describe, expect, it } from 'vitest';

import {
	cmp08FiledOutside,
	gstr1FiledOutside,
	gstr3bFiledOutside,
	outwardFromGstr1,
	reclaimBalance,
	setOffPostings,
	type FiledGstr3b,
	type TaxHeads,
} from '../src/gst/index';

/** A return filed outside the app: its typed figures become the period's return, or are refused as not what was filed. */

const heads = (igst: number, cgst: number, sgst: number): TaxHeads => ({
	igst: igst * 100,
	cgst: cgst * 100,
	sgst: sgst * 100,
});
const NIL = heads(0, 0, 0);
const filed = (over: Partial<FiledGstr3b> = {}): FiledGstr3b => ({
	taxable: 0,
	outputTax: NIL,
	reverseCharge: NIL,
	credit: NIL,
	reversedForGood: NIL,
	reversedMayReturn: NIL,
	reclaimed: NIL,
	cash: NIL,
	interest: NIL,
	carried: NIL,
	...over,
});
const work = (over: Partial<FiledGstr3b>, carriedIn: TaxHeads = NIL, negativeIn: TaxHeads | null = null) =>
	gstr3bFiledOutside({ gstin: '19DBYPS6736R1ZZ', month: '2026-10', filed: filed(over), carriedIn, negativeIn });
const paise = (t: TaxHeads) => t.igst + t.cgst + t.sgst;

/** One row a case: what was typed, what the period before left, and the set-off it comes to (rupees). */
const ADDS_UP: {
	name: string;
	typed: Partial<FiledGstr3b>;
	carriedIn?: TaxHeads;
	negativeIn?: TaxHeads;
	liability: TaxHeads;
	credit: TaxHeads;
	/** IGST, CGST, SGST credit used, against [igst, cgst, sgst]. */
	used: [TaxHeads, [number, number], [number, number]];
	/** What the challan pays: cash, reverse charge and interest. */
	challan: number;
}[] = [
	{
		name: 'all in cash',
		typed: { outputTax: heads(0, 150, 150), cash: heads(0, 150, 150) },
		liability: heads(0, 150, 150),
		credit: NIL,
		used: [NIL, [0, 0], [0, 0]],
		challan: 300,
	},
	{
		name: 'the credit the month before left pays first, and what is over goes on (R2-05: ₹10 a head carried)',
		typed: { outputTax: heads(0, 25, 25), credit: heads(0, 32, 32), carried: heads(0, 10, 10) },
		carriedIn: heads(0, 3, 3),
		liability: heads(0, 25, 25),
		credit: heads(0, 35, 35),
		used: [NIL, [25, 0], [25, 0]],
		challan: 0,
	},
	{
		name: 'IGST credit pays IGST, then what CGST and SGST credit leave',
		typed: {
			outputTax: heads(100, 80, 80),
			credit: heads(200, 30, 40),
			cash: heads(0, 0, 0),
			carried: heads(10, 0, 0),
		},
		liability: heads(100, 80, 80),
		credit: heads(200, 30, 40),
		used: [heads(100, 50, 40), [30, 0], [40, 0]],
		challan: 0,
	},
	{
		name: 'CGST and SGST credit pay their own tax, then IGST',
		typed: { outputTax: heads(90, 20, 20), credit: heads(10, 50, 50), cash: heads(20, 0, 0) },
		liability: heads(90, 20, 20),
		credit: heads(10, 50, 50),
		used: [heads(10, 0, 0), [20, 30], [20, 30]],
		challan: 20,
	},
	{
		name: 'credit taken back beyond what was claimed is paid like tax',
		typed: {
			outputTax: heads(0, 40, 40),
			credit: heads(0, 10, 10),
			reversedMayReturn: heads(0, 25, 25),
			cash: heads(0, 55, 55),
		},
		liability: heads(0, 55, 55),
		credit: NIL,
		used: [NIL, [0, 0], [0, 0]],
		challan: 110,
	},
	{
		name: 'reverse charge and interest are paid in cash on top',
		typed: {
			outputTax: heads(0, 40, 40),
			reverseCharge: heads(18, 0, 0),
			credit: heads(18, 0, 0),
			interest: heads(0, 1, 1),
			cash: heads(0, 31, 31),
		},
		liability: heads(0, 40, 40),
		credit: heads(18, 0, 0),
		used: [heads(0, 9, 9), [0, 0], [0, 0]],
		challan: 82,
	},
	{
		name: 'output tax carried below nil lowers the same head, and what is left of it goes on',
		typed: { outputTax: heads(0, 40, 0), cash: heads(0, 30, 0) },
		negativeIn: heads(0, 10, 5),
		liability: heads(0, 30, 0),
		credit: NIL,
		used: [NIL, [0, 0], [0, 0]],
		challan: 30,
	},
	{ name: 'a nil return', typed: {}, liability: NIL, credit: NIL, used: [NIL, [0, 0], [0, 0]], challan: 0 },
];

describe('a GSTR-3B filed outside', () => {
	it.each(ADDS_UP)('$name', ({ typed, carriedIn, negativeIn, liability, credit, used, challan }) => {
		const result = work(typed, carriedIn, negativeIn);
		if (result.problem !== null) throw new Error(result.problem);
		const [igstUsed, [cgst, cgstToIgst], [sgst, sgstToIgst]] = used;
		expect(result.setOff).toMatchObject({
			liability,
			credit,
			igstUsed,
			cgstUsed: { cgst: cgst * 100, igst: cgstToIgst * 100 },
			sgstUsed: { sgst: sgst * 100, igst: sgstToIgst * 100 },
			carried: typed.carried ?? NIL,
		});
		// Its journal balances to the paisa, and the challan is the cash paid.
		const { journal, cashPaise } = setOffPostings(result.setOff, result.reverseChargeCash);
		expect(cashPaise).toBe(challan * 100);
		const sum = (side: 'debitPaise' | 'creditPaise') => journal.reduce((s, row) => s + (row[side] ?? 0), 0);
		expect(sum('debitPaise')).toBe(sum('creditPaise'));
	});

	it('keeps what is still below nil for the next month', () => {
		const result = work({ outputTax: heads(0, 40, 0), cash: heads(0, 30, 0) }, NIL, heads(0, 10, 5));
		expect(result).toMatchObject({ setOff: { negativeCarried: heads(0, 0, 5) } });
	});

	it('takes tax paid to the nearest rupee, as the portal’s payment table has it', () => {
		const typed = {
			outputTax: { igst: 0, cgst: 15_045, sgst: 15_045 },
			credit: { igst: 0, cgst: 5_020, sgst: 5_020 },
			cash: heads(0, 100, 100),
			carried: { igst: 0, cgst: 20, sgst: 20 },
		};
		expect(work(typed)).toMatchObject({
			problem: null,
			setOff: { liability: heads(0, 150, 150), cgstUsed: { cgst: 5_000, igst: 0 }, cash: heads(0, 100, 100) },
		});
	});

	it.each([
		[
			'more credit left than there was',
			{ credit: heads(0, 10, 10), carried: heads(0, 12, 10) },
			'credit_does_not_add_up',
		],
		['more cash than tax on a head', { outputTax: heads(0, 40, 40), cash: heads(0, 45, 35) }, 'cash_over_tax'],
		[
			'credit and cash short of the tax',
			{ outputTax: heads(0, 40, 40), credit: heads(0, 10, 10), cash: heads(0, 20, 20) },
			'tax_does_not_add_up',
		],
		['CGST credit paying SGST', { outputTax: heads(0, 40, 40), credit: heads(0, 60, 20) }, 'credit_used_across'],
	])('refuses %s', (_name, typed, problem) => {
		expect(work(typed)).toMatchObject({ problem });
	});

	it('names both sides when they don’t add up', () => {
		const short = { outputTax: heads(0, 40, 40), credit: heads(0, 10, 10), cash: heads(0, 20, 20) };
		expect(work(short)).toEqual({ problem: 'tax_does_not_add_up', used: 2_000, paid: 4_000 });
	});

	it('is read as any other: what may be claimed again, and the year’s tables 6 and 7', () => {
		const result = work({
			taxable: 100_000,
			outputTax: heads(0, 40, 40),
			credit: heads(0, 40, 40),
			reversedForGood: heads(0, 2, 2),
			reversedMayReturn: heads(0, 5, 5),
			reclaimed: heads(0, 1, 1),
			cash: heads(0, 7, 7),
		});
		if (result.problem !== null) throw new Error(result.problem);
		expect(reclaimBalance([result.portal])).toEqual(heads(0, 4, 4));
		const tables = Object.fromEntries(result.summary.map((row) => [row.table, row.tax]));
		expect(tables).toMatchObject({
			'3.1a': 80,
			'4A': 80,
			'4B': 14,
			'4B1': 4,
			'4B2': 10,
			'4C': 66,
			'4D1': 2,
			'6': 14,
		});
	});
});

describe('a GSTR-1 filed outside', () => {
	const worked = {
		summary: [{ table: '7', records: 2, taxable: 1000, tax: 50 }],
		portal: { b2cs: [{ sply_ty: 'INTRA', pos: '19', txval: 1000, iamt: 0, camt: 25, samt: 25 }] },
	};

	it('is the books’ working with what was filed beyond it, and GSTR-3B starts from what was filed', () => {
		const result = gstr1FiledOutside(worked, { taxable: 120_000, tax: heads(6, 27, 27) });
		expect(result.difference).toEqual({ taxable: 20_000, tax: heads(6, 2, 2) });
		expect(result.summary.at(-1)).toEqual({ table: 'filed_difference', records: 0, taxable: 200, tax: 10 });
		expect(outwardFromGstr1(result.portal).taxable).toMatchObject({ taxable: 120_000, ...heads(6, 27, 27) });
	});

	it('takes less than the books give, notes beating the supplies', () => {
		const result = gstr1FiledOutside(worked, { taxable: -5_000, tax: heads(0, -1, -1) });
		expect(outwardFromGstr1(result.portal).taxable).toMatchObject({ taxable: -5_000, ...heads(0, -1, -1) });
	});

	it('adds no line when the books agree', () => {
		const result = gstr1FiledOutside(worked, { taxable: 100_000, tax: heads(0, 25, 25) });
		expect(result.summary).toEqual(worked.summary);
		expect(result.portal).toEqual(worked.portal);
	});
});

describe('a CMP-08 filed outside', () => {
	it('keeps the tax that was filed, reverse charge with it', () => {
		const result = cmp08FiledOutside({
			gstin: '19DBYPS6736R1ZZ',
			quarterEnd: '2026-06',
			ratePercent: 1,
			filed: { turnover: 10_000_000, cgst: 48_000, sgst: 48_000, reverseCharge: heads(18, 0, 0) },
		});
		expect(result.tax).toEqual({ igst: 1_800, cgst: 48_000, sgst: 48_000 });
		expect(paise(result.tax)).toBe(97_800);
		expect(result.portal).toMatchObject({
			outward_supplies: { txval: 100_000, camt: 480, samt: 480 },
			inward_rcm: { iamt: 18 },
			tax_payable: { iamt: 18, camt: 480, samt: 480 },
		});
	});
});
