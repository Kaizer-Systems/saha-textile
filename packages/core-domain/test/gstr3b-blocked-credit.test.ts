import type { ExpenseBill, PettyExpense } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { claimedOnBill, creditTotals, type Rule37Bill } from '../src/gst/credit-moves';
import { creditNotAsFiled } from '../src/gst/filed-outside';
import {
	match2b,
	noteNumberKey,
	type CreditByReturn,
	type Gstr2bLine,
	type Gstr2bMonth,
	type TaxHeads,
} from '../src/gst/gstr2b-rules';
import { gstr3b, type Gstr3bInput } from '../src/gst/gstr3b-rules';
import { pettyBill } from '../src/gst/provider-bills';
import { blockedHeads, expenseBill, supplierNotePairs } from '../src/gst/supplier-bills';
import { unpaidLimitDay } from '../src/gst/gst-law';
import { GST_LAW, GST_RETURN_RULES, LAW_YEARS } from '../src/templates/law-packs';

/**
 * Money truth table: the GST of a supplier's bill that is never credit (s.17(5)) in GSTR-3B. Circular 170/02/2022-GST,
 * para 4.3: 4(A) takes all of the tax GSTR-2B gives, (A); what s.17(5) blocks is taken back in 4(B)(1), (B), and is not
 * shown in 4(D)(1), (E); 4(C) is the difference, (D). Every case is worked by hand, in rupees.
 */

const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];
const DELHI = '07AAACH1234K1Z5';
const NIL: TaxHeads = { igst: 0, cgst: 0, sgst: 0 };
const p = (rupees: number) => Math.round(rupees * 100);
const heads = (igst: number, cgst: number, sgst: number): TaxHeads => ({ igst: p(igst), cgst: p(cgst), sgst: p(sgst) });

/** A hotel's bill: a hall for the sale (credit) and the staff's dinner (blocked), each at 18%. */
const hotel = (hall: number, dinner: number, over: Partial<ExpenseBill> = {}): ExpenseBill => {
	const interState = over.interState ?? false;
	const [claim, blocked] = [hall * 0.18, dinner * 0.18];
	return {
		id: 'eb_1',
		number: 'EB/26-27/000001',
		supplierGstin: DELHI,
		supplierName: 'Hotel Yamuna',
		billNumber: 'HY/9',
		billDate: '2026-05-20',
		interState,
		taxableINR: hall + dinner,
		igstINR: interState ? claim : 0,
		cgstINR: interState ? 0 : claim / 2,
		sgstINR: interState ? 0 : claim / 2,
		blockedTaxINR: blocked,
		totalINR: hall + dinner + claim + blocked,
		...over,
	} as unknown as ExpenseBill;
};
/** The same bill as the supplier reports it: one tax, nothing said of what the buyer may claim. */
const line = (taxable: number, tax: TaxHeads, over: Partial<Gstr2bLine> = {}): Gstr2bLine => ({
	key: `${DELHI}|invoice|HY9`,
	kind: 'invoice',
	supplierGstin: DELHI,
	supplierName: 'Hotel Yamuna',
	number: 'HY/9',
	date: '2026-05-20',
	supplierPeriod: null,
	filedOn: null,
	taxable: p(taxable),
	...tax,
	reverseCharge: false,
	itcAvailable: true,
	reason: null,
	amends: null,
	...over,
});

interface Month {
	month: string;
	bills?: readonly ExpenseBill[];
	lines?: readonly Gstr2bLine[];
	decisions?: Gstr2bMonth['decisions'];
	giveBacks?: Gstr2bMonth['giveBacks'];
}
const bare: Omit<Gstr3bInput, 'month'> = {
	gstin: '19ABCDE1234F1Z5',
	gstr1Portal: {},
	selfInvoices: [],
	twoBImported: true,
	itc2b: NIL,
	acceptedNotInBooks: 0,
	reversedInBooks: NIL,
	rule37: NIL,
	reclaimed: NIL,
	adjustments: [],
	returnRules: GST_RETURN_RULES.entries,
};
type Row = { ty: string; iamt: number; camt: number; samt: number };
/** Table 4 of a return's portal file, in rupees: 4(A)(5), 4(B)(1), 4(B)(2), 4(C) and 4(D)(1). */
const table4 = (input: Omit<Gstr3bInput, 'month'>, month = '2026-05') => {
	const { portal, problems } = gstr3b({ ...input, month });
	expect(problems).toEqual([]);
	const itc = portal['itc_elg'] as { itc_avl: Row[]; itc_rev: Row[]; itc_net: Omit<Row, 'ty'>; itc_inelg: Row[] };
	const of = (rows: Row[], ty: string) => {
		const { iamt, camt, samt } = rows.find((row) => row.ty === ty) as Row;
		return [iamt, camt, samt];
	};
	return {
		a5: of(itc.itc_avl, 'OTH'),
		b1: of(itc.itc_rev, 'RUL'),
		b2: of(itc.itc_rev, 'OTH'),
		c: [itc.itc_net.iamt, itc.itc_net.camt, itc.itc_net.samt],
		d1: of(itc.itc_inelg, 'RUL'),
	};
};

/**
 * Each month's return in turn, with the books as they stood then, approved and never changed after. `rows` is its table 4
 * and `lines` what the match says of each line of the month's 2B.
 */
function run(months: readonly Month[], returns: CreditByReturn[] = [], paid = true) {
	const imports: Gstr2bMonth[] = [];
	let books: readonly ExpenseBill[] = [];
	return months.map(({ month, bills: now, lines = [], decisions = {}, giveBacks }) => {
		books = now ?? books;
		imports.push({ month, lines, decisions, ...(giveBacks ? { giveBacks } : {}) });
		const pairs = [...supplierNotePairs([], [], books)];
		const bills = books.flatMap((one) => expenseBill(one) ?? []);
		const work = match2b({
			month,
			imports,
			bills,
			returns,
			noteBill: new Map(pairs.map(([key, pair]) => [key, pair.entryId])),
			noteBlocked: new Map(pairs.flatMap(([key, { blocked }]) => (blocked ? [[key, blocked]] : []))),
			unpaid: new Map(
				paid
					? []
					: bills.map((one): [string, Rule37Bill] => [
							one.entryId,
							{
								entryId: one.entryId,
								billDate: one.billDate,
								totalPaise: p(books.find(({ id }) => id === one.entryId)?.totalINR ?? 0),
								creditedPaise: 0,
								payments: [],
								dueOn: unpaidLimitDay(one.billDate, LAW) as string,
							},
						]),
			),
			law: LAW,
			rules: GST_RETURN_RULES.entries,
		});
		returns.push({ months: [month], credit: work.credit });
		const totals = creditTotals(work.credit);
		const { a5, b1, b2, c } = table4(
			{
				...bare,
				itc2b: totals.from2b,
				blockedOnBills: totals.blocked,
				changed: totals.changed,
				rule37: totals.unpaid,
				reclaimed: totals.paid,
			},
			month,
		);
		return {
			a5,
			b1,
			b2,
			c,
			lines: work.rows.map((row) => [row.result, row.action, row.effect ?? null, row.blocked ?? null]),
			credit: work.credit.map((row) => [row.why, row.number, row.billId, row.tax]),
		};
	});
}
const rowsOf = ({ a5, b1, b2, c }: ReturnType<typeof run>[number]) => ({ a5, b1, b2, c });
const NONE = { a5: [0, 0, 0], b1: [0, 0, 0], b2: [0, 0, 0], c: [0, 0, 0] };

describe('the circular’s own illustration (Annexure, table 2)', () => {
	it('puts goods whose credit s.17(5) bars in 4(A)(5) and 4(B)(1), and leaves 4(D)(1) empty', () => {
		const rows = table4({
			...bare,
			// Table 1 without its import of goods (₹1,00,000 of IGST), which no bill here brings in.
			selfInvoices: [
				{ taxable: p(277_777), ...heads(50_000, 0, 0), importOfServices: true },
				{ taxable: p(277_777), ...heads(0, 25_000, 25_000) },
			],
			isdCredit: heads(50_000, 0, 0),
			// Row 5 is ₹2,00,000, ₹1,50,000 and ₹1,50,000; note 1: ₹50,000 of its IGST is barred.
			itc2b: heads(1_50_000, 1_50_000, 1_50_000),
			blockedOnBills: heads(50_000, 0, 0),
			// Note 4: rule 37.
			rule37: heads(0, 500, 500),
			adjustments: [
				// Note 2: rules 42 and 43. Note 3: a supply not received.
				{ table: '4B', reversal: 'rule_38_42_43', reason: 'Note 2', ...heads(75_500, 52_000, 52_000) },
				{ table: '4B', reversal: 's16_2', reason: 'Note 3', ...heads(10_000, 0, 0) },
			],
		});
		expect(rows).toEqual({
			a5: [2_00_000, 1_50_000, 1_50_000],
			b1: [1_25_500, 52_000, 52_000],
			b2: [10_000, 500, 500],
			// ₹2,64,500 less the import of goods.
			c: [1_64_500, 1_22_500, 1_22_500],
			d1: [0, 0, 0],
		});
	});
});

describe('one bill’s line in its month', () => {
	it.each([
		[
			'part of it blocked, in our State: ₹1,000 hall and ₹500 dinner',
			hotel(1_000, 500),
			line(1_500, heads(0, 135, 135)),
			{ a5: [0, 135, 135], b1: [0, 45, 45], c: [0, 90, 90] },
		],
		[
			'part of it blocked, from another State',
			hotel(1_000, 500, { interState: true }),
			line(1_500, heads(270, 0, 0)),
			{ a5: [270, 0, 0], b1: [90, 0, 0], c: [180, 0, 0] },
		],
		[
			'all of it blocked: claimed and taken back',
			hotel(0, 500),
			line(500, heads(0, 45, 45)),
			{ a5: [0, 45, 45], b1: [0, 45, 45], c: [0, 0, 0] },
		],
		[
			'nothing blocked',
			hotel(1_000, 0),
			line(1_000, heads(0, 90, 90)),
			{ a5: [0, 90, 90], b1: [0, 0, 0], c: [0, 90, 90] },
		],
	] as const)('%s', (_name, bill, one, rows) => {
		const [may] = run([{ month: '2026-05', bills: [bill], lines: [one] }]);
		// The line agrees with the bill's whole tax, so nobody is asked about it.
		expect(may?.lines[0]?.slice(0, 2)).toEqual(['matched', 'accept']);
		expect(rowsOf(may as ReturnType<typeof run>[number])).toEqual({ ...rows, b2: [0, 0, 0] });
	});

	it('is listed in the return beside the claim, by bill', () => {
		const [may] = run([{ month: '2026-05', bills: [hotel(1_000, 500)], lines: [line(1_500, heads(0, 135, 135))] }]);
		expect(may?.lines).toEqual([['matched', 'accept', heads(0, 90, 90), heads(0, 45, 45)]]);
		expect(may?.credit).toEqual([
			['claimed', 'HY/9', 'eb_1', heads(0, 90, 90)],
			['blocked', 'HY/9', 'eb_1', heads(0, 45, 45)],
		]);
	});

	it('a supplier who reported less: the claim comes first, and no more than the line holds is claimed or taken back', () => {
		const bills = [hotel(1_000, 500)];
		const short = line(1_100, heads(0, 99, 99));
		const accept = { [short.key]: 'accept' as const };
		const [may] = run([{ month: '2026-05', bills, lines: [short], decisions: accept }]);
		expect(may).toMatchObject({ a5: [0, 99, 99], b1: [0, 9, 9], c: [0, 90, 90] });
		expect(run([{ month: '2026-05', bills, lines: [short] }])[0]).toMatchObject({
			...NONE,
			lines: [['different', 'pending', heads(0, 90, 90), heads(0, 9, 9)]],
		});
	});

	it('shows nothing of a line that is rejected, not available, or not in any 2B', () => {
		const bills = [hotel(1_000, 500)];
		const whole = line(1_500, heads(0, 135, 135));
		for (const month of [
			{ lines: [whole], decisions: { [whole.key]: 'reject' as const } },
			{ lines: [{ ...whole, itcAvailable: false }] },
			{ lines: [] },
		])
			expect(rowsOf(run([{ month: '2026-05', bills, ...month }])[0] as ReturnType<typeof run>[number])).toEqual(
				NONE,
			);
		// A bill no 2B lists stands on the page with all of its tax.
		const [held] = match2b({
			month: '2026-05',
			imports: [],
			bills: bills.flatMap((one) => expenseBill(one) ?? []),
			law: LAW,
		}).rows;
		expect(held).toMatchObject({ result: 'only_books', books: { ...heads(0, 135, 135), taxable: p(1_500) } });
	});
});

describe('the return approved stays as it is', () => {
	const whole = line(1_500, heads(0, 135, 135));
	/** A May return approved before the blocked part had its rows: only the claim is in its list. */
	const before: CreditByReturn = {
		months: ['2026-05'],
		credit: [
			{
				why: 'claimed',
				supplierGstin: DELHI,
				supplierName: 'Hotel Yamuna',
				number: 'HY/9',
				date: '2026-05-20',
				billId: 'eb_1',
				tax: heads(0, 90, 90),
			},
		],
	};
	const again = (returns: CreditByReturn[], bills: ExpenseBill[], lines: Gstr2bLine[], month: string) =>
		match2b({
			month,
			imports: [{ month: '2026-05', lines, decisions: {} }],
			bills: bills.flatMap((one) => expenseBill(one) ?? []),
			returns,
			unpaid: new Map(),
			law: LAW,
			rules: GST_RETURN_RULES.entries,
		});

	it('the next month neither repeats the blocked part nor takes it back', () => {
		const months = run([
			{ month: '2026-05', bills: [hotel(1_000, 500)], lines: [whole] },
			{ month: '2026-06', lines: [whole] },
			// Its entry is voided in July: the claim goes back, the blocked part was never kept.
			{ month: '2026-07', bills: [] },
		]);
		expect(months.map(rowsOf)).toEqual([
			{ a5: [0, 135, 135], b1: [0, 45, 45], b2: [0, 0, 0], c: [0, 90, 90] },
			NONE,
			{ a5: [0, 0, 0], b1: [0, 0, 0], b2: [0, 90, 90], c: [0, -90, -90] },
		]);
	});

	it('one approved before these rows were filled says what it did, and nothing is added for it later', () => {
		const may = again([before], [hotel(1_000, 500)], [whole], '2026-05');
		expect(may.rows[0]).toMatchObject({ action: 'accept', effect: heads(0, 90, 90), blocked: null });
		expect(again([before], [hotel(1_000, 500)], [whole], '2026-06').credit).toEqual([]);
	});

	it('an approved return shows its own blocked part again', () => {
		const returns: CreditByReturn[] = [];
		run([{ month: '2026-05', bills: [hotel(1_000, 500)], lines: [whole] }], returns);
		const may = again(returns, [hotel(1_000, 500)], [whole], '2026-05');
		expect(may.rows[0]).toMatchObject({ effect: heads(0, 90, 90), blocked: heads(0, 45, 45) });
		expect(claimedOnBill(returns, 'eb_1')).toEqual({ month: '2026-05', tax: p(180) });
	});

	it('a bill entered after it: its credit is claimed next month with the blocked part; one all blocked moves nothing', () => {
		const [, june] = run([
			{ month: '2026-05', bills: [], lines: [whole] },
			{ month: '2026-06', bills: [hotel(1_000, 500)] },
		]);
		expect(june).toMatchObject({ a5: [0, 135, 135], b1: [0, 45, 45], c: [0, 90, 90] });
		const [, never] = run([
			{ month: '2026-05', bills: [], lines: [line(500, heads(0, 45, 45))] },
			{ month: '2026-06', bills: [hotel(0, 500)] },
		]);
		expect(never && rowsOf(never)).toEqual(NONE);
	});

	it('a dinner entered as blocked and then as claimable is claimed, and 4(B)(1) goes no lower than nil', () => {
		const months = run([
			{ month: '2026-05', bills: [hotel(0, 1_000)], lines: [line(1_000, heads(0, 90, 90))] },
			{ month: '2026-06', bills: [hotel(1_000, 0)] },
			{ month: '2026-07' },
		]);
		expect(months.map(rowsOf)).toEqual([
			{ a5: [0, 90, 90], b1: [0, 90, 90], b2: [0, 0, 0], c: [0, 0, 0] },
			{ a5: [0, 90, 90], b1: [0, 0, 0], b2: [0, 0, 0], c: [0, 90, 90] },
			NONE,
		]);
	});

	it('takes back what rule 37 says on the claimed part alone', () => {
		// Day 180 of a bill of 20 May 2026 is 16 November: December's return.
		const months = run(
			[
				{ month: '2026-05', bills: [hotel(1_000, 500)], lines: [whole] },
				...['06', '07', '08', '09', '10', '11', '12'].map((month) => ({ month: `2026-${month}` })),
			],
			[],
			false,
		);
		expect(rowsOf(months.at(-1) as (typeof months)[number])).toEqual({
			a5: [0, 0, 0],
			b1: [0, 0, 0],
			b2: [0, 90, 90],
			c: [0, -90, -90],
		});
	});
});

describe('an amended bill', () => {
	const may = { month: '2026-05', bills: [hotel(1_000, 500)], lines: [line(1_500, heads(0, 135, 135))] };
	const amended = (taxable: number, tax: TaxHeads, over: Partial<Gstr2bLine> = {}) =>
		line(taxable, tax, {
			key: `${DELHI}|amended|HY9`,
			amends: 'HY/9',
			amendsDate: '2026-05-20',
			...over,
		});

	it('counts for the difference in both rows', () => {
		// The supplier lowers the dinner by ₹200: ₹36 of tax less, all of it blocked.
		const [, june] = run([
			may,
			{ month: '2026-06', bills: [hotel(1_000, 300)], lines: [amended(1_300, heads(0, 117, 117))] },
		]);
		expect(june?.credit).toEqual([['blocked', 'HY/9', 'eb_1', heads(0, -18, -18)]]);
		// Nothing else is in 4(B)(1) to lower, so neither row moves.
		expect(june && rowsOf(june)).toEqual(NONE);
	});

	it('marked as no credit takes the claim back, and the blocked part with it', () => {
		const [, june] = run([
			may,
			{ month: '2026-06', lines: [amended(1_500, heads(0, 135, 135), { itcAvailable: false })] },
		]);
		expect(june?.credit).toEqual([
			['claimed', 'HY/9', 'eb_1', heads(0, -90, -90)],
			['blocked', 'HY/9', 'eb_1', heads(0, -45, -45)],
		]);
	});

	it('that comes once the time to claim is over adds nothing to either row', () => {
		const more = amended(1_800, heads(0, 162, 162));
		const work = match2b({
			month: '2028-01',
			imports: [
				{ month: '2026-05', lines: may.lines, decisions: {} },
				{ month: '2028-01', lines: [more], decisions: { [more.key]: 'accept' } },
			],
			bills: [expenseBill(hotel(1_000, 800)) as NonNullable<ReturnType<typeof expenseBill>>],
			claimable: (_day, month) => month < '2027-12',
			unpaid: new Map(),
			law: LAW,
		});
		expect(work.credit).toEqual([]);
	});
});

describe('a supplier’s credit note on such a bill', () => {
	/** ₹200 off the hall and ₹300 off the dinner: ₹36 and ₹54 of tax. */
	const NOTE = { number: 'CN/2', date: '2026-06-10', cgstINR: 18, sgstINR: 18, igstINR: 0, blockedTaxINR: 54 };
	const credited = (note: Partial<typeof NOTE> = {}) =>
		hotel(1_000, 500, { creditNotes: [{ ...NOTE, ...note }] as unknown as ExpenseBill['creditNotes'] });
	const noteLine = (each: number, over: Partial<Gstr2bLine> = {}) =>
		line(500, heads(0, each, each), {
			key: `${DELHI}|credit|CN2`,
			kind: 'credit',
			number: 'CN/2',
			date: '2026-06-10',
			...over,
		});
	const may = { month: '2026-05', bills: [hotel(1_000, 500)], lines: [line(1_500, heads(0, 135, 135))] };

	it('gives back only the credit that was claimed', () => {
		const [, june] = run([may, { month: '2026-06', bills: [credited()], lines: [noteLine(45)] }]);
		expect(june?.lines).toEqual([['note', 'accept', heads(0, -18, -18), heads(0, -27, -27)]]);
		expect(june?.credit).toEqual([
			['note', 'CN/2', null, heads(0, -18, -18)],
			['note_blocked', 'CN/2', null, heads(0, -27, -27)],
		]);
		// 4(A)(5) can't go below nil, so what the note takes back stands in 4(B)(2); 4(B)(1) has nothing to lower.
		expect(june && rowsOf(june)).toEqual({ a5: [0, 0, 0], b1: [0, 0, 0], b2: [0, 18, 18], c: [0, -18, -18] });
	});

	it('in the month of its bill lowers both rows', () => {
		const [month] = run([
			{
				month: '2026-06',
				bills: [credited()],
				lines: [line(1_500, heads(0, 135, 135)), noteLine(45)],
			},
		]);
		expect(month).toMatchObject({ a5: [0, 90, 90], b1: [0, 18, 18], c: [0, 72, 72] });
	});

	it('of a paisa less than ours never lowers more than the line holds', () => {
		const [, june] = run([
			may,
			{ month: '2026-06', bills: [credited({ blockedTaxINR: 100 })], lines: [noteLine(45)] },
		]);
		expect(june?.credit).toEqual([['note_blocked', 'CN/2', null, heads(0, -45, -45)]]);
	});

	it('with the amount stated on the portal takes back that much and no more', () => {
		const one = noteLine(45);
		const [, june] = run([
			may,
			{
				month: '2026-06',
				bills: [credited()],
				lines: [one],
				decisions: { [one.key]: 'accept' },
				giveBacks: { [one.key]: heads(0, 10, 10) },
			},
		]);
		expect(june?.credit).toEqual([['note', 'CN/2', null, heads(0, -10, -10)]]);
	});

	it('amended later counts for the difference, and an approved return shows its own', () => {
		const returns: CreditByReturn[] = [];
		const june = { month: '2026-06', bills: [credited()], lines: [noteLine(45)] };
		const again = noteLine(36, { key: `${DELHI}|amended_note|CN2`, amends: 'CN/2', amendsDate: '2026-06-10' });
		const july = run(
			[may, june, { month: '2026-07', bills: [credited({ blockedTaxINR: 36 })], lines: [again] }],
			returns,
		).at(-1);
		// ₹9 of each half less than June's note, all of it blocked.
		expect(july?.credit).toEqual([['note_blocked', 'CN/2', null, heads(0, 9, 9)]]);
		const pairs = [...supplierNotePairs([], [], [credited()])];
		expect(pairs).toEqual([
			[noteNumberKey(DELHI, 'CN/2'), expect.objectContaining({ entryId: 'eb_1', blocked: heads(0, 27, 27) })],
		]);
		const shown = match2b({
			month: '2026-06',
			imports: [
				{ month: '2026-05', lines: may.lines, decisions: {} },
				{ month: '2026-06', lines: june.lines, decisions: {} },
			],
			bills: [expenseBill(credited()) as NonNullable<ReturnType<typeof expenseBill>>],
			returns: returns.slice(0, 2),
			noteBill: new Map(pairs.map(([key, pair]) => [key, pair.entryId])),
			law: LAW,
		});
		expect(shown.rows[0]).toMatchObject({ effect: heads(0, -18, -18), blocked: heads(0, -27, -27) });
	});
});

describe('how our papers carry the part', () => {
	it.each([
		['an odd paisa goes to CGST, as the claimable part is split', 0.05, false, { igst: 0, cgst: 3, sgst: 2 }],
		['from another State, all IGST', 0.05, true, { igst: 5, cgst: 0, sgst: 0 }],
	])('%s', (_name, blockedTaxINR, interState, tax) => {
		expect(blockedHeads({ blockedTaxINR, interState })).toEqual(tax);
	});

	it('a bill names it only when it has some, and none under reverse charge', () => {
		expect(expenseBill(hotel(1_000, 500))).toMatchObject({ ...heads(0, 90, 90), blocked: heads(0, 45, 45) });
		expect(expenseBill(hotel(1_000, 0))).not.toHaveProperty('blocked');
		const charged = expenseBill(hotel(1_000, 500, { reverseCharge: true }));
		expect(charged).toMatchObject({ ...heads(0, 135, 135), reverseCharge: true });
		expect(charged).not.toHaveProperty('blocked');
	});

	it('so does a bill paid from petty cash that names our GSTIN', () => {
		const gst = {
			supplierGstin: DELHI,
			supplierName: 'Hotel Yamuna',
			billNumber: 'HY/9',
			billDate: '2026-05-20',
			ratePercent: 5,
			taxablePaise: p(400),
			...{ cgstPaise: p(10), sgstPaise: p(10), igstPaise: 0 },
			showsOurGstin: true,
			credit: 'blocked' as const,
		};
		const paid = (over: Partial<NonNullable<PettyExpense['gst']>>) =>
			pettyBill({ id: 'pc_1', number: 'PC/1', date: '2026-05-21', gst: { ...gst, ...over } });
		expect(paid({})).toMatchObject({ ...NIL, blocked: heads(0, 10, 10), billNumber: 'HY/9' });
		expect(paid({ credit: 'claim' })).toMatchObject(heads(0, 10, 10));
		expect(paid({ credit: 'claim' })).not.toHaveProperty('blocked');
		// Without our GSTIN on it the supplier reports it to nobody, so no 2B lists it.
		expect(paid({ showsOurGstin: false })).toBeNull();
	});
});

describe('a return filed outside against a bill with a blocked part', () => {
	const credit: CreditByReturn['credit'] = [
		{ why: 'claimed', tax: heads(0, 90, 90) },
		{ why: 'blocked', tax: heads(0, 45, 45) },
	].map((row) => ({
		...row,
		why: row.why as 'claimed' | 'blocked',
		supplierGstin: DELHI,
		supplierName: 'Hotel Yamuna',
		number: 'HY/9',
		date: '2026-05-20',
		billId: 'eb_1',
	}));
	it.each([
		['claimed whole and taken back in 4(B)(1)', heads(0, 135, 135), heads(0, 45, 45), null],
		['left out of both rows', heads(0, 90, 90), NIL, null],
		['left out, with goods lost in 4(B)(1)', heads(0, 90, 90), heads(0, 60, 60), null],
		['claimed whole and never taken back', heads(0, 135, 135), NIL, heads(0, 45, 45)],
		['claimed and taken back, with ₹10 too much', heads(0, 145, 145), heads(0, 45, 45), heads(0, 10, 10)],
	])('%s', (_name, net, reversedForGood, differs) => {
		expect(creditNotAsFiled(net, credit, reversedForGood)).toEqual(differs);
	});
});
