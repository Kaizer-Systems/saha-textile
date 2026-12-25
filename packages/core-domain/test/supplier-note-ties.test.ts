import type { GstReturnCredit } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { claimedOnBill, creditTotals, type Rule37Bill } from '../src/gst/credit-moves';
import {
	match2b,
	noteNumberKey,
	type BooksBill,
	type CreditByReturn,
	type Gstr2bLine,
	type Gstr2bMonth,
	type Gstr2bRow,
	type TaxHeads,
} from '../src/gst/gstr2b-rules';
import { GST_LAW, GST_RETURN_RULES, LAW_YEARS } from '../src/templates/law-packs';

/**
 * Money truth table: ₹18 of credit (900 paise a half) claimed on bill B1 in April, then a supplier's credit note on it
 * and our entry voided or entered again, in either order. Whatever comes first, what was claimed goes back once. Each
 * month's return is worked out with the books as they stood then, approved, and handed to the ones after it.
 */

const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];
const RANG = '19AAKFR1234M1Z5';
const tax = (each: number): TaxHeads => ({ igst: 0, cgst: each, sgst: each });
const bill = (number: string, each: number, entryId = `pe_${number}`): BooksBill => ({
	entryId,
	entryNumber: `PE/${entryId}`,
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	billNumber: number,
	billDate: '2026-04-10',
	creditFrom: '2026-04-10',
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
const note = (each: number, number = 'CN1', over: Partial<Gstr2bLine> = {}) =>
	line(number, each, { kind: 'credit', date: '2026-05-05', ...over });
const CN1 = `${RANG}|credit|CN1`;

/** What happens in a month: the books' bills from then on, the notes its 2B brings and what a person says. */
type Step = Partial<Omit<Gstr2bMonth, 'month' | 'lines'>> & { bills?: BooksBill[]; lines?: Gstr2bLine[] };
const MONTHS = ['2026-04', '2026-05', '2026-06', '2026-07'];
const said = (billId: string | null, action: 'accept' | 'reject' = 'accept'): Step => ({
	decisions: { [CN1]: action },
	noteBills: { [CN1]: billId },
});

/** The months one after another: each return's credit (a half, in paise) and the month's rows. */
function run(steps: Step[], more: { unpaid?: Map<string, Rule37Bill>[]; noteBill?: Map<string, string> } = {}) {
	const returns: CreditByReturn[] = [];
	const imports: Gstr2bMonth[] = [];
	const rows: Gstr2bRow[][] = [];
	let bills: BooksBill[] = [];
	const credit = MONTHS.map((month, n) => {
		const { bills: now, lines = [], decisions = {}, ...step } = steps[n] ?? {};
		bills = now ?? bills;
		imports.push({ month, lines, decisions, ...step });
		const found = match2b({
			month,
			imports,
			bills,
			returns,
			unpaid: more.unpaid?.[n] ?? new Map(),
			noteBill: more.noteBill,
			law: LAW,
			rules: GST_RETURN_RULES.entries,
		});
		returns.push({ months: [month], credit: found.credit });
		rows.push(found.rows);
		const { from2b, changed, unpaid, paid } = creditTotals(found.credit);
		return from2b.cgst - changed.cgst - unpaid.cgst + paid.cgst;
	});
	const row = (n: number, number = 'CN1') => rows[n]?.find((one) => one.number === number);
	return { credit, row, returns };
}
const B1 = bill('B1', 900);
const APRIL: Step = { bills: [B1], lines: [line('B1', 900)] };
const VOID: Step = { bills: [] };

describe('a supplier’s credit note, and the entry it cancels voided or entered again', () => {
	it.each<[string, Step[], number[]]>([
		['the whole, in the month of the void', [APRIL, { ...VOID, lines: [note(900)] }], [900, -900, 0, 0]],
		['the whole, a month after the void', [APRIL, VOID, { lines: [note(900)] }], [900, -900, 0, 0]],
		[
			'the whole, a month after the void, accepted by a person',
			[APRIL, VOID, { lines: [note(900)], decisions: { [CN1]: 'accept' } }],
			[900, -900, 0, 0],
		],
		[
			'the whole, a month before the void',
			[APRIL, { lines: [note(900)], ...said('pe_B1') }, VOID],
			[900, -900, 0, 0],
		],
		['a part, in the month of the void', [APRIL, { ...VOID, lines: [note(500)] }], [900, -900, 0, 0]],
		['a part, a month after the void', [APRIL, VOID, { lines: [note(500)] }], [900, -900, 0, 0]],
		[
			'a part, a month before the void',
			[APRIL, { lines: [note(500)], ...said('pe_B1') }, VOID],
			[900, -500, -400, 0],
		],
		[
			'two parts, one on each side of the void',
			[APRIL, { lines: [note(500)], ...said('pe_B1') }, VOID, { lines: [note(300, 'CN2')] }],
			[900, -500, -400, 0],
		],
		[
			'a part, and the entry made again for the rest in the same month',
			[APRIL, { bills: [bill('B1', 400, 'pe_2')], lines: [note(500)] }],
			[900, -500, 0, 0],
		],
		[
			'a part, a month after the entry was made again for the rest',
			[APRIL, { bills: [bill('B1', 400, 'pe_2')] }, { lines: [note(500)] }],
			[900, -500, 0, 0],
		],
		[
			'a part, a month before the entry was made again for the rest',
			[APRIL, { lines: [note(500)], ...said('pe_B1') }, { bills: [bill('B1', 400, 'pe_2')] }],
			[900, -500, 0, 0],
		],
		[
			'rejected by a person: the void alone gives the credit back',
			[APRIL, { ...VOID, lines: [note(900)], decisions: { [CN1]: 'reject' } }],
			[900, -900, 0, 0],
		],
		[
			'amended down after the void: the void gives back what the note no longer does',
			[
				APRIL,
				{ ...VOID, lines: [note(900)] },
				{ lines: [note(500, 'CN1A', { key: `${RANG}|amended_note|CN1A`, amends: 'CN1' })] },
			],
			[900, -900, 0, 0],
		],
	])('%s: what was claimed goes back once', (_what, steps, expected) => {
		expect(run(steps).credit).toEqual(expected);
	});

	it('is set against the voided entry of its own amount, though the supplier’s other bills stand', () => {
		const others = [bill('B2', 5_000), bill('B3', 700)];
		const april = { bills: [B1, ...others], lines: [line('B1', 900), line('B2', 5_000), line('B3', 700)] };
		const whole = run([april, { bills: others, lines: [note(900)] }]);
		expect(whole.credit).toEqual([6_600, -900, 0, 0]);
		expect(whole.row(1)).toMatchObject({ action: 'accept', tie: { billId: 'pe_B1', how: 'only', asks: false } });
		// Two voided entries of one amount take a note each.
		const twins = { bills: [B1, bill('B4', 900)], lines: [line('B1', 900), line('B4', 900)] };
		const both = run([twins, { bills: [], lines: [note(900), note(900, 'CN2')] }]);
		expect(both.credit).toEqual([1_800, -1_800, 0, 0]);
		expect([both.row(1)?.tie?.billId, both.row(1, 'CN2')?.tie?.billId]).toEqual(['pe_B1', 'pe_B4']);
	});

	it('gives back once also the credit rule 37 had taken back', () => {
		const unpaid = new Map<string, Rule37Bill>([
			[
				'pe_B1',
				{
					entryId: 'pe_B1',
					billDate: '2025-10-01',
					totalPaise: 37_800,
					creditedPaise: 0,
					payments: [],
					dueOn: '2026-04-20',
				},
			],
		]);
		const { credit } = run([APRIL, {}, { ...VOID, lines: [note(900)] }], {
			unpaid: [unpaid, unpaid, new Map(), new Map()],
		});
		expect(credit).toEqual([900, -900, 0, 0]);
	});

	it('leaves on the bill only what the note did not take, for the void to say', () => {
		const { returns } = run([APRIL, { lines: [note(500)], ...said('pe_B1') }]);
		expect(claimedOnBill(returns, 'pe_B1')).toEqual({ month: '2026-04', tax: 800 });
		const whole = run([APRIL, { lines: [note(900)], ...said('pe_B1') }]);
		expect(claimedOnBill(whole.returns, 'pe_B1')).toBeNull();
	});
});

describe('a supplier’s note our books tie to no bill', () => {
	const others = [bill('B2', 5_000)];
	const april: Step = { bills: [B1, ...others], lines: [line('B1', 900), line('B2', 5_000)] };

	it('is asked about, with the bills it can be on, and counts for nothing until someone answers', () => {
		const { credit, row } = run([april, { bills: others, lines: [note(500)] }]);
		expect(credit).toEqual([5_900, -900, 0, 0]);
		expect(row(1)).toMatchObject({
			action: 'pending',
			tie: {
				billId: null,
				how: null,
				asks: true,
				choices: [
					{ billId: 'pe_B1', number: 'B1', gone: true },
					{ billId: 'pe_B2', number: 'B2', gone: false },
				],
			},
		});
		// Carried to the next month until it is answered.
		expect(row(2)).toMatchObject({ action: 'pending', fromMonth: '2026-05', tie: { asks: true } });
	});

	it.each<[string, Step, number]>([
		['on the voided one: it went back with the void', said('pe_B1'), -900],
		['on one still standing: its own amount goes back too', said('pe_B2'), -1_400],
		['on none of them: its own amount goes back', said(null), -1_400],
		['on none of them, and nothing to give back', { ...said(null), giveBacks: { [CN1]: tax(0) } }, -900],
		['rejected', { decisions: { [CN1]: 'reject' } }, -900],
	])('%s', (_what, answer, expected) => {
		const { credit, row } = run([april, { bills: others, lines: [note(500)], ...answer }]);
		expect(credit).toEqual([5_900, expected, 0, 0]);
		expect(row(1)?.tie?.asks).toBe(false);
	});

	it('is asked about with every bill still posted, with a voided one of the same amount as another, and as a debit note', () => {
		expect(run([APRIL, { lines: [note(900)] }]).row(1)).toMatchObject({ action: 'pending', tie: { asks: true } });
		const twin = bill('B5', 900);
		const both = { bills: [B1, twin], lines: [line('B1', 900), line('B5', 900)] };
		expect(run([both, { bills: [twin], lines: [note(900)] }]).row(1)?.tie).toMatchObject({ how: null, asks: true });
		const debit = note(100, 'DN1', { kind: 'debit' });
		expect(run([APRIL, { lines: [debit] }]).row(1, 'DN1')).toMatchObject({
			action: 'pending',
			tie: { asks: true },
		});
		// A debit note accepted on a bill: its credit goes back with the bill.
		const onB1: Step = { decisions: { [debit.key]: 'accept' }, noteBills: { [debit.key]: 'pe_B1' } };
		expect(run([APRIL, { lines: [debit], ...onB1 }, VOID]).credit).toEqual([900, 100, -1_000, 0]);
	});

	it('is not asked about when our books name its bill, it is of another supplier’s time, or it gives no credit', () => {
		const noteBill = new Map([[noteNumberKey(RANG, 'CN1'), 'pe_B1']]);
		const named = run([APRIL, { lines: [note(500)] }], { noteBill });
		expect([named.credit, named.row(1)?.tie]).toEqual([[900, -500, 0, 0], undefined]);
		expect(run([APRIL, { lines: [note(500, 'CN1', { itcAvailable: false })] }]).row(1)?.tie).toBeUndefined();
		const before = run([APRIL, { lines: [note(500, 'CN1', { date: '2026-04-01' })] }]);
		expect(before.row(1)?.tie).toMatchObject({ asks: true, choices: [] });
	});
});

describe('a supplier’s note and what earlier months said of it', () => {
	const CN2 = `${RANG}|credit|CN2`;

	it('gives nothing back when it is said to be on a bill whose credit was never claimed, or one no longer known', () => {
		const april: Step = { bills: [B1, bill('B2', 5_000)], lines: [line('B1', 900)] };
		for (const billId of ['pe_B2', 'pe_gone']) {
			const { credit, row } = run([april, { lines: [note(500)], ...said(billId) }]);
			expect(credit).toEqual([900, 0, 0, 0]);
			expect(row(1)).toMatchObject({ action: 'accept', tie: { billId, how: 'said' } });
		}
	});

	it('answered as on none of ours, does not stop the next note from finding its bill', () => {
		const { credit, row } = run([
			APRIL,
			{ lines: [note(500)], ...said(null) },
			{ bills: [], lines: [note(900, 'CN2')] },
		]);
		expect(row(2, 'CN2')).toMatchObject({ action: 'accept', tie: { billId: 'pe_B1', how: 'only' } });
		// The voided bill's credit goes back once, through the note on it.
		expect(credit).toEqual([900, -500, -900, 0]);
	});

	it('is asked about again when the supplier amends one that was rejected', () => {
		const amendment = note(300, 'CN1A', {
			key: `${RANG}|amended_note|CN1A`,
			amends: 'CN1',
			amendsDate: '2026-05-05',
		});
		const { credit, row } = run([
			APRIL,
			{ lines: [note(500)], decisions: { [CN1]: 'reject' } },
			{ lines: [amendment] },
		]);
		expect(row(2, 'CN1A')).toMatchObject({ action: 'pending', tie: { asks: true } });
		expect(credit).toEqual([900, 0, 0, 0]);
	});

	it('waits for a person when it amends a note no 2B here holds, even one our books name', () => {
		const amendment = note(300, 'CN1A', { key: `${RANG}|amended_note|CN1A`, amends: 'CN9' });
		const { row } = run([APRIL, { lines: [amendment] }], {
			noteBill: new Map([[noteNumberKey(RANG, 'CN1A'), 'pe_B1']]),
		});
		expect(row(1, 'CN1A')).toMatchObject({ action: 'pending' });
		expect(row(1, 'CN1A')?.tie).toBeUndefined();
	});

	it('keeps the first month it was recorded as kept pending', () => {
		const pending = { [CN1]: 'pending' as const };
		const at = (month: string) =>
			match2b({
				month,
				imports: [
					{ month: '2026-05', lines: [note(500)], decisions: pending },
					{ month: '2026-06', lines: [note(500), note(100, 'CN2')], decisions: pending },
				],
				bills: [B1],
				law: LAW,
			}).pendingSince;
		expect(at('2026-06')).toEqual(new Map([[CN1, '2026-05']]));
		expect(at('2026-07')).toEqual(new Map([[CN1, '2026-05']]));
		expect(at('2026-07').has(CN2)).toBe(false);
	});
});

describe('approved returns whose 2B is not here', () => {
	const row = (
		why: GstReturnCredit['why'],
		number: string,
		each: number,
		billId: string | null,
	): GstReturnCredit => ({
		why,
		supplierGstin: RANG,
		supplierName: 'Rang Textiles',
		number,
		date: why === 'note' ? '2026-05-05' : '2026-04-10',
		billId,
		tax: tax(each),
	});
	const next = (month: string, returns: CreditByReturn[]) =>
		match2b({ month, imports: [], bills: [], returns, unpaid: new Map(), law: LAW }).credit;

	it('give back the credit of a bill cancelled since, less what a note returned on it took', () => {
		const april = { months: ['2026-04'], credit: [row('claimed', 'B1', 900, 'pe_B1')] };
		expect(next('2026-05', [april])).toMatchObject([{ why: 'changed', number: 'B1', tax: tax(-900) }]);
		const may = { months: ['2026-05'], credit: [row('note', 'CN1', -500, 'pe_B1')] };
		expect(next('2026-06', [april, may])).toMatchObject([{ why: 'changed', number: 'B1', tax: tax(-400) }]);
	});

	it('give it back also when the return never named our bill', () => {
		expect(next('2026-05', [{ months: ['2026-04'], credit: [row('claimed', 'B7', 250, null)] }])).toMatchObject([
			{ why: 'changed', number: 'B7', billId: null, tax: tax(-250) },
		]);
	});
});
