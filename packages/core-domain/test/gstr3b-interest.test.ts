import type { TaxRuleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { quarterBooks } from '../src/gst/gst-schemes';
import {
	GST_INTEREST_LEDGER,
	gstr3b,
	rule37Interest,
	setOff,
	setOffPostings,
	type Gstr3bInput,
} from '../src/gst/gstr3b-rules';
import { GST_LAW } from '../src/templates/law-packs';

import { rule37 } from './rule37-claimed-in-full';

/**
 * Audit V-04, table 5.1: interest is suggested on credit rule 37 takes back (s.50(3)), at RS-GST's
 * `interest_wrong_itc` rate, for each day from the day after the unpaid limit to the return's due date; it goes into
 * the portal file, is paid in cash with the challan and posts to the GST interest ledger.
 */

const heads = (igst: number, cgst: number, sgst: number) => ({ igst, cgst, sgst });
const ZERO = heads(0, 0, 0);
const rate = (ratePercent: number, from: string, to: string | null) =>
	({ key: 'interest_wrong_itc', code: '', ratePercent, from, to, kinds: null }) as unknown as TaxRuleEntry;

describe('the interest suggested on rule 37’s reversals', () => {
	const reversal = { entryId: 'pe_1', dueOn: '2025-06-28', tax: heads(18_000, 9_000, 9_000) };

	it('runs from the day after the limit to the return’s due date, at the rate in force (18% a year)', () => {
		// 29 Jun to 20 Aug 2025: 53 days. ₹180 × 18% × 53 / 365 = ₹4.70; ₹90 → ₹2.35.
		expect(rule37Interest([reversal], '2025-08-20', GST_LAW.entries)).toEqual({
			interest: heads(470, 235, 235),
			bills: 1,
			uncovered: 0,
		});
	});

	it('splits the period where the rate changes, and counts the days no rate covers', () => {
		const split = [rate(18, '2017-07-01', '2025-07-31'), rate(24, '2025-08-01', null)];
		// 33 days at 18% (29 Jun–31 Jul) and 20 days at 24% (1–20 Aug).
		expect(rule37Interest([reversal], '2025-08-20', split).interest.igst).toBe(
			Math.round((18_000 * 18 * 33) / 36_500) + Math.round((18_000 * 24 * 20) / 36_500),
		);
		const late = rule37Interest([reversal], '2025-08-20', [rate(18, '2025-07-01', null)]);
		expect([late.uncovered, late.interest.igst]).toEqual([1, Math.round((18_000 * 18 * 51) / 36_500)]);
		// A due date before the interest would start: nothing.
		expect(rule37Interest([reversal], '2025-06-28', GST_LAW.entries)).toEqual({
			interest: ZERO,
			bills: 0,
			uncovered: 0,
		});
	});

	it('names each bill rule 37 takes credit back on in its reversal month, and none in a later month', () => {
		const bill = {
			entryId: 'pe_1',
			billDate: '2024-12-30',
			dueOn: '2025-06-28',
			totalPaise: 118_000,
			creditedPaise: 0,
			tax: heads(18_000, 0, 0),
			payments: [],
		};
		expect(rule37([bill], '2025-07').reversals).toEqual([
			{ entryId: 'pe_1', dueOn: '2025-06-28', tax: heads(18_000, 0, 0) },
		]);
		expect(rule37([bill], '2025-08').reversals).toEqual([]);
	});

	it('keeps every month’s reversals in a QRMP quarter', () => {
		const month = {
			selfInvoices: [],
			twoBImported: true,
			itc2b: ZERO,
			acceptedNotInBooks: 0,
			reversedInBooks: ZERO,
			rule37: ZERO,
			reclaimed: ZERO,
		};
		const books = quarterBooks([
			{ ...month, rule37Reversals: [reversal] },
			month,
			{ ...month, rule37Reversals: [] },
		]);
		expect(books.rule37Reversals).toEqual([reversal]);
	});
});

describe('table 5.1 in GSTR-3B', () => {
	const reversal = { entryId: 'pe_1', dueOn: '2025-06-28', tax: heads(18_000, 0, 0) };
	const bare: Gstr3bInput = {
		gstin: '19DBYPS6736R1ZZ',
		month: '2025-07',
		gstr1Portal: {},
		selfInvoices: [],
		twoBImported: true,
		itc2b: ZERO,
		acceptedNotInBooks: 0,
		reversedInBooks: ZERO,
		rule37: heads(18_000, 0, 0),
		reclaimed: ZERO,
		rule37Reversals: [reversal],
		adjustments: [],
	};

	it('suggests the interest, carries it into the portal file and the set-off, and pays it in cash', () => {
		const result = gstr3b({ ...bare, interest: { returnDueOn: '2025-08-20', law: GST_LAW.entries } });
		expect(result.summary.find((row) => row.table === '5.1')).toEqual({
			table: '5.1',
			records: 1,
			taxable: 0,
			tax: 4.7,
		});
		expect(result.portal['intr_ltfee']).toEqual({ intr_details: { iamt: 4.7, camt: 0, samt: 0, csamt: 0 } });
		expect(result.setOff.interest).toEqual(heads(470, 0, 0));
		expect(result.problems).toEqual([]);
	});

	it('takes the accountant’s change with its reason, never below nil', () => {
		const changed = gstr3b({
			...bare,
			interest: { returnDueOn: '2025-08-20', law: GST_LAW.entries },
			adjustments: [{ table: '5.1', igst: -1_000, cgst: 50, sgst: 0, reason: 'Credit never used (rule 88B)' }],
		});
		expect(changed.setOff.interest).toEqual(heads(0, 50, 0));
	});

	it('suggests nothing without the due date or the rule data, and says why', () => {
		expect(gstr3b(bare).setOff.interest).toEqual(ZERO);
		expect(gstr3b({ ...bare, interest: { returnDueOn: null, law: GST_LAW.entries } }).problems).toEqual([
			{ table: '5.1', problem: 'interest_due_date_missing', document: '2025-07' },
		]);
		expect(gstr3b({ ...bare, interest: { returnDueOn: '2025-08-20', law: [] } }).problems).toEqual([
			{ table: '5.1', problem: 'interest_rate_missing', document: '1' },
		]);
		// No reversal: no interest and nothing to say.
		const none = gstr3b({ ...bare, rule37Reversals: [], interest: { returnDueOn: null, law: [] } });
		expect([none.problems, none.setOff.interest]).toEqual([[], ZERO]);
	});

	it('posts the interest with the challan to the GST interest ledger, in the cash paid', () => {
		const s = { ...setOff(heads(10_000, 0, 0), ZERO), interest: heads(470, 0, 0) };
		const posted = setOffPostings(s, ZERO);
		expect(posted.challan).toEqual([
			{ role: 'output_igst', debitPaise: 10_000 },
			{ role: GST_INTEREST_LEDGER.role, debitPaise: 470 },
		]);
		expect(posted.cashPaise).toBe(10_470);
		expect(GST_INTEREST_LEDGER).toEqual({
			role: 'gst_interest',
			name: 'Interest on GST',
			groupKey: 'indirect_expenses',
		});
	});
});
