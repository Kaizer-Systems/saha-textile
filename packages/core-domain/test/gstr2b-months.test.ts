import { describe, expect, it } from 'vitest';

import {
	claimFrom2b,
	match2b,
	mayStayPending,
	noteNumberKey,
	parseGstr2b,
	restrictedIn2b,
	type BooksBill,
	type Gstr2bLine,
	type Gstr2bMonth,
	type TaxHeads,
} from '../src/gst/gstr2b-rules';
import { GST_LAW, GST_RETURN_RULES, LAW_YEARS } from '../src/templates/law-packs';

/**
 * Money truth table (audits C-15, C4-1.04): the credit each month's 2B gives GSTR-3B 4(A)(5), over the months a bill,
 * its amendment and a supplier's note take. Amounts are paise.
 */

const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];
const RULES = GST_RETURN_RULES.entries;
const RANG = '19AAKFR1234M1Z5';
const tax = (each: number): TaxHeads => ({ igst: 0, cgst: each, sgst: each });
const NIL = tax(0);

const bill = (id: string, number: string, each: number, billDate = '2026-04-10', creditFrom = billDate): BooksBill => ({
	entryId: id,
	entryNumber: `PE/${id}`,
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	billNumber: number,
	billDate,
	creditFrom,
	taxable: each * 40,
	...tax(each),
});
const line = (number: string, each: number, over: Partial<Gstr2bLine> = {}): Gstr2bLine => ({
	key: `${RANG}|${over.kind ?? 'invoice'}|${number}`,
	kind: 'invoice',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	number,
	date: '2026-04-10',
	supplierPeriod: '2026-04',
	filedOn: null,
	taxable: each * 40,
	...tax(each),
	reverseCharge: false,
	itcAvailable: true,
	reason: null,
	amends: null,
	...over,
});
const amended = (number: string, amends: string, each: number, over: Partial<Gstr2bLine> = {}) =>
	line(number, each, { key: `${RANG}|amended|${number}`, amends, ...over });
const amendedNote = (number: string, amends: string, each: number, over: Partial<Gstr2bLine> = {}) =>
	line(number, each, { key: `${RANG}|amended_note|${number}`, kind: 'credit', amends, ...over });
const inv = (n: string) => `${RANG}|invoice|${n}`;

/** Each month's credit from 2B (each half), April first. */
const claims = (
	months: readonly Gstr2bMonth[],
	bills: readonly BooksBill[],
	more: Partial<Parameters<typeof match2b>[0]> = {},
) =>
	months.map(({ month }) => {
		const { rows } = match2b({ month, imports: months, bills, law: LAW, rules: RULES, ...more });
		const claim = claimFrom2b(rows);
		expect(claim.sgst).toBe(claim.cgst);
		return claim.cgst;
	});
const month = (
	at: string,
	lines: Gstr2bLine[],
	decisions: Gstr2bMonth['decisions'] = {},
	giveBacks = {},
): Gstr2bMonth => ({
	month: at,
	lines,
	decisions,
	giveBacks,
});

describe('a bill kept pending, then claimed (C-15)', () => {
	it.each([
		[
			'recorded as pending in April, back in May’s 2B',
			[month('2026-04', [line('B1', 250)], { [inv('B1')]: 'pending' }), month('2026-05', [line('B1', 250)])],
			[0, 250],
		],
		[
			'different in April and nobody recorded anything: carried, and claimed when accepted in June',
			[
				month('2026-04', [line('B1', 200)]),
				month('2026-05', []),
				month('2026-06', [], { [inv('B1')]: 'accept' }),
				month('2026-07', []),
			],
			[0, 0, 200, 0],
		],
		[
			'kept pending on the carried line in May: still there in June',
			[
				month('2026-04', [line('B1', 200)]),
				month('2026-05', [], { [inv('B1')]: 'pending' }),
				month('2026-06', [], { [inv('B1')]: 'accept' }),
			],
			[0, 0, 200],
		],
		[
			'accepted in April: never offered again',
			[month('2026-04', [line('B1', 250)]), month('2026-05', []), month('2026-06', [line('B1', 250)])],
			[250, 0, 0],
		],
		[
			'rejected in April, amended by the supplier in May',
			[
				month('2026-04', [line('B1', 200)], { [inv('B1')]: 'reject' }),
				month('2026-05', [amended('B1', 'B1', 250)]),
			],
			[0, 250],
		],
	] as const)('%s', (_name, months, expected) => {
		expect(claims(months, [bill('pe_1', 'B1', 250)])).toEqual(expected);
	});

	it('shows the carried line with its month until its time to claim is over, and the bill as claimed only once', () => {
		const imports = [month('2026-04', [line('B1', 200)]), month('2026-05', [])];
		const at = (m: string, claimable = () => true) =>
			match2b({ month: m, imports, bills: [bill('pe_1', 'B1', 250)], law: LAW, rules: RULES, claimable }).rows;
		expect(at('2026-05')).toMatchObject([{ key: inv('B1'), fromMonth: '2026-04', action: 'pending' }]);
		expect(at('2026-05', () => false)).toEqual([]);
	});
});

describe('an amended bill (C4-1.04)', () => {
	it.each([
		['up, our bill holds the right tax: the rest is claimed', 200, 250, [200, 50]],
		['up, past what our bill holds: never more than our bill', 250, 300, [250, 0]],
		['down after the claim: the excess goes back', 250, 200, [250, -50]],
		['down to nothing: all of it goes back', 250, 0, [250, -250]],
	] as const)('%s', (_name, first, second, expected) => {
		const months = [
			month('2026-04', [line('B1', first)], { [inv('B1')]: 'accept' }),
			month('2026-05', [amended('B1', 'B1', second)]),
		];
		expect(claims(months, [bill('pe_1', 'B1', 250)])).toEqual(expected);
	});

	it('counts each amendment against what stands, twice in a row, renumbered, and in the same 2B as its original', () => {
		const months = [
			month('2026-04', [line('B1', 150), amended('B1A', 'B1', 200)], { [inv('B1')]: 'accept' }),
			month('2026-05', [amended('B1B', 'B1', 250)]),
			month('2026-06', [amended('B1C', 'B1', 100)]),
		];
		expect(claims(months, [bill('pe_1', 'B1', 250)])).toEqual([200, 50, -150]);
	});

	it('gives the credit back when the amendment makes it not available, and claims nothing more past the time limit', () => {
		const months = [
			month('2026-04', [line('B1', 200)], { [inv('B1')]: 'accept' }),
			month('2026-05', [amended('B1', 'B1', 200, { itcAvailable: false })]),
		];
		expect(claims(months, [bill('pe_1', 'B1', 250)])).toEqual([200, -200]);
		const up = [
			month('2026-04', [line('B1', 200)], { [inv('B1')]: 'accept' }),
			month('2026-05', [amended('B1', 'B1', 250)]),
		];
		const over = { claimable: (_day: string, m: string) => m === '2026-04' };
		expect(claims(up, [bill('pe_1', 'B1', 250)], over)).toEqual([200, 0]);
	});

	it('takes back the amount stated on the portal, from the October 2025 period on', () => {
		const at = (first: string, second: string) => [
			month(first, [line('B1', 250, { date: `${first}-10` })]),
			month(second, [amended('B1', 'B1', 200, { date: `${first}-10` })], {}, { [`${RANG}|amended|B1`]: tax(30) }),
		];
		const on = (day: string) => [bill('pe_1', 'B1', 250, day)];
		expect(claims(at('2026-04', '2026-05'), on('2026-04-10'))).toEqual([250, -30]);
		expect(claims(at('2025-08', '2025-09'), on('2025-08-10'))).toEqual([250, -50]);
	});
});

describe('a supplier’s notes (C-15, C4-1.04)', () => {
	const cn = (n: string) => `${RANG}|credit|${n}`;
	const months = (decisions: Gstr2bMonth['decisions'] = {}, giveBacks = {}) => [
		month('2026-04', [line('B1', 250), line('B2', 100)], { [inv('B2')]: 'reject' }),
		month(
			'2026-05',
			[line('CN1', 40, { kind: 'credit' }), line('CN2', 20, { kind: 'credit' })],
			decisions,
			giveBacks,
		),
	];
	const bills = [bill('pe_1', 'B1', 250), bill('pe_2', 'B2', 100)];
	const noteBill = new Map([
		[noteNumberKey(RANG, 'CN-1'), 'pe_1'],
		[noteNumberKey(RANG, 'CN2'), 'pe_2'],
	]);

	it('take back their tax on a claimed bill, nothing on one never claimed, or what was stated', () => {
		expect(claims(months(), bills, { noteBill })).toEqual([250, -40]);
		expect(claims(months({ [cn('CN2')]: 'accept' }), bills, { noteBill })).toEqual([250, -60]);
		const stated = { [cn('CN1')]: tax(15), [cn('CN2')]: NIL };
		expect(claims(months({ [cn('CN1')]: 'accept', [cn('CN2')]: 'accept' }, stated), bills, { noteBill })).toEqual([
			250, -15,
		]);
	});

	it('take nothing back on a bill accepted with nothing claimed, by default or as the rule says', () => {
		// ₹10,000 and ₹500 of GST, of which our books claim nothing; then the supplier's note with ₹100 of GST.
		const nothing = [{ ...bill('pe_3', 'B3', 25_000), ...NIL }];
		const lines = [
			month('2026-04', [line('B3', 25_000)], { [inv('B3')]: 'accept' }),
			month('2026-05', [line('CN3', 5_000, { kind: 'credit' })]),
		];
		const onIt = { noteBill: new Map([[noteNumberKey(RANG, 'CN3'), 'pe_3']]) };
		expect(claims(lines, nothing, onIt)).toEqual([0, 0]);
		const rules = RULES.map((entry) => (entry.key === 'ims_unclaimed_note' ? { ...entry, code: 'accept' } : entry));
		expect(claims(lines, nothing, { ...onIt, rules })).toEqual([0, 0]);
	});

	it('start as the rule says: accepted with nothing given back, once the CA’s answer is an entry', () => {
		const rules = RULES.map((entry) => (entry.key === 'ims_unclaimed_note' ? { ...entry, code: 'accept' } : entry));
		const { rows } = match2b({ month: '2026-05', imports: months(), bills, law: LAW, rules, noteBill });
		expect(rows.find((row) => row.number === 'CN2')).toMatchObject({ action: 'accept', giveBack: NIL });
		expect(claims(months(), bills, { noteBill, rules })).toEqual([250, -40]);
	});

	it('amended, count for the difference from the note they amend; one we never saw waits for a person', () => {
		const later = [
			...months(),
			month('2026-06', [amendedNote('CN1A', 'CN1', 60), amendedNote('CN9A', 'CN9', 70)]),
			month('2026-07', [amendedNote('CN1B', 'CN1', 10, { kind: 'credit' })]),
			month('2026-08', [amendedNote('CN2A', 'CN2', 20)]),
		];
		expect(claims(later, bills, { noteBill })).toEqual([250, -40, -20, 50, -20]);
	});

	it('can be kept pending for one of the GSTIN’s return periods', () => {
		const apart = (from: string, to: string) => Number(to.slice(5)) - Number(from.slice(5));
		expect(mayStayPending(null, '2026-05', RULES, apart)).toBe(true);
		expect(mayStayPending('2026-05', '2026-05', RULES, apart)).toBe(true);
		expect(mayStayPending('2026-04', '2026-05', RULES, apart)).toBe(false);
		expect(mayStayPending('2025-08', '2025-09', RULES, apart)).toBe(true);
	});
});

describe('credit 2B marks as not available (4(D)(2))', () => {
	it('adds the month’s own lines, a credit note off, never reverse charge or a carried line', () => {
		const no = { itcAvailable: false } as const;
		const { rows } = match2b({
			month: '2026-05',
			imports: [
				month('2026-05', [
					line('B1', 250, no),
					line('CN1', 40, { ...no, kind: 'credit' }),
					line('B2', 90, { ...no, reverseCharge: true }),
					line('B3', 10),
				]),
			],
			bills: [],
			law: LAW,
			rules: RULES,
		});
		expect(restrictedIn2b(rows)).toEqual(tax(210));
	});
});

describe('reading amended notes from the 2B file (CDNRA)', () => {
	it('names the note each amends and that note’s day', () => {
		const { lines, notRead } = parseGstr2b({
			gstin: 'X',
			rtnprd: '052026',
			docdata: {
				cdnra: [
					{
						ctin: RANG,
						nt: [
							{
								ntnum: 'CN-1A',
								dt: '02-05-2026',
								ontnum: 'CN-1',
								ontdt: '20-04-2026',
								typ: 'C',
								cgst: 0.6,
							},
							{ ntnum: 'DN-2', dt: '03-05-2026', typ: 'D', cgst: 0.1 },
						],
					},
				],
			},
		});
		expect(notRead).toEqual([]);
		expect(lines).toMatchObject([
			{ key: `${RANG}|amended_note|CN1A`, kind: 'credit', amends: 'CN-1', amendsDate: '2026-04-20', cgst: 60 },
			{ key: `${RANG}|amended_note|DN2`, kind: 'debit', amends: 'DN-2', amendsDate: null, cgst: 10 },
		]);
	});
});
