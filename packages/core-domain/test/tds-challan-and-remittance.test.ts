import { describe, expect, it } from 'vitest';

import { deductionsToTie, remittanceAnswered, tdsChallanPosting } from '../src';

/**
 * Audit fixes F-12, V-06 / F-19 and audit 2 C-12 (12 Dec 2026): the remittance answer on a payment abroad, interest
 * paid with a late TDS challan, and the deductions a challan pays.
 */

describe('a payment abroad keeps its remittance answer (F-12)', () => {
	it('is answered by Form 15CA’s acknowledgement, the CA’s 15CB, or “not needed”, and by nothing else', () => {
		const none = { form15caAck: null, form15cbMediaId: null, notNeeded: false };
		expect([
			remittanceAnswered(null),
			remittanceAnswered(undefined),
			remittanceAnswered(none),
			remittanceAnswered({ ...none, form15caAck: '  ' }),
			remittanceAnswered({ ...none, form15caAck: '123456789012345' }),
			remittanceAnswered({ ...none, form15cbMediaId: 'med_1' }),
			remittanceAnswered({ ...none, notNeeded: true }),
		]).toEqual([false, false, false, false, true, true, true]);
	});
});

describe('a TDS challan (C-12, F-19)', () => {
	it('books interest paid with it to its own ledger, the bank paying both', () => {
		expect(tdsChallanPosting(1_695, { id: 'led_hdfc' }, { id: 'led_int', paise: 2_550 })).toEqual([
			{ ledger: { role: 'tds_payable' }, debitPaise: 169_500 },
			{ ledger: { id: 'led_int' }, debitPaise: 2_550 },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 172_050 },
		]);
	});

	it('pays its month’s deductions of the section oldest first, as far as the month’s challans reach', () => {
		const d = (id: string, date: string, amountINR: number, over: Record<string, unknown> = {}) => ({
			id,
			date,
			code: '194-I',
			amountINR,
			reversed: false,
			challanId: null,
			...over,
		});
		const deductions = [
			d('a', '2026-11-02', 1_000, { challanId: 'tdc_old' }),
			d('b', '2026-11-05', 1_500),
			d('c', '2026-11-09', 900),
			d('x', '2026-11-10', 700, { reversed: true, challanId: 'tdc_old' }),
			d('other', '2026-11-11', 100, { code: '194J' }),
			d('next', '2026-12-01', 100),
			d('e', '2026-11-20', 50),
		];
		const challans = [
			{ month: '2026-11', code: '194-I', amountINR: 1_700 },
			{ month: '2026-11', code: '194-I', amountINR: 1_500 },
			{ month: '2026-11', code: '194J', amountINR: 9_999 },
		];
		// ₹3,200 paid, ₹1,000 already tied: B (₹1,500) fits, C (₹900) does not, so E waits behind it.
		expect(deductionsToTie(deductions, challans, '2026-11', '194-I')).toEqual(['b']);
		expect(
			deductionsToTie(
				deductions,
				[...challans, { month: '2026-11', code: '194-I', amountINR: 250 }],
				'2026-11',
				'194-I',
			),
		).toEqual(['b', 'c', 'e']);
		expect(deductionsToTie(deductions, [], '2026-11', '194-I')).toEqual([]);
	});
});
