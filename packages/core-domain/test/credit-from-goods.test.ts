import type { ExpenseBill, GstReturnCredit, PettyExpense, PurchaseEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { creditTotals, type Rule37Bill } from '../src/gst/credit-moves';
import { creditOfApprovedReturn } from '../src/gst/credit-catch-up';
import { billClaimEndsOn, claimableIn, unpaidLimitDay } from '../src/gst/gst-law';
import {
	claimFrom2b,
	match2b,
	type BooksBill,
	type CreditByReturn,
	type Gstr2bLine,
	type Gstr2bMonth,
	type TaxHeads,
} from '../src/gst/gstr2b-rules';
import { lapsedCredit } from '../src/gst/lapsed-credit';
import { pettyBill } from '../src/gst/provider-bills';
import { creditFromDay, expenseBill, purchaseBill } from '../src/gst/supplier-bills';
import { GST_LAW, GST_RETURN_RULES, LAW_YEARS } from '../src/templates/law-packs';

/**
 * Credit is claimed from the later of the bill's day and the day its goods came (s.16(2)(a) and (b)). The bill of these
 * cases: ₹40,000 with CGST ₹1,000 and SGST ₹1,000, dated 28 March 2027, its goods received on 3 April 2027.
 */

const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];
const RANG = '19AAKFR1234M1Z5';
const HALF = 1_000_00;
const KEY = `${RANG}|invoice|RT/881`;
const tax = (each: number): TaxHeads => ({ igst: 0, cgst: each, sgst: each });

const bill = (over: Partial<BooksBill> = {}): BooksBill => ({
	entryId: 'pe_1',
	entryNumber: 'PE/27-28/000004',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	billNumber: 'RT/881',
	billDate: '2027-03-28',
	creditFrom: '2027-04-03',
	taxable: 40_000_00,
	...tax(HALF),
	...over,
});
const line = (over: Partial<Gstr2bLine> = {}): Gstr2bLine => ({
	key: KEY,
	kind: 'invoice',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	number: 'RT/881',
	date: '2027-03-28',
	supplierPeriod: '2027-03',
	filedOn: null,
	taxable: 40_000_00,
	...tax(HALF),
	reverseCharge: false,
	itcAvailable: true,
	reason: null,
	amends: null,
	...over,
});
const twoB = (month: string, lines: Gstr2bLine[] = [], decisions: Gstr2bMonth['decisions'] = {}): Gstr2bMonth => ({
	month,
	lines,
	decisions,
});
const look = (month: string, imports: Gstr2bMonth[], bills = [bill()], returns: CreditByReturn[] = []) =>
	match2b({
		month,
		imports: imports.filter((one) => one.month <= month),
		bills,
		returns,
		law: LAW,
		rules: GST_RETURN_RULES.entries,
	});
/** One half of each month's credit from 2B, every month's return approved before the next is worked out. */
const claims = (imports: Gstr2bMonth[], bills = [bill()]) => {
	const returns: CreditByReturn[] = [];
	return imports.map(({ month }) => {
		const { credit, rows } = match2b({
			month,
			imports: imports.filter((one) => one.month <= month),
			bills,
			returns,
			unpaid: new Map(),
			law: LAW,
			rules: GST_RETURN_RULES.entries,
		});
		returns.push({ months: [month], credit });
		const { from2b } = creditTotals(credit);
		expect(from2b).toEqual(claimFrom2b(rows));
		expect(from2b.sgst).toBe(from2b.cgst);
		return from2b.cgst;
	});
};

describe('the first day a bill’s credit may be claimed', () => {
	it.each([
		['goods after the bill', '2027-03-28', '2027-04-03', '2027-04-03'],
		['goods before the bill', '2027-05-03', '2027-04-28', '2027-05-03'],
		['the same day', '2027-04-03', '2027-04-03', '2027-04-03'],
	])('%s: the later of the two', (_what, billDate, receivedOn, from) => {
		expect(creditFromDay(billDate, receivedOn)).toBe(from);
	});

	it('is the goods’ day of a purchase, the bill’s own day of an expense, and the day a petty cash bill was paid', () => {
		const totals = { taxableINR: 40_000, cgstINR: 1_000, sgstINR: 1_000, igstINR: 0 };
		const paper = { id: 'x', number: 'N/1', supplierGstin: RANG, supplierName: 'Rang Textiles', billNumber: 'B' };
		const purchase = {
			...paper,
			itcClaimable: true,
			billDate: '2027-03-28',
			goodsReceivedOn: '2027-04-03',
			totals,
		};
		expect(purchaseBill(purchase as unknown as PurchaseEntry)?.creditFrom).toBe('2027-04-03');
		const service = { ...paper, billDate: '2027-03-28', interState: false, blockedTaxINR: 0, ...totals };
		expect(expenseBill(service as unknown as ExpenseBill)?.creditFrom).toBe('2027-03-28');
		// Under reverse charge too: its credit is the self-invoice's, by a time rule of its own.
		const charged = { ...service, reverseCharge: true } as unknown as ExpenseBill;
		expect(expenseBill(charged)).toMatchObject({ creditFrom: '2027-03-28', reverseCharge: true });
		const petty = {
			id: 'pc_1',
			number: 'PC/1',
			date: '2027-04-02',
			gst: {
				supplierGstin: RANG,
				supplierName: 'Rang Textiles',
				billNumber: 'B',
				billDate: '2027-03-31',
				ratePercent: 18,
				taxablePaise: 1_000_00,
				cgstPaise: 90_00,
				sgstPaise: 90_00,
				igstPaise: 0,
				showsOurGstin: true,
				credit: 'claim',
			},
		} satisfies Pick<PettyExpense, 'id' | 'number' | 'date' | 'gst'>;
		expect(pettyBill(petty)?.creditFrom).toBe('2027-04-02');
	});
});

describe('a bill of March whose goods came in April', () => {
	it.each([
		['nothing recorded: April claims it by itself', [twoB('2027-03', [line()]), twoB('2027-04')], [0, HALF]],
		[
			'accepted on the portal in March: April still claims it',
			[twoB('2027-03', [line()], { [KEY]: 'accept' }), twoB('2027-04'), twoB('2027-05')],
			[0, HALF, 0],
		],
		[
			'kept pending on the portal, which lists it again in April',
			[twoB('2027-03', [line()], { [KEY]: 'pending' }), twoB('2027-04', [line()]), twoB('2027-05')],
			[0, HALF, 0],
		],
		['rejected: never claimed', [twoB('2027-03', [line()], { [KEY]: 'reject' }), twoB('2027-04')], [0, 0]],
		['its supplier filed late, in April', [twoB('2027-03'), twoB('2027-04', [line()])], [0, HALF]],
		[
			'2B says its credit is not available: never claimed',
			[twoB('2027-03', [line({ itcAvailable: false })]), twoB('2027-04')],
			[0, 0],
		],
	] satisfies [string, Gstr2bMonth[], number[]][])('%s', (_what, months, claimed) => {
		expect(claims(months)).toEqual(claimed);
	});

	it('waits as long as the goods do, and a bill dated after its goods waits for its own day', () => {
		const months = ['2027-03', '2027-04', '2027-05', '2027-06'];
		const from = (first: Gstr2bMonth) => [first, ...months.slice(1).map((month) => twoB(month))];
		expect(claims(from(twoB('2027-03', [line()])), [bill({ creditFrom: '2027-06-30' })])).toEqual([0, 0, 0, HALF]);
		// Our entry has the bill on 3 May; the supplier reported it in April, when the goods came.
		const may = bill({ billDate: '2027-05-03', creditFrom: '2027-05-03' });
		const april = line({ date: '2027-04-28' });
		expect(claims([twoB('2027-04', [april]), twoB('2027-05'), twoB('2027-06')], [may])).toEqual([0, HALF, 0]);
	});

	it('is found by March’s line, which stays pending and names the day, and is not looked for in April’s again', () => {
		const undecidedAndAccepted: Gstr2bMonth['decisions'][] = [{}, { [KEY]: 'accept' }];
		for (const decisions of undecidedAndAccepted) {
			const { rows } = look('2027-03', [twoB('2027-03', [line()], decisions)]);
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				result: 'matched',
				entryId: 'pe_1',
				action: 'pending',
				effect: tax(0),
				creditFrom: '2027-04-03',
			});
			expect(claimFrom2b(rows)).toEqual(tax(0));
		}
		const { rows } = look('2027-04', [twoB('2027-03', [line()]), twoB('2027-04')]);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ action: 'accept', effect: tax(HALF), creditFrom: null, fromMonth: '2027-03' });
	});

	it('is not missing from March’s 2B while its credit is not open, and is held in April until the supplier files', () => {
		expect(look('2027-03', [twoB('2027-03')]).rows).toEqual([]);
		expect(look('2027-04', [twoB('2027-04')]).rows).toMatchObject([{ result: 'only_books', action: 'held' }]);
	});

	it('claims nothing under reverse charge in either month, and its line is settled at once', () => {
		const charged = bill({ reverseCharge: true });
		const months = [twoB('2027-03', [line({ reverseCharge: true })]), twoB('2027-04')];
		expect(claims(months, [charged])).toEqual([0, 0]);
		expect(look('2027-03', months, [charged]).rows).toMatchObject([{ action: 'accept', creditFrom: null }]);
		expect(look('2027-04', months, [charged]).rows).toEqual([]);
	});
});

describe('what a return claimed before the goods came', () => {
	const row: GstReturnCredit = {
		why: 'claimed',
		supplierGstin: RANG,
		supplierName: 'Rang Textiles',
		number: 'RT/881',
		date: '2027-03-28',
		billId: 'pe_1',
		tax: tax(HALF),
	};
	const march: CreditByReturn = { months: ['2027-03'], credit: [row] };

	it('stays as filed: March shows it, and April claims it no second time', () => {
		const imports = [twoB('2027-03', [line()]), twoB('2027-04', [line()]), twoB('2027-05')];
		const at = (month: string) => look(month, imports, [bill({ creditFrom: '2027-05-04' })], [march]);
		expect(at('2027-03').rows).toMatchObject([{ action: 'accept', effect: tax(HALF), creditFrom: null }]);
		expect(claimFrom2b(at('2027-04').rows)).toEqual(tax(0));
		expect(at('2027-04').standing.get('pe_1')).toEqual(tax(HALF));
		expect(claimFrom2b(at('2027-05').rows)).toEqual(tax(0));
	});

	it('is written on a return approved before returns kept their list, which counted a bill from its own day', () => {
		const found = creditOfApprovedReturn({
			months: ['2027-03'],
			earlier: [],
			draft: {
				month: '2027-03',
				portal: { itc_elg: { itc_avl: [{ ty: 'OTH', iamt: 0, camt: 1_000, samt: 1_000 }], itc_rev: [] } },
				adjustments: [],
			},
			imports: [twoB('2027-03', [line()])],
			bills: [bill()],
			late: [],
			unpaid: new Map(),
			law: LAW,
			rules: GST_RETURN_RULES.entries,
		});
		expect(found).toEqual({ credit: [row], differs: null });
	});
});

describe('the other limits still count from the bill’s own day', () => {
	it('rule 37: 180 days from 28 March 2027 end on 24 September, so October’s claim goes back in October', () => {
		expect(unpaidLimitDay('2027-03-28', LAW)).toBe('2027-09-24');
		const late = bill({ creditFrom: '2027-10-04' });
		const unpaid: Rule37Bill = {
			entryId: 'pe_1',
			billDate: '2027-03-28',
			dueOn: '2027-09-24',
			totalPaise: 42_000_00,
			creditedPaise: 0,
			payments: [],
		};
		const { credit, reversals } = match2b({
			month: '2027-10',
			imports: [twoB('2027-03', [line()])],
			bills: [late],
			unpaid: new Map([['pe_1', unpaid]]),
			law: LAW,
			rules: GST_RETURN_RULES.entries,
		});
		const { from2b, unpaid: back } = creditTotals(credit);
		expect([from2b.cgst, back.cgst]).toEqual([HALF, HALF]);
		// Never used before it went back, so it bears no interest.
		expect(reversals).toEqual([]);
	});

	it('s.16(4): a bill of 2026-27 is claimed by 30 November 2027, whenever its goods came', () => {
		const none = new Map<string, string>();
		const claimable = (day: string, month: string) =>
			claimableIn(month, 'monthly', billClaimEndsOn(day, LAW, none));
		const at = (month: string, creditFrom: string) =>
			claimFrom2b(
				match2b({
					month,
					imports: [twoB('2027-03', [line()])],
					bills: [bill({ creditFrom })],
					claimable,
					law: LAW,
					rules: GST_RETURN_RULES.entries,
				}).rows,
			).cgst;
		// October's return is the last one filed by then.
		expect([at('2027-10', '2027-10-30'), at('2027-11', '2027-11-02')]).toEqual([HALF, 0]);
	});

	it('lost credit is dated the day after the limit, or the day the goods came when that is later still', () => {
		const lost = (creditFrom: string) =>
			lapsedCredit({
				bills: [{ ...bill({ creditFrom }), kind: 'purchase', locationId: 'loc_wh' }],
				claims: new Map(),
				filed3b: new Map(),
				law: LAW,
				annual: new Map(),
				schemeOf: () => 'monthly',
				today: '2027-12-20',
			}).map(({ endsOn, lapsedOn }) => [endsOn, lapsedOn]);
		expect(lost('2027-04-03')).toEqual([['2027-11-30', '2027-12-01']]);
		expect(lost('2027-12-09')).toEqual([['2027-11-30', '2027-12-09']]);
	});
});
