import { describe, expect, it } from 'vitest';

import {
	type BooksBill,
	type Gstr2bLine,
	type Gstr2bRow,
	billMatchKey,
	claimedBillKeys,
	notesOnUnclaimedBills,
	reconcile2b,
} from '../src/gst/gstr2b-rules';
import { LAW_YEARS } from '../src/templates/law-packs';

/** The GST financial year's rule (RS-YEARS), which bills are matched within. */
const YEARS = LAW_YEARS.entries;

/**
 * Audit 2 C-15: an amended invoice (2B's B2BA) is matched to the bill it amends, so a bill rejected and then amended by
 * the supplier is claimed; a supplier's credit note on a bill whose credit was never claimed starts as rejected.
 */

const RANG = '27AAKFR1234M1Z5';
const bill = (entryId: string, billNumber: string, igst = 1_800): BooksBill => ({
	entryId,
	entryNumber: `PE/${entryId}`,
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	billNumber,
	billDate: '2026-11-05',
	creditFrom: '2026-11-05',
	taxable: 10_000,
	igst,
	cgst: 0,
	sgst: 0,
});
const line = (number: string, over: Partial<Gstr2bLine> = {}): Gstr2bLine => ({
	key: `${RANG}|invoice|${number}`,
	kind: 'invoice',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	number,
	date: '2026-11-05',
	supplierPeriod: '2026-11',
	filedOn: '2026-12-11',
	taxable: 10_000,
	igst: 1_800,
	cgst: 0,
	sgst: 0,
	reverseCharge: false,
	itcAvailable: true,
	reason: null,
	amends: null,
	...over,
});
const amended = (number: string, amends: string, over: Partial<Gstr2bLine> = {}) =>
	line(number, { key: `${RANG}|amended|${number}`, amends, ...over });

describe('an amended invoice against our bills', () => {
	it('matches the bill by its own number, else by the number it amends, each bill once', () => {
		const rows = reconcile2b(
			[amended('B2', 'B1'), amended('C1', 'C1'), line('D1'), amended('D1X', 'D1'), amended('Z9', 'Z1')],
			[bill('pe_b', 'B1'), bill('pe_c', 'C1'), bill('pe_d', 'D1')],
			{},
			YEARS,
		);
		expect(rows.map((r) => [r.key, r.result, r.entryId, r.action])).toEqual([
			[`${RANG}|amended|B2`, 'matched', 'pe_b', 'accept'],
			[`${RANG}|amended|C1`, 'matched', 'pe_c', 'accept'],
			[`${RANG}|invoice|D1`, 'matched', 'pe_d', 'accept'],
			// D1 is already matched by its original line in the same 2B: the amendment counts for the difference, nil here.
			[`${RANG}|amended|D1X`, 'matched', 'pe_d', 'accept'],
			[`${RANG}|amended|Z9`, 'only_2b', null, 'pending'],
		]);
	});
});

describe('a supplier’s bill numbers, unique only within a financial year (rule 46(b), audit MC-03)', () => {
	it('keys a bill by its GST year, none before GST', () => {
		expect(billMatchKey(RANG, 'B/7', '2016-05-01', YEARS)).toBe(`${RANG}|invoice|B7|`);
		expect(billMatchKey(RANG, 'B/7', '2026-05-01', YEARS)).toBe(`${RANG}|invoice|B7|2026-27`);
	});

	it('never matches a 2B line to last year’s bill of the same number', () => {
		const lastYear = { ...bill('pe_old', 'B7'), billDate: '2026-02-10' };
		const thisYear = bill('pe_new', 'B7');
		const rows = reconcile2b([line('B7')], [lastYear, thisYear], {}, YEARS);
		expect(rows.map((r) => [r.key, r.entryId])).toEqual([
			[`${RANG}|invoice|B7`, 'pe_new'],
			['books|pe_old', 'pe_old'],
		]);
		expect(reconcile2b([line('B7')], [lastYear], {}, YEARS)[0]).toMatchObject({ result: 'only_2b', entryId: null });
	});
});

describe('bills whose credit was claimed', () => {
	const bills = [bill('pe_a', 'A1'), bill('pe_b', 'B1'), bill('pe_c', 'C1'), bill('pe_d', 'D1'), bill('pe_e', 'E1')];

	it('are those matched to a 2B line accepted, recorded so or by default, original or amended', () => {
		const keys = claimedBillKeys(
			[
				{
					lines: [line('A1'), line('B1'), line('C1', { itcAvailable: false }), line('D1', { igst: 999 })],
					// B rejected; C not available (rejected by default); D different, kept pending by default.
					decisions: { [`${RANG}|invoice|B1`]: 'reject' },
				},
				// B amended later and accepted by default; E is reverse charge, claimed through the self-invoice; a
				// supplier's note, accepted by default, is no bill.
				{
					lines: [
						amended('B1A', 'B1'),
						line('E1', { reverseCharge: true }),
						line('CN1', { kind: 'credit', key: `${RANG}|credit|CN1` }),
					],
					decisions: {},
				},
			],
			bills,
			YEARS,
		);
		expect([...keys]).toEqual([`${RANG}|invoice|A1|2026-27`, `${RANG}|invoice|B1|2026-27`]);
	});

	it('include a different bill accepted by hand, never one only in our books', () => {
		const keys = claimedBillKeys(
			[{ lines: [line('D1', { igst: 999 })], decisions: { [`${RANG}|invoice|D1`]: 'accept' } }],
			bills,
			YEARS,
		);
		expect([...keys]).toEqual([`${RANG}|invoice|D1|2026-27`]);
	});
});

describe('a supplier’s credit note on a bill never claimed', () => {
	const note = (number: string): Gstr2bRow => ({
		key: `${RANG}|credit|${number}`,
		result: 'note',
		kind: 'credit',
		supplierGstin: RANG,
		supplierName: 'Rang Textiles',
		number,
		date: '2026-12-02',
		reverseCharge: false,
		itcAvailable: true,
		books: null,
		twoB: { taxable: 1_000, igst: 180, cgst: 0, sgst: 0 },
		entryId: null,
		entryNumber: null,
		action: 'accept',
	});
	const billOf = new Map([
		[`${RANG}|credit|CN1`, `${RANG}|invoice|A1`],
		[`${RANG}|credit|CN2`, `${RANG}|invoice|B1`],
		[`${RANG}|credit|CN3`, `${RANG}|invoice|B1`],
	]);

	it('starts as rejected; one on a claimed bill, one tied to no bill, one decided or a debit note keeps its action', () => {
		const debit = { ...note('DN1'), key: `${RANG}|debit|DN1`, kind: 'debit' as const };
		const rows = notesOnUnclaimedBills(
			[note('CN1'), note('CN2'), note('CN3'), note('CN4'), debit],
			{ [`${RANG}|credit|CN3`]: 'accept' },
			billOf,
			new Set([`${RANG}|invoice|A1`]),
		);
		expect(rows.map((r) => [r.number, r.action])).toEqual([
			['CN1', 'accept'],
			['CN2', 'reject'],
			['CN3', 'accept'],
			['CN4', 'accept'],
			['DN1', 'accept'],
		]);
	});
});
