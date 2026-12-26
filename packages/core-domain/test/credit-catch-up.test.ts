import { describe, expect, it } from 'vitest';

import { creditOfApprovedReturn } from '../src/gst/credit-catch-up';
import { claimedOnBill, creditTotals, type Rule37Bill } from '../src/gst/credit-moves';
import { billCreditFiled, creditNotAsFiled } from '../src/gst/filed-outside';
import {
	match2b,
	type BooksBill,
	type CreditByReturn,
	type Gstr2bLine,
	type Gstr2bMonth,
	type TaxHeads,
} from '../src/gst/gstr2b-rules';
import { unpaidLimitDay } from '../src/gst/gst-law';
import { GST_LAW, GST_RETURN_RULES, LAW_YEARS } from '../src/templates/law-packs';

/**
 * Money truth table: the credit list of a GSTR-3B approved before returns kept one, worked out again from its bills, and
 * what the first return after it does with that list (each half, in paise).
 */

const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];
const RANG = '19AAKFR1234M1Z5';
const tax = (each: number): TaxHeads => ({ igst: 0, cgst: each, sgst: each });

const bill = (number: string, each: number, billDate = '2026-05-20'): BooksBill => ({
	entryId: `pe_${number}`,
	entryNumber: `PE/${number}`,
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	billNumber: number,
	billDate,
	creditFrom: billDate,
	taxable: each * 40,
	...tax(each),
});
const line = (number: string, each: number, date = '2026-05-20'): Gstr2bLine => ({
	key: `${RANG}|invoice|${number}`,
	kind: 'invoice',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	number,
	date,
	supplierPeriod: null,
	filedOn: null,
	taxable: each * 40,
	...tax(each),
	reverseCharge: false,
	itcAvailable: true,
	reason: null,
	amends: null,
});
const twoB = (month: string, ...lines: Gstr2bLine[]): Gstr2bMonth => ({ month, lines, decisions: {} });
const owed = (one: BooksBill, payments: Rule37Bill['payments'] = []): Rule37Bill => ({
	entryId: one.entryId,
	billDate: one.billDate,
	totalPaise: one.taxable + one.cgst + one.sgst,
	creditedPaise: 0,
	payments,
	dueOn: unpaidLimitDay(one.billDate, LAW) as string,
});

/** The draft's own table 4, each half in rupees: 4(A)(5) and 4(B)(2). */
const draft = (month: string, given: number, takenBack = 0, adjustments: TypedLine[] = []) => ({
	month,
	portal: {
		itc_elg: {
			itc_avl: [{ ty: 'OTH', iamt: 0, camt: given, samt: given }],
			itc_rev: [{ ty: 'OTH', iamt: 0, camt: takenBack, samt: takenBack }],
		},
	},
	adjustments,
});
type TypedLine = TaxHeads & { table: string; reversal?: string };

const replay = (
	months: readonly string[],
	over: Partial<Parameters<typeof creditOfApprovedReturn>[0]> &
		Pick<Parameters<typeof creditOfApprovedReturn>[0], 'draft'>,
) =>
	creditOfApprovedReturn({
		months,
		earlier: [],
		imports: [],
		bills: [],
		late: [],
		unpaid: new Map(),
		law: LAW,
		rules: GST_RETURN_RULES.entries,
		...over,
	});
const lines = (credit: CreditByReturn['credit']) => credit.map((one) => [one.why, one.number, one.tax.cgst]);

describe('a GSTR-3B approved before it kept its bills', () => {
	const on2b = bill('B1', 50_000);
	const late = bill('L1', 9_000, '2026-04-10');

	const CASES: {
		name: string;
		of: ReturnType<typeof replay>;
		credit: [string, string, number][];
		differs: TaxHeads | null;
	}[] = [
		{
			name: 'a bill its 2B gave',
			of: replay(['2026-05'], {
				draft: draft('2026-05', 500),
				bills: [on2b],
				imports: [twoB('2026-05', line('B1', 50_000))],
			}),
			credit: [['claimed', 'B1', 50_000]],
			differs: null,
		},
		{
			name: 'a bill booked late, claimed whole by its voucher with no 2B line',
			of: replay(['2026-05'], {
				draft: draft('2026-05', 590),
				bills: [on2b, late],
				imports: [twoB('2026-05', line('B1', 50_000))],
				late: [{ billId: 'pe_L1', date: '2026-05-01', tax: tax(9_000) }],
			}),
			credit: [
				['claimed', 'B1', 50_000],
				['claimed', 'L1', 9_000],
			],
			differs: null,
		},
		{
			name: 'a late bill also in the month’s own 2B counts once',
			of: replay(['2026-05'], {
				draft: draft('2026-05', 90),
				bills: [late],
				imports: [twoB('2026-05', line('L1', 9_000, '2026-04-10'))],
				late: [{ billId: 'pe_L1', date: '2026-05-01', tax: tax(9_000) }],
			}),
			credit: [['claimed', 'L1', 9_000]],
			differs: null,
		},
		{
			// Bill of 20 May: its 180 days end on 16 November, so December's return took its credit back, claimed or not.
			name: 'rule 37 on a bill never claimed',
			of: replay(['2026-12'], {
				draft: draft('2026-12', 0, 500),
				bills: [on2b],
				unpaid: new Map([['pe_B1', owed(on2b)]]),
			}),
			credit: [['unpaid', 'B1', -50_000]],
			differs: null,
		},
		{
			name: 'the same bill paid by half after the reversal month',
			of: replay(['2027-01'], {
				draft: draft('2027-01', 250),
				bills: [on2b],
				unpaid: new Map([['pe_B1', owed(on2b, [{ paidOn: '2027-01-05', paise: 1_050_000 }])]]),
			}),
			credit: [['paid', 'B1', 25_000]],
			differs: null,
		},
		{
			name: 'a quarter, each month by its own 2B',
			of: replay(['2026-04', '2026-05', '2026-06'], {
				draft: draft('2026-06', 590),
				bills: [on2b, late],
				imports: [twoB('2026-04', line('L1', 9_000, '2026-04-10')), twoB('2026-05', line('B1', 50_000))],
			}),
			credit: [
				['claimed', 'L1', 9_000],
				['claimed', 'B1', 50_000],
			],
			differs: null,
		},
		{
			name: 'lines typed on the return are not its bills’',
			of: replay(['2026-05'], {
				draft: draft('2026-05', 450, 20, [
					{ table: '4A', ...tax(-5_000) },
					{ table: '4B', reversal: 'rule_37a', ...tax(2_000) },
					{ table: '4B', reversal: 's17_5', ...tax(7_000) },
				]),
				bills: [on2b],
				imports: [twoB('2026-05', line('B1', 50_000))],
			}),
			credit: [['claimed', 'B1', 50_000]],
			differs: null,
		},
		{
			name: 'figures the bills do not come to are said, and the bills are kept as worked out',
			of: replay(['2026-05'], {
				draft: draft('2026-05', 800),
				bills: [on2b],
				imports: [twoB('2026-05', line('B1', 50_000))],
			}),
			credit: [['claimed', 'B1', 50_000]],
			differs: tax(30_000),
		},
	];

	it.each(CASES)('$name', ({ of, credit, differs }) => {
		expect(lines(of.credit)).toEqual(credit);
		expect(of.differs).toEqual(differs);
	});

	it('reads its month with the lists of the returns before it, never a bill twice', () => {
		const may = replay(['2026-05'], {
			draft: draft('2026-05', 500),
			bills: [on2b],
			imports: [twoB('2026-05', line('B1', 50_000))],
		});
		const june = replay(['2026-06'], {
			draft: draft('2026-06', 0),
			earlier: [{ months: ['2026-05'], credit: may.credit }],
			bills: [on2b],
			// The supplier's bill comes a second time.
			imports: [twoB('2026-05', line('B1', 50_000)), twoB('2026-06', line('B1', 50_000))],
		});
		expect(june).toEqual({ credit: [], differs: null });
	});

	it('the next return gives back at once what rule 37 took from a bill never claimed, and only that', () => {
		const december = replay(['2026-12'], {
			draft: draft('2026-12', 0, 500),
			bills: [on2b],
			unpaid: new Map([['pe_B1', owed(on2b)]]),
		});
		const january = match2b({
			month: '2027-01',
			imports: [],
			bills: [on2b],
			returns: [{ months: ['2026-12'], credit: december.credit }],
			unpaid: new Map([['pe_B1', owed(on2b)]]),
			law: LAW,
			rules: GST_RETURN_RULES.entries,
		});
		expect(lines(january.credit)).toEqual([['paid', 'B1', 50_000]]);
	});

	it('credit claimed again that no return here took back is not taken back by the next one', () => {
		const january: CreditByReturn = {
			months: ['2027-01'],
			credit: replay(['2027-01'], {
				draft: draft('2027-01', 250),
				bills: [on2b],
				unpaid: new Map([['pe_B1', owed(on2b, [{ paidOn: '2027-01-05', paise: 1_050_000 }])]]),
			}).credit,
		};
		const february = match2b({
			month: '2027-02',
			imports: [],
			bills: [on2b],
			returns: [january],
			unpaid: new Map([['pe_B1', owed(on2b, [{ paidOn: '2027-01-05', paise: 1_050_000 }])]]),
			law: LAW,
			rules: GST_RETURN_RULES.entries,
		});
		expect(february.credit).toEqual([]);
	});
});

describe('what stands claimed on a bill', () => {
	const row = (why: CreditByReturn['credit'][number]['why'], each: number, billId = 'pe_B1') => ({
		why,
		supplierGstin: RANG,
		supplierName: 'Rang Textiles',
		number: 'B1',
		date: '2026-05-20',
		billId,
		tax: tax(each),
	});
	const at = (month: string, ...credit: CreditByReturn['credit']): CreditByReturn => ({ months: [month], credit });

	it.each([
		['no return', [], null],
		['a return that claimed another bill', [at('2026-05', row('claimed', 500, 'pe_B2'))], null],
		['claimed', [at('2026-05', row('claimed', 500))], { month: '2026-05', tax: 1_000 }],
		[
			'claimed in a quarter, named by its last month',
			[{ months: ['2026-04', '2026-05', '2026-06'], credit: [row('claimed', 500)] }],
			{ month: '2026-06', tax: 1_000 },
		],
		[
			'part taken back as unpaid',
			[at('2026-05', row('claimed', 500)), at('2026-12', row('unpaid', -200))],
			{ month: '2026-05', tax: 600 },
		],
		['given back since', [at('2026-05', row('claimed', 500)), at('2026-07', row('changed', -500))], null],
		['a supplier’s note on it is not its claim', [at('2026-05', row('note', 500))], null],
	] as const)('%s', (_name, returns, expected) => {
		expect(claimedOnBill(returns, 'pe_B1')).toEqual(expected);
	});
});

describe('a return filed outside against its bills', () => {
	const heads = (igst: number, cgst: number, sgst: number): TaxHeads => ({ igst, cgst, sgst });
	const filed = (credit: TaxHeads, over: Partial<{ reverseCharge: TaxHeads; reversedMayReturn: TaxHeads }> = {}) => ({
		credit,
		reverseCharge: tax(0),
		reversedMayReturn: tax(0),
		...over,
	});

	it.each([
		['all from bills', filed(tax(500)), [], { claimed: true, net: tax(500) }],
		['reverse charge only', filed(tax(500), { reverseCharge: tax(500) }), [], { claimed: false, net: tax(0) }],
		['an ISD’s part only', filed(heads(300, 0, 0)), [heads(300, 0, 0)], { claimed: false, net: tax(0) }],
		[
			'less what went back in 4(B)(2)',
			filed(tax(500), { reversedMayReturn: tax(200) }),
			[],
			{ claimed: true, net: tax(300) },
		],
	] as const)('%s', (_name, figures, isd, expected) => {
		expect(billCreditFiled(figures, isd)).toEqual(expected);
	});

	const claimed = [
		{
			why: 'claimed' as const,
			supplierGstin: RANG,
			supplierName: 'Rang Textiles',
			number: 'B1',
			date: '2026-05-20',
			billId: 'pe_B1',
			tax: tax(50_040),
		},
	];
	it.each([
		['agrees', tax(50_040), null],
		['agrees within the rupee it may be typed in', tax(50_000), null],
		['less was claimed', tax(40_040), tax(-10_000)],
		['more was claimed, in one head', heads(20_000, 50_040, 50_040), heads(20_000, 0, 0)],
	] as const)('%s', (_name, net, expected) => {
		expect(creditNotAsFiled(net, claimed)).toEqual(expected);
		expect(creditTotals(claimed).from2b).toEqual(tax(50_040));
	});
});

describe('an approved return with less in it than most', () => {
	const on2b = bill('B1', 50_000);

	it('reads a file with no table 4 as having given nothing', () => {
		const of = replay(['2026-05'], {
			draft: { month: '2026-05', portal: {}, adjustments: [] },
			bills: [on2b],
			imports: [twoB('2026-05', line('B1', 50_000))],
		});
		expect(of.differs).toEqual(tax(-50_000));
	});

	it('leaves a typed 4(B) line that names no ground in the bills’ figures', () => {
		const given = { draft: draft('2026-05', 500, 0, [{ table: '4B', ...tax(1_000) }]), bills: [on2b] };
		const of = replay(['2026-05'], { ...given, imports: [twoB('2026-05', line('B1', 50_000))] });
		expect([lines(of.credit), of.differs]).toEqual([[['claimed', 'B1', 50_000]], null]);
	});

	it('claims a late bill in its voucher’s month alone, and leaves rule 37 off a bill it does not know or on reverse charge', () => {
		const late = bill('L1', 9_000, '2026-04-10');
		const reverse = { ...bill('R1', 700), reverseCharge: true };
		const nothing = { ...owed(bill('Z1', 0)), totalPaise: 0 };
		const of = replay(['2026-10', '2026-11', '2026-12'], {
			draft: draft('2026-12', 90, 500),
			bills: [late, on2b, reverse, bill('Z1', 0)],
			late: [{ billId: 'pe_L1', date: '2026-11-03', tax: tax(9_000) }],
			unpaid: new Map([
				['pe_B1', owed(on2b)],
				['pe_R1', owed(reverse)],
				['pe_gone', owed(on2b)],
				['pe_Z1', nothing],
			]),
		});
		// B1's 180 days end in November: December, the quarter's last month, takes its credit back and no earlier one does.
		expect(lines(of.credit)).toEqual([
			['claimed', 'L1', 9_000],
			['unpaid', 'B1', -50_000],
		]);
		expect(of.differs).toBeNull();
	});

	it('knows no ground for a typed line while there are no return rules', () => {
		const adjustments = [{ table: '4B', reversal: 'rule_42', ...tax(1_000) }];
		const of = replay(['2026-05'], { draft: draft('2026-05', 500, 0, adjustments), rules: undefined });
		expect(of).toEqual({ credit: [], differs: tax(50_000) });
	});
});
