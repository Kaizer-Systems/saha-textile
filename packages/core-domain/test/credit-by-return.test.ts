import { describe, expect, it } from 'vitest';

import { creditTotals, type Rule37Bill } from '../src/gst/credit-moves';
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
 * Money truth table: what each GSTR-3B does to one bill's credit (each half, in paise), over the months the bill is
 * booked late, reported late, left unpaid, paid, cancelled or entered again. Every month's return is worked out with the
 * books as they stood then, approved, and never changed: `run` hands each its own list to the ones after it.
 */

const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];
const RANG = '19AAKFR1234M1Z5';
const tax = (each: number): TaxHeads => ({ igst: 0, cgst: each, sgst: each });

const bill = (each: number, over: Partial<BooksBill> = {}): BooksBill => ({
	entryId: 'pe_1',
	entryNumber: 'PE/1',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	billNumber: 'B1',
	billDate: '2026-05-20',
	creditFrom: '2026-05-20',
	taxable: each * 40,
	...tax(each),
	...over,
});
const line = (each: number, over: Partial<Gstr2bLine> = {}): Gstr2bLine => ({
	key: `${RANG}|invoice|B1`,
	kind: 'invoice',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	number: 'B1',
	date: '2026-05-20',
	supplierPeriod: null,
	filedOn: null,
	taxable: each * 40,
	...tax(each),
	reverseCharge: false,
	itcAvailable: true,
	reason: null,
	amends: null,
	...over,
});

type Paid = { paidOn: string; paise: number };
/** Rule 37's view of a bill of ₹(each × 40) with its two halves of tax. */
const owed = (one: BooksBill, payments: readonly Paid[]): Rule37Bill => ({
	entryId: one.entryId,
	billDate: one.billDate,
	totalPaise: one.taxable + one.cgst + one.sgst,
	creditedPaise: 0,
	payments,
	dueOn: unpaidLimitDay(one.billDate, LAW) as string,
});

/** One month: the bills in the books on the day its return is worked out, and the lines of its 2B. */
interface Month {
	month: string;
	bills?: readonly BooksBill[];
	lines?: readonly Gstr2bLine[];
	decisions?: Gstr2bMonth['decisions'];
}

/** Each month's return in turn: what 2B gave, what was given back, and rule 37's two sides (one half; both agree). */
function run(months: readonly Month[], payments: readonly Paid[] = [], returns: CreditByReturn[] = []) {
	let bills: readonly BooksBill[] = [];
	const imports: Gstr2bMonth[] = [];
	return months.map(({ month, bills: now, lines = [], decisions = {} }) => {
		bills = now ?? bills;
		imports.push({ month, lines, decisions });
		const work = match2b({
			month,
			imports,
			bills,
			returns,
			unpaid: new Map(bills.map((one) => [one.entryId, owed(one, payments)])),
			law: LAW,
			rules: GST_RETURN_RULES.entries,
		});
		returns.push({ months: [month], credit: work.credit });
		const totals = creditTotals(work.credit);
		for (const each of Object.values(totals)) expect(each.sgst).toBe(each.cgst);
		return [totals.from2b.cgst, totals.changed.cgst, totals.unpaid.cgst, totals.paid.cgst] as const;
	});
}

const NOTHING = [0, 0, 0, 0];
const TAX = 900_00;
/** The bill's whole amount: 40 times one half, and both halves. */
const WHOLE = TAX * 42;

describe('a bill booked after its month’s return (s.16(2)(aa), rule 36(4))', () => {
	it.each([
		['its line was in May’s 2B: claimed in June, up to the lower of the two', [line(TAX - 100)], [], TAX - 100],
		['no 2B shows it: nothing is claimed', [], [], 0],
		['2B says its credit is not available: nothing is claimed', [line(TAX, { itcAvailable: false })], [], 0],
	] as const)('%s', (_name, may, june, claims) => {
		const decisions = { [`${RANG}|invoice|B1`]: 'accept' as const };
		expect(
			run([
				{ month: '2026-05', lines: may },
				{ month: '2026-06', bills: [bill(TAX)], lines: june, decisions: claims ? decisions : {} },
				{ month: '2026-07' },
			]),
		).toEqual([NOTHING, [claims, 0, 0, 0], NOTHING]);
	});

	it('waits until a later 2B shows it, and is claimed once', () => {
		expect(
			run([
				{ month: '2026-05' },
				{ month: '2026-06', bills: [bill(TAX)] },
				{ month: '2026-07', lines: [line(TAX)] },
				{ month: '2026-08' },
			]),
		).toEqual([NOTHING, NOTHING, [TAX, 0, 0, 0], NOTHING]);
	});
});

describe('rule 37 on what was claimed (R2-04)', () => {
	/** Day 180 of a bill of 20 May 2026 is 16 November: December's return. */
	const upTo = (from: Month[], last: string): Month[] => {
		const out = [...from];
		for (let m = Number((from.at(-1) as Month).month.slice(5)) + 1; m <= Number(last.slice(5)); m += 1)
			out.push({ month: `2026-${String(m).padStart(2, '0')}` });
		return out;
	};
	const december = (from: Month[], payments: Paid[] = []) => run(upTo(from, '2026-12'), payments).at(-1);

	it('takes nothing back from a bill no return claimed', () => {
		expect(december([{ month: '2026-05', bills: [bill(TAX)] }])).toEqual(NOTHING);
	});

	it('takes back only what was claimed, on the part unpaid, and gives back on payment what it took', () => {
		const may = { month: '2026-05', bills: [bill(TAX)], lines: [line(TAX - 100_00)], decisions: {} };
		const accepted = { ...may, decisions: { [`${RANG}|invoice|B1`]: 'accept' as const } };
		expect(december([accepted])).toEqual([0, 0, TAX - 100_00, 0]);
		const halfPaid = [{ paidOn: '2026-08-01', paise: WHOLE / 2 }];
		expect(december([accepted], halfPaid)).toEqual([0, 0, (TAX - 100_00) / 2, 0]);
		const months = [...upTo([accepted], '2026-12'), { month: '2027-01' }, { month: '2027-02' }];
		const paid = [...halfPaid, { paidOn: '2027-01-15', paise: WHOLE / 2 }];
		expect(run(months, paid).slice(-3)).toEqual([
			[0, 0, (TAX - 100_00) / 2, 0],
			[0, 0, 0, (TAX - 100_00) / 2],
			NOTHING,
		]);
	});

	it('takes a claim made after the limit back in the same return, with no interest on it', () => {
		const returns: CreditByReturn[] = [];
		const at = upTo([{ month: '2026-05', bills: [bill(TAX)] }], '2026-11');
		expect(run([...at, { month: '2026-12', lines: [line(TAX)] }], [], returns).at(-1)).toEqual([TAX, 0, TAX, 0]);
		const { reversals } = match2b({
			month: '2026-12',
			imports: [{ month: '2026-12', lines: [line(TAX)], decisions: {} }],
			bills: [bill(TAX)],
			returns: returns.slice(0, -1),
			unpaid: new Map([['pe_1', owed(bill(TAX), [])]]),
			law: LAW,
		});
		expect(reversals).toEqual([]);
	});
});

describe('a bill cancelled or entered again after its credit was claimed (R2-03)', () => {
	const may: Month = { month: '2026-05', bills: [bill(TAX)], lines: [line(TAX)] };
	const again = (each: number) => bill(each, { entryId: 'pe_2', entryNumber: 'PE/2' });

	it.each([
		['cancelled: all of it goes back, once', [], [0, TAX, 0, 0], NOTHING],
		['entered again with less tax: the difference goes back', [again(500_00)], [0, TAX - 500_00, 0, 0], NOTHING],
		['entered again as it was: nothing moves', [again(TAX)], NOTHING, NOTHING],
	] as const)('%s', (_name, bills, june, july) => {
		expect(run([may, { month: '2026-06', bills }, { month: '2026-07' }])).toEqual([[TAX, 0, 0, 0], june, july]);
	});

	it('claims it again when the bill comes back after its credit went back, and more when 2B always held more', () => {
		expect(run([may, { month: '2026-06', bills: [] }, { month: '2026-07', bills: [again(TAX)] }])).toEqual([
			[TAX, 0, 0, 0],
			[0, TAX, 0, 0],
			[TAX, 0, 0, 0],
		]);
		const short: Month = {
			month: '2026-05',
			bills: [bill(500_00)],
			lines: [line(TAX)],
			decisions: { [`${RANG}|invoice|B1`]: 'accept' },
		};
		expect(run([short, { month: '2026-06', bills: [again(TAX)] }, { month: '2026-07' }])).toEqual([
			[500_00, 0, 0, 0],
			[TAX - 500_00, 0, 0, 0],
			NOTHING,
		]);
	});

	it('gives nothing back twice on a bill rule 37 already took', () => {
		const months: Month[] = [may];
		for (let m = 6; m <= 12; m += 1) months.push({ month: `2026-${String(m).padStart(2, '0')}` });
		// Taken back whole in December, cancelled in January: nothing is left to give.
		expect(run([...months, { month: '2027-01', bills: [] }, { month: '2027-02' }]).slice(-3)).toEqual([
			[0, 0, TAX, 0],
			NOTHING,
			NOTHING,
		]);
		// Half was paid, so half was taken back: the other half goes back with the bill.
		const half = [{ paidOn: '2026-08-01', paise: WHOLE / 2 }];
		expect(run([...months, { month: '2027-01', bills: [] }], half).slice(-2)).toEqual([
			[0, 0, TAX / 2, 0],
			[0, TAX / 2, 0, 0],
		]);
	});
});

describe('a quarter’s return covers its three months', () => {
	it('counts each bill once, and the next quarter starts from what the quarter claimed', () => {
		const imports = [
			{ month: '2026-05', lines: [line(TAX)], decisions: {} },
			{ month: '2026-06', lines: [], decisions: {} },
		];
		const quarter = ['2026-04', '2026-05', '2026-06'];
		const at = (month: string, returns: CreditByReturn[], bills: BooksBill[]) =>
			match2b({ month, imports, bills, returns, unpaid: new Map(), law: LAW });
		const credit = quarter.flatMap((month) => at(month, [], [bill(TAX)]).credit);
		expect(credit).toMatchObject([{ why: 'claimed', number: 'B1', billId: 'pe_1', tax: tax(TAX) }]);
		const returns = [{ months: quarter, credit }];
		expect(at('2026-07', returns, [bill(TAX)]).credit).toEqual([]);
		expect(at('2026-07', returns, []).credit).toMatchObject([{ why: 'changed', billId: 'pe_1', tax: tax(-TAX) }]);
		// Looked at again, a month of the quarter still shows what its return counted, whatever the books hold.
		expect(at('2026-05', returns, [bill(TAX)]).rows).toMatchObject([{ action: 'accept', effect: tax(TAX) }]);
		expect(at('2026-05', [{ months: quarter, credit: [] }], [bill(TAX)]).rows).toMatchObject([
			{ action: 'pending', effect: tax(0) },
		]);
	});
});
