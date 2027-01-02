import { describe, expect, it } from 'vitest';

import { challanTies, remittanceAnswered, tdsChallanPosting } from '../src';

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

	it('pays the partners’ part from the ledger the year’s closing holds their TDS on (R2-14)', () => {
		expect(tdsChallanPosting(12_000, { id: 'led_hdfc' }, null, 1_200_000)).toEqual([
			{ ledger: { role: 'tds_payable_partners' }, debitPaise: 1_200_000 },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 1_200_000 },
		]);
		expect(tdsChallanPosting(12_500, { id: 'led_hdfc' }, null, 1_200_000)).toEqual([
			{ ledger: { role: 'tds_payable' }, debitPaise: 50_000 },
			{ ledger: { role: 'tds_payable_partners' }, debitPaise: 1_200_000 },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 1_250_000 },
		]);
	});

	it('pays its month’s deductions of the section oldest first, as far as the month’s challans reach', () => {
		const d = (id: string, date: string, amountINR: number, over: Record<string, unknown> = {}) => ({
			id,
			date,
			code: '194-I',
			line: null,
			payee: null,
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
		const c = (id: string, paidOn: string, amountINR: number, over: Record<string, unknown> = {}) => ({
			id,
			paidOn,
			month: '2026-11',
			code: '194-I',
			amountINR,
			undone: null,
			...over,
		});
		const challans = [
			c('tdc_old', '2026-12-03', 1_700),
			c('tdc_new', '2026-12-05', 1_500),
			c('tdc_x', '2026-12-05', 9_999, { code: '194J' }),
			c('tdc_undone', '2026-12-01', 9_999, { undone: { on: '2026-12-02', reason: 'r', at: 'x', by: null } }),
		];
		const ties = (...more: ReturnType<typeof c>[]) =>
			challanTies(deductions, [...challans, ...more], '2026-11', '194-I').map((t) => [
				t.deductionId,
				t.challanId,
			]);
		// ₹3,200 paid, ₹1,000 already tied: B (₹1,500) fits, its last rupee from the new challan; C (₹900) does not fit,
		// so E waits behind it.
		expect(ties()).toEqual([['b', 'tdc_new']]);
		expect(ties(c('tdc_later', '2026-12-07', 250))).toEqual([
			['b', 'tdc_new'],
			['c', 'tdc_later'],
			['e', 'tdc_later'],
		]);
		expect(challanTies(deductions, [], '2026-11', '194-I')).toEqual([]);
	});

	it('names the challan with money left, whichever was recorded last, and counts what a split deduction holds', () => {
		const d = (id: string, date: string, amountINR: number, challanId: string | null) => ({
			id,
			date,
			code: '194C',
			line: null,
			payee: null,
			amountINR,
			reversed: false,
			challanId,
		});
		const paid = [
			{ id: 'one', month: '2026-11', code: '194C', amountINR: 300, paidOn: '2026-12-01', undone: null },
			{ id: 'two', month: '2026-11', code: '194C', amountINR: 200, paidOn: '2026-12-04', undone: null },
		];
		// Challan one has ₹300 free: a deduction entered later is tied to it, not to the last one recorded.
		expect(
			challanTies([d('a', '2026-11-03', 200, 'two'), d('b', '2026-11-20', 300, null)], paid, '2026-11', '194C'),
		).toEqual([{ deductionId: 'b', challanId: 'one' }]);
		// A (₹400) took all of challan one and ₹100 of two: ₹100 is left, enough for C and not for B.
		const split = [d('a', '2026-11-03', 400, 'two')];
		expect(challanTies([...split, d('c', '2026-11-20', 100, null)], paid, '2026-11', '194C')).toEqual([
			{ deductionId: 'c', challanId: 'two' },
		]);
		expect(challanTies([...split, d('b', '2026-11-20', 101, null)], paid, '2026-11', '194C')).toEqual([]);
	});
});
