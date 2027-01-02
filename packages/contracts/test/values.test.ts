import { describe, expect, it } from 'vitest';

import { bankInvoiceOf, bankOfFeeInvoice, messageSavedAt } from '../src/values';

describe('whose fee invoice it is', () => {
	it('keeps a bank’s own invoice under its account’s ledger, and reads the ledger back', () => {
		expect(bankInvoiceOf('led_hdfc')).toBe('bank:led_hdfc');
		expect(bankOfFeeInvoice('bank:led_hdfc')).toBe('led_hdfc');
	});

	it('names no bank for an invoice a payment method’s provider sent', () => {
		expect(bankOfFeeInvoice('pm_paypal')).toBeNull();
	});
});

describe('when a message was saved last', () => {
	it('is the newest of its rows, and nothing for a message without one', () => {
		const [first, last] = ['2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z'];
		expect(messageSavedAt([{ updatedAt: first }, { updatedAt: last }, null])).toBe(last);
		expect(messageSavedAt([{ updatedAt: last }, {}])).toBe(last);
		expect(messageSavedAt([null, {}, null])).toBeNull();
		expect(messageSavedAt([])).toBeNull();
	});
});
