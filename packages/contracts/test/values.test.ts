import { describe, expect, it } from 'vitest';

import { bankInvoiceOf, bankOfFeeInvoice } from '../src/values';

describe('whose fee invoice it is', () => {
	it('keeps a bank’s own invoice under its account’s ledger, and reads the ledger back', () => {
		expect(bankInvoiceOf('led_hdfc')).toBe('bank:led_hdfc');
		expect(bankOfFeeInvoice('bank:led_hdfc')).toBe('led_hdfc');
	});

	it('names no bank for an invoice a payment method’s provider sent', () => {
		expect(bankOfFeeInvoice('pm_paypal')).toBeNull();
	});
});
