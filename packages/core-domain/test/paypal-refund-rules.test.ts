import { describe, expect, it } from 'vitest';

import { paypalRefundDifference, paypalRefundPosting, paypalRefundRate } from '../src/invoicing/paypal-refund-rules';

/** "Refunded in PayPal" (wallet brief W11, CA A2.5 (a)): PayPal's rate, the gap, and the books. */
describe('a refund made in PayPal', () => {
	const base = {
		owedINR: 9_400,
		owedFrom: { role: 'debtors_control' },
		takenFrom: { role: 'gateway_clearing' },
		feeINR: 0,
		feeGstINR: 0,
	};

	it('works out PayPal’s rate and the difference from the two amounts', () => {
		expect(paypalRefundRate(94.34, 9_812.5)).toBe(104.0121);
		expect(paypalRefundDifference(9_812.5, 9_400)).toBe(412.5);
		expect(paypalRefundDifference(9_100.1, 9_400)).toBe(-299.9);
	});

	it('books a loss when PayPal took more rupees than were owed, with the fee and its GST', () => {
		expect(paypalRefundPosting({ ...base, rupeesDebitedINR: 9_812.5, feeINR: 150, feeGstINR: 27 })).toEqual([
			{ ledger: { role: 'debtors_control' }, debitPaise: 940_000 },
			{ ledger: { role: 'gateway_clearing' }, creditPaise: 981_250 },
			{ ledger: { role: 'exchange_difference' }, debitPaise: 41_250 },
			{ ledger: { role: 'gateway_charges' }, debitPaise: 15_000 },
			{ ledger: { role: 'input_igst' }, debitPaise: 2_700 },
			{ ledger: { role: 'gateway_clearing' }, creditPaise: 17_700 },
		]);
	});

	it('books a gain when PayPal took fewer, and nothing more when the amounts match and there is no fee', () => {
		expect(paypalRefundPosting({ ...base, rupeesDebitedINR: 9_100, takenFrom: { id: 'led_bank' } })).toEqual([
			{ ledger: { role: 'debtors_control' }, debitPaise: 940_000 },
			{ ledger: { id: 'led_bank' }, creditPaise: 910_000 },
			{ ledger: { role: 'exchange_difference' }, creditPaise: 30_000 },
		]);
		expect(paypalRefundPosting({ ...base, rupeesDebitedINR: 9_400, feeINR: 120 })).toEqual([
			{ ledger: { role: 'debtors_control' }, debitPaise: 940_000 },
			{ ledger: { role: 'gateway_clearing' }, creditPaise: 940_000 },
			{ ledger: { role: 'gateway_charges' }, debitPaise: 12_000 },
			{ ledger: { role: 'gateway_clearing' }, creditPaise: 12_000 },
		]);
	});
});
