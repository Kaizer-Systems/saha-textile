import type { TdsPayee } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	challanRow,
	challanTies,
	onTdsLines,
	partnersPartPaise,
	tdsLineName,
	tdsOwedPaise,
	tdsPayableRows,
	tdsRowSections,
	tdsRowsOf,
	TDS_CHALLAN_LINES,
	TDS_CHALLAN_RULE_SET,
	TDS_SECTIONS_V3,
	starterTemplates,
} from '../src';

/**
 * TDS payable by the line of the section and the class of payee, and the challan each deduction names. The figures are
 * worked by hand: December 2026, everything under section 393.
 */
const LINES = TDS_CHALLAN_LINES.entries;
/** The fourth letter of a PAN is its holder's status: C a company, F a firm, P a person. */
const PAN = { company: 'AABCR1234K', firm: 'AAKFR1234M', person: 'ABCPK1234F' };

const deduction = (
	id: string,
	day: number,
	key: string,
	partyPan: string,
	amountINR: number,
	over: { code?: string; reversed?: boolean; challanId?: string | null; date?: string } = {},
) => ({
	id,
	date: `2026-12-${String(day).padStart(2, '0')}`,
	key,
	code: '393',
	partyPan,
	amountINR,
	reversed: false,
	challanId: null as string | null,
	...over,
});
const contractor = deduction('contractor', 3, 'contractor_other_payment', PAN.company, 800);
const rent = deduction('rent', 5, 'rent_building', PAN.person, 6_000);

const challan = (
	id: string,
	amountINR: number,
	to: { line?: string | null; payee?: TdsPayee | null } = {},
	paidOn = '2027-01-05',
) => ({ id, month: '2026-12', code: '393', amountINR, paidOn, cin: `CIN-${id}`, undone: null, ...to });
const undone = { on: '2027-01-06', reason: 'wrong', at: '2027-01-06T05:00:00.000Z', by: null, voucherId: null };

const ties = (deductions: readonly ReturnType<typeof deduction>[], challans: readonly ReturnType<typeof challan>[]) =>
	challanTies(onTdsLines(LINES, deductions), challans, '2026-12', '393').map((t) => [t.deductionId, t.challanId]);
const rows = (deductions: readonly ReturnType<typeof deduction>[], challans: readonly ReturnType<typeof challan>[]) =>
	tdsPayableRows(
		onTdsLines(LINES, deductions),
		challans,
		() => '2027-01-07',
		(month, line) => tdsLineName(LINES, month, line) as string,
	).map((r) => [
		r.line?.code ?? null,
		r.payee,
		r.deductedINR,
		r.paidINR,
		r.challans.map((c) => `${c.id} ${c.amountINR}`),
		...(r.unplaced ? ['unplaced'] : []),
	]);
const owed = (
	deductions: readonly ReturnType<typeof deduction>[],
	challans: readonly ReturnType<typeof challan>[],
	line: string | null,
	payee: TdsPayee | null,
) => tdsOwedPaise(onTdsLines(LINES, deductions), challans, { month: '2026-12', code: '393', line, payee });

describe('the line of a section a deduction stands on (RS-TDS-CHALLANS)', () => {
	it('is the section code the return asks for, with company payees apart from everyone else', () => {
		const lined = onTdsLines(LINES, [
			contractor,
			deduction('firm', 10, 'contractor_other_year', PAN.firm, 500),
			deduction('person', 12, 'contractor_individual_year', PAN.person, 1_000),
			rent,
			deduction('plant', 13, 'rent_plant', PAN.company, 200),
			// No PAN: nobody can say it is a company, so it stands with the others.
			deduction('noPan', 14, 'professional_fees', '', 2_000),
			deduction('form141', 15, 'rent_by_individual', PAN.company, 900),
			// A section the accountant added has no line until the rule data gives it one.
			deduction('own', 16, 'own_section', PAN.company, 70),
			// March 2026 is under the Act of 1961, whose sections are the codes themselves.
			deduction('old', 1, 'rent_building', PAN.person, 40, { date: '2026-03-31', code: '194-I' }),
		]);
		expect(lined.map((d) => [d.id, d.line, d.payee])).toEqual([
			['contractor', '1024', 'company'],
			['firm', '1024', 'others'],
			['person', '1023', null],
			['rent', '1009', 'others'],
			['plant', '1008', 'company'],
			['noPan', '1027', 'others'],
			['form141', '2(i)', null],
			['own', null, null],
			['old', null, null],
		]);
		// Salary TDS has no key and no PAN of its own here: it stands on its section.
		expect(onTdsLines(LINES, [{ date: '2026-12-01', code: '392' }])).toEqual([
			{ date: '2026-12-01', code: '392', line: null, payee: null },
		]);
	});

	it('names every section a payment can deduct under from 1 April 2026, each line in its own words', () => {
		const deducted = TDS_SECTIONS_V3.entries.filter((e) => e.tds?.effect === 'deduct' && e.from >= '2026-04-01');
		const named = new Set(LINES.map((e) => e.key));
		expect([...new Set(deducted.map((e) => e.key))].filter((key) => !named.has(key))).toEqual([]);
		expect(LINES.every((e) => e.source.length <= 300 && e.caReview === 'pending')).toBe(true);
		expect(starterTemplates('2026-12-25T00:00:00.000Z').some((t) => t.code === TDS_CHALLAN_RULE_SET)).toBe(true);
		expect(tdsLineName(LINES, '2026-12', '1009')).toBe('Rent of land, a building or furniture');
		// A line the rule data no longer names keeps its code; a section with no lines has no words.
		expect([tdsLineName(LINES, '2026-12', '9999'), tdsLineName(LINES, '2026-12', null)]).toEqual(['9999', null]);
	});
});

describe('rows of TDS payable and their challans', () => {
	it('keeps rent of ₹6,000 and a contractor’s ₹800 of one month on two rows, each owing its own', () => {
		const more = [
			contractor,
			rent,
			deduction('firm', 10, 'contractor_other_year', PAN.firm, 500),
			deduction('gone', 11, 'rent_building', PAN.person, 9_999, { reversed: true }),
		];
		expect(rows(more, [])).toEqual([
			['1009', 'others', 6_000, 0, []],
			['1024', 'company', 800, 0, []],
			['1024', 'others', 500, 0, []],
		]);
		expect([
			owed(more, [], '1009', 'others'),
			owed(more, [], '1024', 'company'),
			owed(more, [], '1024', 'others'),
			owed(more, [], '1027', 'others'),
		]).toEqual([600_000, 80_000, 50_000, 0]);
	});

	it('ties each challan to its own row, whichever was paid first, and the 26Q names it', () => {
		const forRent = challan('A', 6_000, { line: '1009', payee: 'others' }, '2027-01-04');
		const forContractor = challan('B', 800, { line: '1024', payee: 'company' }, '2027-01-05');
		expect(ties([contractor, rent], [forRent, forContractor])).toEqual([
			['contractor', 'B'],
			['rent', 'A'],
		]);
		expect(rows([contractor, rent], [forRent, forContractor])).toEqual([
			['1009', 'others', 6_000, 6_000, ['A 6000']],
			['1024', 'company', 800, 800, ['B 800']],
		]);
		// The rent paid, the contractor's still owed: ₹800, and an undone challan pays nothing.
		expect(ties([contractor, rent], [forRent])).toEqual([['rent', 'A']]);
		expect(owed([contractor, rent], [forRent], '1024', 'company')).toBe(80_000);
		expect(owed([contractor, rent], [{ ...forRent, undone } as never], '1009', 'others')).toBe(600_000);
	});

	it('gives a challan of exactly one deduction’s amount to that deduction, on one row too', () => {
		// Two contractor companies: ₹800 on the 3rd, ₹6,000 on the 5th; the ₹6,000 challan was paid first.
		const second = deduction('second', 5, 'contractor_other_payment', PAN.company, 6_000);
		const row = { line: '1024', payee: 'company' as const };
		expect(ties([contractor, second], [challan('A', 6_000, row, '2027-01-04'), challan('B', 800, row)])).toEqual([
			['second', 'A'],
			['contractor', 'B'],
		]);
		// One challan for both pays them oldest first, and two of one amount go to the older one.
		expect(ties([contractor, second], [challan('C', 6_800, row)])).toEqual([
			['contractor', 'C'],
			['second', 'C'],
		]);
		const twin = deduction('twin', 9, 'contractor_other_payment', PAN.company, 800);
		expect(ties([twin, contractor], [challan('B', 800, row)])).toEqual([['contractor', 'B']]);
	});

	it('a deduction entered later takes only what its own row’s challan has left', () => {
		// The rent of ₹6,000 was reversed after its challan: another rent takes it, the contractor's TDS never does.
		const paid = challan('A', 6_000, { line: '1009', payee: 'others' });
		const reversed = { ...rent, reversed: true, challanId: 'A' };
		const again = deduction('again', 20, 'rent_building', PAN.person, 5_500);
		expect(ties([contractor, reversed], [paid])).toEqual([]);
		expect(ties([contractor, reversed, again], [paid])).toEqual([['again', 'A']]);
		expect(rows([contractor, reversed], [paid])).toEqual([
			['1009', 'others', 0, 6_000, ['A 6000']],
			['1024', 'company', 800, 0, []],
		]);
	});

	it('places a challan recorded for the whole section on its row when the month has only one', () => {
		const whole = challan('old', 4_000);
		expect(challanRow(whole, onTdsLines(LINES, [rent]))).toEqual({
			month: '2026-12',
			code: '393',
			line: '1009',
			payee: 'others',
		});
		expect(rows([rent], [whole])).toEqual([['1009', 'others', 6_000, 4_000, ['old 4000']]]);
		expect(owed([rent], [whole], '1009', 'others')).toBe(200_000);
		// Nothing deducted stands any more: the challan stands on the section, as money to spare.
		expect(rows([{ ...rent, reversed: true }], [whole])).toEqual([[null, null, 0, 4_000, ['old 4000']]]);
		// A challan for a section with no lines (salary TDS, 392) is the same: its one row.
		expect(challanRow({ month: '2026-12', code: '392', line: null, payee: null }, [])).toEqual({
			month: '2026-12',
			code: '392',
			line: null,
			payee: null,
		});
		// A line recorded without a class of payee keeps none.
		expect(challanRow({ month: '2026-12', code: '393', line: '1023' }, [])).toMatchObject({ payee: null });
	});

	it('leaves a challan recorded before the lines with the deductions it has, and takes nothing new for it', () => {
		// Recorded for "393" as a whole, matched the wrong way round: they stay as they are.
		const swapped = [
			{ ...contractor, challanId: 'A' },
			{ ...rent, challanId: 'B' },
		];
		const both = [challan('A', 6_000), challan('B', 800)];
		expect(challanRow(both[0] as never, onTdsLines(LINES, swapped))).toBeNull();
		expect(ties(swapped, both)).toEqual([]);
		// Every rupee is paid, on both rows, and nothing more is owed.
		expect(rows(swapped, both)).toEqual([
			['1009', 'others', 6_000, 6_000, ['B 6000']],
			['1024', 'company', 800, 800, ['A 800']],
		]);
		expect([owed(swapped, both, '1009', 'others'), owed(swapped, both, '1024', 'company')]).toEqual([0, 0]);
	});

	it('shows what an older challan has left without a row, and never lets it be paid twice', () => {
		// ₹3,000 recorded for "393": it covered the contractor's ₹800; ₹2,200 is for one of the two, nobody can say which.
		const tied = [{ ...contractor, challanId: 'old' }, rent];
		const old = challan('old', 3_000);
		expect(ties(tied, [old])).toEqual([]);
		expect(rows(tied, [old])).toEqual([
			['1009', 'others', 6_000, 0, []],
			['1024', 'company', 800, 800, ['old 800']],
			[null, null, 0, 2_200, ['old 3000'], 'unplaced'],
		]);
		// The section still owes ₹3,800 in all, so no more is taken for the rent.
		expect(owed(tied, [old], '1009', 'others')).toBe(380_000);
		// A second contractor's ₹300 matched to the same challan is one line of it on the row.
		const more = { ...deduction('more', 6, 'contractor_other_payment', PAN.company, 300), challanId: 'old' };
		expect(rows([...tied, more], [old])[1]).toEqual(['1024', 'company', 1_100, 1_100, ['old 1100']]);
		// Undone and recorded for its line, everything is placed again.
		const placed = [
			challan('A', 6_000, { line: '1009', payee: 'others' }),
			challan('B', 800, { line: '1024', payee: 'company' }),
		];
		expect(ties([contractor, rent], placed)).toEqual(
			[
				['rent', 'A'],
				['contractor', 'B'],
			].sort(),
		);
	});

	it('lists the rows of one month and section only, and sorts by month, section, line and payee', () => {
		const other = deduction('other', 1, 'rent_building', PAN.person, 10, { date: '2026-11-30' });
		const lined = onTdsLines(LINES, [contractor, rent, other, { ...rent, id: 'x', code: '392' }]);
		expect(tdsRowsOf(lined, '2026-12', '393').map((r) => r.line)).toEqual(['1024', '1009']);
		const sorted = tdsPayableRows(
			lined,
			[],
			() => '2027-01-07',
			(_, line) => line,
		);
		expect(sorted.map((r) => [r.month, r.code, r.line?.code])).toEqual([
			['2026-12', '392', '1009'],
			['2026-12', '393', '1009'],
			['2026-12', '393', '1024'],
			['2026-11', '393', '1009'],
		]);
	});
});

describe('the part of a challan that pays the partners’ TDS (R2-14)', () => {
	const row = { month: '2026-12', code: '393', line: null, payee: null };
	const of = (id: string, amountINR: number, type: 'partnerShare' | 'supplierPayment', reversed = false) => ({
		id,
		date: '2026-12-31',
		code: '393',
		line: null,
		payee: null,
		amountINR,
		reversed,
		source: { type, id, number: id },
	});
	const partner = of('partner', 12_000, 'partnerShare');
	const fees = of('fees', 500, 'supplierPayment');

	it('is the whole of it where only partners were deducted from, and nothing where none was', () => {
		expect(partnersPartPaise([partner], [], row, 1_200_000)).toBe(1_200_000);
		expect(partnersPartPaise([fees, of('gone', 12_000, 'partnerShare', true)], [], row, 50_000)).toBe(0);
		expect(partnersPartPaise([partner], [], { ...row, line: '1024' }, 1_200_000)).toBe(0);
	});

	it('comes after the other deductions of the row, less what earlier challans paid of them', () => {
		expect(partnersPartPaise([partner, fees], [], row, 1_250_000)).toBe(1_200_000);
		expect(partnersPartPaise([partner, fees], [], row, 30_000)).toBe(0);
		expect(partnersPartPaise([partner, fees], [challan('A', 300)], row, 100_000)).toBe(80_000);
		expect(partnersPartPaise([partner, fees], [challan('A', 900)], row, 100_000)).toBe(100_000);
		// An undone challan paid nothing.
		expect(partnersPartPaise([partner, fees], [{ ...challan('A', 900), undone }], row, 100_000)).toBe(50_000);
	});
});

describe('the sections a row holds', () => {
	const row = (month: string, code: string, line: string | null = null) => ({ month, code, line, payee: null });
	const of = (...at: Parameters<typeof row>) => tdsRowSections(row(...at), TDS_SECTIONS_V3.entries, LINES);

	it('are its line’s, or those of its section code where it has none', () => {
		expect(of('2026-12', '393', '3(i)')).toEqual(['immovable_property_purchase']);
		expect(of('2026-12', '393', '1024')).toEqual(['contractor_other_payment', 'contractor_other_year']);
		expect(of('2025-12', '194-IB')).toEqual(['rent_by_individual']);
		expect(of('2026-12', '392')).toEqual(['salary']);
		// The whole of section 393: every section the Act has there.
		expect(of('2026-12', '393')).toContain('contractor_other_year');
		expect(of('2026-12', '393')).toContain('immovable_property_purchase');
		expect(of('2026-12', '999')).toEqual([]);
	});
});
