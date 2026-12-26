import { describe, expect, it } from 'vitest';

import {
	claimFrom2b,
	match2b,
	restrictedIn2b,
	type BooksBill,
	type Gstr2bLine,
	type Gstr2bMonth,
} from '../src/gst/gstr2b-rules';
import {
	gstr3b,
	reclaimBalance,
	reversalGrounds,
	setOffPostings,
	type Gstr3bAdjustment,
	type Gstr3bInput,
} from '../src/gst/gstr3b-rules';
import { unpaidLimitDay } from '../src/gst/gst-law';
import { GST_LAW, GST_RETURN_RULES, LAW_YEARS } from '../src/templates/law-packs';

import { rule37, type ClaimedBill } from './rule37-claimed-in-full';

/**
 * Money truth table: every table of a GSTR-3B, and what its set-off leaves on the Input and Output ledgers, over the
 * months of: a bill pending then claimed (C-15), rule 37's reversal and its reclaim (C-16, NB-17), a supplier's amended
 * bill (C4-1.04), a reverse-charge payment before its self-invoice (C4-1.11), and an opening credit (V-01). Sales are in
 * our State, so each figure is one half (CGST; SGST is the same). Amounts are paise, the return's own tables rupees.
 */

const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];
const RULES = GST_RETURN_RULES.entries;
const half = (each: number) => ({ igst: 0, cgst: each, sgst: each });
const NIL = half(0);
const RANG = '19AAKFR1234M1Z5';

const sales = (each: number) => ({
	b2cs: each
		? [{ sply_ty: 'INTRA', pos: '19', txval: (each * 40) / 100, iamt: 0, camt: each / 100, samt: each / 100 }]
		: [],
});
const books = (
	over: Partial<Gstr3bInput> = {},
): Omit<Gstr3bInput, 'gstin' | 'month' | 'gstr1Portal' | 'adjustments'> => ({
	selfInvoices: [],
	twoBImported: true,
	itc2b: NIL,
	acceptedNotInBooks: 0,
	reversedInBooks: NIL,
	rule37: NIL,
	reclaimed: NIL,
	returnRules: RULES,
	...over,
});
const of = (month: string, output: number, over: Partial<Gstr3bInput> = {}, adjustments: Gstr3bAdjustment[] = []) =>
	gstr3b({ gstin: 'G', month, gstr1Portal: sales(output), adjustments, ...books(over) });
/** A return's tables, by name: the tax of both halves in rupees (table 5: its value). */
const tables = (r: ReturnType<typeof gstr3b>) =>
	Object.fromEntries(r.summary.map((row) => [row.table, row.table === '5' ? row.taxable : row.tax]));
/** What the set-off and the challan do to the CGST ledgers and the bank (debit less credit). */
const posted = (r: ReturnType<typeof gstr3b>) => {
	const { journal, challan, cashPaise } = setOffPostings(r.setOff, r.reverseChargeCash);
	const move = (role: string) =>
		[...journal, ...challan]
			.filter((row) => row.role === role)
			.reduce((sum, row) => sum + (row.debitPaise ?? 0) - (row.creditPaise ?? 0), 0);
	const debits = [...journal, ...challan].reduce((sum, row) => sum + (row.debitPaise ?? 0), 0);
	const credits = [...journal, ...challan].reduce((sum, row) => sum + (row.creditPaise ?? 0), 0) + cashPaise;
	expect(debits).toBe(credits);
	return { output: move('output_cgst'), input: move('input_cgst'), rcm: move('rcm_payable'), bank: -cashPaise };
};

const bill: BooksBill = {
	entryId: 'pe_1',
	entryNumber: 'PE/1',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	billNumber: 'B1',
	billDate: '2026-04-10',
	creditFrom: '2026-04-10',
	taxable: 10_00_000,
	...half(25_000),
};
const line = (each: number, over: Partial<Gstr2bLine> = {}): Gstr2bLine => ({
	key: `${RANG}|invoice|B1`,
	kind: 'invoice',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	number: 'B1',
	date: '2026-04-10',
	supplierPeriod: null,
	filedOn: null,
	taxable: 10_00_000,
	...half(each),
	reverseCharge: false,
	itcAvailable: true,
	reason: null,
	amends: null,
	...over,
});

describe('a bill pending in April, claimed in May', () => {
	const imports: Gstr2bMonth[] = [
		{ month: '2026-04', lines: [line(25_000)], decisions: { [`${RANG}|invoice|B1`]: 'pending' } },
		{ month: '2026-05', lines: [line(25_000)], decisions: {} },
	];
	const itc = (month: string) => claimFrom2b(match2b({ month, imports, bills: [bill], law: LAW, rules: RULES }).rows);

	it.each([
		[
			'2026-04',
			30_000,
			{ '4A': 0, '4B': 0, '4C': 0, '6': 600 },
			{ output: 30_000, input: 0, rcm: 0, bank: -60_000 },
		],
		[
			'2026-05',
			30_000,
			{ '4A': 500, '4B': 0, '4C': 500, '6': 100 },
			{ output: 30_000, input: -25_000, rcm: 0, bank: -10_000 },
		],
	] as const)('%s', (month, output, want, ledgers) => {
		const r = of(month, output, { itc2b: itc(month) });
		expect(r.problems).toEqual([]);
		expect(tables(r)).toMatchObject({ '3.1a': (output * 2) / 100, ...want });
		expect(posted(r)).toEqual(ledgers);
	});
});

describe('an amended supplier bill: ₹200 claimed in April, amended to ₹250 in May and to ₹50 in June', () => {
	const again = (each: number) => line(each, { key: `${RANG}|amended|B1`, amends: 'B1' });
	const imports: Gstr2bMonth[] = [
		{ month: '2026-04', lines: [line(20_000)], decisions: { [`${RANG}|invoice|B1`]: 'accept' } },
		{ month: '2026-05', lines: [again(25_000)], decisions: {} },
		{ month: '2026-06', lines: [again(5_000)], decisions: {} },
	];

	it.each([
		// April claims what 2B shows; May the difference; June gives ₹200 back a half, shown in 4(B)(2).
		[
			'2026-04',
			{ '4A': 400, '4B': 0, '4B2': 0, '4C': 400, '6': 200 },
			{ output: 30_000, input: -20_000, rcm: 0, bank: -20_000 },
		],
		[
			'2026-05',
			{ '4A': 100, '4B': 0, '4B2': 0, '4C': 100, '6': 500 },
			{ output: 30_000, input: -5_000, rcm: 0, bank: -50_000 },
		],
		[
			'2026-06',
			{ '4A': 0, '4B': 400, '4B2': 400, '4C': -400, '6': 1_000 },
			{ output: 30_000, input: 20_000, rcm: 0, bank: -1_00_000 },
		],
	] as const)('%s', (month, want, ledgers) => {
		const { rows } = match2b({ month, imports, bills: [bill], law: LAW, rules: RULES });
		const r = of(month, 30_000, { itc2b: claimFrom2b(rows), restricted: restrictedIn2b(rows) });
		expect(r.problems).toEqual([]);
		expect(tables(r)).toMatchObject({ ...want, '4D1': 0, '4D2': 0 });
		expect(posted(r)).toEqual(ledgers);
	});
});

describe('rule 37: a ₹59,000 bill of 1 June unpaid on 28 November, paid in January (CA round 4, H1.2)', () => {
	const unpaid: ClaimedBill = {
		entryId: 'pe_9',
		billDate: '2026-06-01',
		dueOn: unpaidLimitDay('2026-06-01', LAW) as string,
		totalPaise: 59_00_000,
		creditedPaise: 0,
		tax: half(4_50_000),
		payments: [{ paidOn: '2027-01-15', paise: 59_00_000 }],
	};
	const at = (month: string, output: number, earlier: ReturnType<typeof gstr3b>[] = []) => {
		const rule = rule37([unpaid], month);
		return of(month, output, {
			rule37: rule.reversed,
			reclaimed: rule.reclaimed,
			toReclaim: reclaimBalance(earlier.map((r) => r.portal)),
		});
	};

	it('takes it back in 4(B)(2), and claims it again in 4(A)(5), shown in 4(D)(1)', () => {
		expect(unpaid.dueOn).toBe('2026-11-28');
		const december = at('2026-12', 10_00_000);
		expect(tables(december)).toMatchObject({
			'4A': 0,
			'4B': 9_000,
			'4B1': 0,
			'4B2': 9_000,
			'4C': -9_000,
			'4D1': 0,
			'6': 29_000,
		});
		// The output ledger is cleared by just the month's output tax; the credit taken back is paid to the input ledger.
		expect(posted(december)).toEqual({ output: 10_00_000, input: 4_50_000, rcm: 0, bank: -29_00_000 });
		const january = at('2027-01', 10_00_000, [december]);
		expect(tables(january)).toMatchObject({
			'4A': 9_000,
			'4B': 0,
			'4C': 9_000,
			'4D1': 9_000,
			'4D2': 0,
			'6': 11_000,
		});
		expect(january.portal['itc_elg']).toMatchObject({
			itc_inelg: [
				{ ty: 'RUL', camt: 4_500, samt: 4_500 },
				{ ty: 'OTH', camt: 0, samt: 0 },
			],
		});
		expect(posted(january)).toEqual({ output: 10_00_000, input: -4_50_000, rcm: 0, bank: -11_00_000 });
		// The two months leave the input ledger where it was, and nothing more to claim again.
		expect(reclaimBalance([december.portal, january.portal])).toEqual(NIL);
	});
});

describe('credit taken back and claimed again by hand (C-16)', () => {
	const taken = (reversal: string | null, each = 5_000): Gstr3bAdjustment => ({
		table: '4B',
		...half(each),
		reason: 'r',
		reversal,
	});
	const again = (each: number, reversal = 'rule_37a'): Gstr3bAdjustment => ({
		table: '4D1',
		...half(each),
		reason: 'r',
		reversal,
	});
	const problems = (r: ReturnType<typeof gstr3b>) => r.problems.map((p) => p.problem);

	it('each ground has its row, from the return period’s own rules', () => {
		expect(reversalGrounds('2026-05', RULES).map((g) => [g.code, g.row])).toEqual([
			['s17_5', 1],
			['rule_38_42_43', 1],
			['rule_37', 2],
			['rule_37a', 2],
			['s16_2', 2],
			['mistake', 2],
		]);
		expect(reversalGrounds('2022-10', RULES).map((g) => g.code)).not.toContain('rule_37a');
	});

	it.each([
		['blocked credit', 's17_5', 100, 0, []],
		['rule 37A', 'rule_37a', 0, 100, []],
		['no ground named', null, 100, 0, ['reversal_ground_missing']],
		['a ground not in force', 'rule_99', 100, 0, ['reversal_row_missing']],
	] as const)('%s goes to its row of 4(B)', (_name, ground, one, two, found) => {
		const r = of('2026-05', 30_000, { itc2b: half(20_000) }, [taken(ground)]);
		expect(tables(r)).toMatchObject({ '4B': 100, '4B1': one, '4B2': two, '4C': 300 });
		expect(problems(r)).toEqual(found);
	});

	it('claims again only what earlier returns took back in 4(B)(2)', () => {
		const may = of('2026-05', 30_000, { itc2b: half(20_000) }, [taken('rule_37a')]);
		const toReclaim = reclaimBalance([may.portal], half(1_000));
		expect(toReclaim).toEqual(half(6_000));
		const june = of('2026-06', 30_000, { toReclaim }, [again(6_000)]);
		expect(tables(june)).toMatchObject({ '4A': 120, '4D1': 120, '6': 480 });
		expect(problems(june)).toEqual([]);
		expect(problems(of('2026-06', 30_000, { toReclaim }, [again(6_001)]))).toEqual(['reclaim_over_reversed']);
		expect(problems(of('2026-06', 30_000, { toReclaim }, [again(1_000, 's17_5')]))).toEqual(['reclaim_ground']);
		// One typed before grounds were asked for names none, so nothing says it may come back.
		const { reversal: _, ...older } = again(1_000);
		expect(problems(of('2026-06', 30_000, { toReclaim }, [older as Gstr3bAdjustment]))).toEqual(['reclaim_ground']);
	});

	it('a deposit used after credit pays output tax first, then the credit taken back', () => {
		const r = of('2026-06', 10_000, { carriedIn: half(4_000) }, [taken('mistake', 5_000)]);
		const deposited = half(8_000);
		const { journal, challan, cashPaise } = setOffPostings(r.setOff, r.reverseChargeCash, deposited);
		const cgst = (rows: typeof journal) =>
			rows
				.filter((row) => row.role.endsWith('put_cgst'))
				.map((row) => [row.role, row.debitPaise ?? -(row.creditPaise ?? 0)]);
		expect(cgst(journal)).toEqual([
			['output_cgst', 4_000],
			['input_cgst', -4_000],
			['output_cgst', 6_000],
			['input_cgst', 2_000],
		]);
		expect(cgst(challan)).toEqual([['input_cgst', 3_000]]);
		expect(cashPaise).toBe(6_000);
	});
});

describe('reverse charge: rent paid on 25 June, self-invoice made on 10 July', () => {
	const rent = { taxable: 30_00_000, ...half(2_70_000) };

	it('the tax is in 3.1(d) and 4(A)(3) of the month its tax day falls in, and is paid in cash', () => {
		const without = of('2026-06', 30_000);
		const withRent = of('2026-07', 30_000, { selfInvoices: [rent] });
		expect(tables(without)).toMatchObject({ '3.1d': 0, '4A': 0, '6': 600 });
		expect(tables(withRent)).toMatchObject({ '3.1d': 5_400, '4A': 5_400, '6': 5_400 });
		expect(posted(withRent)).toEqual({ output: 30_000, input: 0, rcm: 5_40_000, bank: -5_40_000 });
		expect(withRent.setOff.carried).toEqual(half(2_40_000));
	});
});

describe('the first GSTR-3B here (V-01)', () => {
	it('starts from the credit recorded from the portal, uses it before cash, and is stopped until that is recorded', () => {
		const first = of('2026-04', 30_000, { carriedIn: half(12_000) });
		expect(tables(first)).toMatchObject({ '4A': 0, '6': 360 });
		expect(posted(first)).toEqual({ output: 30_000, input: -12_000, rcm: 0, bank: -36_000 });
		const asked = of('2026-04', 30_000, { opening: 'unanswered' });
		expect(asked.problems).toEqual([{ table: '4A', problem: 'opening_credit_unanswered', document: '2026-04' }]);
		const elsewhere = of('2026-04', 30_000, { opening: 'filed_elsewhere' });
		expect(elsewhere.problems.map((p) => p.problem)).toEqual(['opening_filed_elsewhere']);
	});

	it('shows purchases with no GST in table 5, credit 2B marks as not available in 4(D)(2)', () => {
		const inward = { gst: { inter: 1_000, intra: 2_000 }, nonGst: { inter: 0, intra: 500 } };
		expect(tables(of('2026-04', 0, { inward, restricted: half(700) }))).toMatchObject({
			'5': 35,
			'4D2': 14,
			'4A': 0,
		});
	});
});

describe('a return after one approved without its figures', () => {
	it('says which month they are missing for', () => {
		const { problems } = of('2026-06', 30_000, { earlierWithoutFigures: '2026-04' });
		expect(problems).toContainEqual({ table: '4A', problem: 'earlier_figures_missing', document: '2026-04' });
	});
});
