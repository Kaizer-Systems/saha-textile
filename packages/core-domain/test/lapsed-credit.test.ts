import { describe, expect, it } from 'vitest';

import type { Gstr2bLine } from '../src/gst/gstr2b-rules';
import {
	LAPSED_CREDIT_LEDGER,
	claimMonths,
	lapseVoucherDay,
	lapsedCredit,
	lapsedCreditPosting,
	type LapseBill,
} from '../src/gst/lapsed-credit';
import { GST_LAW, LAW_YEARS } from '../src/templates/law-packs';

/**
 * Audit 2 C-07: credit the books took on a bill is lost once its s.16(4) claim ends (RS-GST by the bill's date, or the
 * GSTR-9 of its GST year if filed earlier) without a GSTR-3B filed in time claiming it.
 */

const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];
const RANG = '27AAKFR1234M1Z5';
const bill = (entryId: string, billNumber: string, billDate: string, over: Partial<LapseBill> = {}): LapseBill => ({
	kind: 'purchase',
	locationId: 'loc_wh',
	entryId,
	entryNumber: `PE/${entryId}`,
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	billNumber,
	billDate,
	taxable: 10_000,
	igst: 1_800,
	cgst: 0,
	sgst: 0,
	...over,
});
const line = (number: string, date: string): Gstr2bLine => ({
	key: `${RANG}|invoice|${number}`,
	kind: 'invoice',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	number,
	date,
	supplierPeriod: date.slice(0, 7),
	filedOn: date,
	taxable: 10_000,
	igst: 1_800,
	cgst: 0,
	sgst: 0,
	reverseCharge: false,
	itcAvailable: true,
	reason: null,
	amends: null,
});
const key = (number: string, year: string) => `${RANG}|invoice|${number}|${year}`;

describe('the 2B month that claimed each bill', () => {
	it('is the earliest month an accepted line matched it, whatever order the imports come in', () => {
		const bills = [bill('pe_a', 'A1', '2024-06-10'), bill('pe_b', 'B1', '2024-06-12')];
		const months = claimMonths(
			[
				{ month: '2024-08', lines: [line('A1', '2024-06-10'), line('B1', '2024-06-12')], decisions: {} },
				{ month: '2024-07', lines: [line('A1', '2024-06-10')], decisions: {} },
			],
			bills,
			LAW,
		);
		expect([...months]).toEqual([
			[key('A1', '2024-25'), '2024-07'],
			[key('B1', '2024-25'), '2024-08'],
		]);
	});
});

describe('credit lost under s.16(4)', () => {
	const input = (over: Partial<Parameters<typeof lapsedCredit>[0]> = {}) => ({
		bills: [] as LapseBill[],
		claims: new Map<string, string>(),
		filed3b: new Map<string, string>(),
		law: LAW,
		annual: new Map<string, string>(),
		schemeOf: () => 'monthly' as const,
		today: '2025-12-15',
		...over,
	});

	it('lists a bill never claimed once 30 November after its year has passed, dated the day after', () => {
		const lost = lapsedCredit(input({ bills: [bill('pe_a', 'A1', '2024-06-10')] }));
		expect(lost).toEqual([
			{
				bill: expect.objectContaining({ entryId: 'pe_a' }),
				gstYear: '2024-25',
				endsOn: '2025-11-30',
				lapsedOn: '2025-12-01',
				reason: 'not_claimed',
				claimedIn: null,
				claimFiledOn: null,
			},
		]);
		// On the last day it may still be claimed.
		expect(lapsedCredit(input({ bills: [bill('pe_a', 'A1', '2024-06-10')], today: '2025-11-30' }))).toEqual([]);
	});

	it('keeps a bill claimed in a GSTR-3B filed in time, and lists one whose GSTR-3B was filed late', () => {
		const bills = [
			bill('pe_a', 'A1', '2024-06-10'),
			bill('pe_b', 'B1', '2024-06-12'),
			bill('pe_c', 'C1', '2024-06-14'),
		];
		const claims = new Map([
			[key('A1', '2024-25'), '2024-07'],
			[key('B1', '2024-25'), '2025-10'],
			// Accepted in a month whose GSTR-3B is not filed: no claim yet, so lost once the limit passes.
			[key('C1', '2024-25'), '2025-11'],
		]);
		const filed3b = new Map([
			['2024-07', '2024-08-20'],
			['2025-10', '2025-12-02'],
		]);
		const lost = lapsedCredit(input({ bills, claims, filed3b }));
		expect(lost.map((l) => [l.bill.entryId, l.reason, l.claimedIn, l.claimFiledOn])).toEqual([
			['pe_b', 'claimed_late', '2025-10', '2025-12-02'],
			['pe_c', 'not_claimed', null, null],
		]);
	});

	it('ends the claim on the GSTR-9 filed earlier, and reads a QRMP claim by its quarter', () => {
		const bills = [bill('pe_a', 'A1', '2024-06-10'), bill('pe_b', 'B1', '2024-06-10')];
		const claims = new Map([[key('B1', '2024-25'), '2025-08']]);
		const lost = lapsedCredit(
			input({
				bills,
				claims,
				filed3b: new Map([['2025-09', '2025-10-22']]),
				annual: new Map([['2024-25', '2025-10-15']]),
				schemeOf: () => 'qrmp',
				today: '2025-10-20',
			}),
		);
		expect(lost.map((l) => [l.bill.entryId, l.endsOn, l.reason, l.claimedIn])).toEqual([
			['pe_a', '2025-10-15', 'not_claimed', null],
			['pe_b', '2025-10-15', 'claimed_late', '2025-09'],
		]);
	});

	it('never lists a bill with no limit in force, or one still claimable, and sorts by date then number', () => {
		const bills = [
			bill('pe_new', 'N1', '2025-06-10'),
			bill('pe_z', 'Z1', '2024-05-01'),
			bill('pe_y', 'Y1', '2024-05-01'),
		];
		expect(lapsedCredit(input({ bills, law: [] }))).toEqual([]);
		expect(lapsedCredit(input({ bills })).map((l) => l.bill.entryId)).toEqual(['pe_y', 'pe_z']);
	});
});

describe('writing lost credit off', () => {
	it('is dated the day it was lost in an open month, else the first day of the next open month, else not at all', () => {
		expect(lapseVoucherDay('2025-12-01', new Set(), '2026-01')).toBe('2025-12-01');
		expect(lapseVoucherDay('2025-10-16', new Set(['2025-10']), '2026-01')).toBe('2025-11-01');
		expect(lapseVoucherDay('2025-12-01', new Set(['2025-12', '2026-01']), '2026-01')).toBeNull();
	});

	it('moves each head out of input tax into the time-barred ledger, leaving out heads with nothing', () => {
		expect(lapsedCreditPosting({ igst: 0, cgst: 900, sgst: 900 })).toEqual([
			{ role: LAPSED_CREDIT_LEDGER.role, debitPaise: 1_800 },
			{ role: 'input_cgst', creditPaise: 900 },
			{ role: 'input_sgst', creditPaise: 900 },
		]);
		expect(lapsedCreditPosting({ igst: 0, cgst: 0, sgst: 0 })).toEqual([]);
		expect(LAPSED_CREDIT_LEDGER).toEqual({
			role: 'input_tax_time_barred',
			name: 'Input tax not claimable (time-barred)',
			groupKey: 'indirect_expenses',
		});
	});
});
