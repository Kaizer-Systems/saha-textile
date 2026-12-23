import { describe, expect, it } from 'vitest';

import { refundLedgerRefusal, refundWayRefusal } from '../src/invoicing/refund-voucher-rules';

/** Brief "Refunds, fees and draft entries" §1 (owner, 16 Dec 2026): each payment back its own way, by hand as fallback. */
describe('refund ways', () => {
	const online = {
		method: 'gateway' as const,
		gateway: { id: 'ccavenue' as const, attemptId: 'a', reference: '1100', requestId: null },
	};

	it('takes a gateway refund only for money a gateway took with its reference', () => {
		expect(refundWayRefusal(online, 'gateway')).toBeNull();
		expect(refundWayRefusal({ ...online, gateway: { ...online.gateway, reference: null } }, 'gateway')).toBe(
			'refund_payment_not_by_gateway',
		);
		expect(refundWayRefusal({ method: 'cash', gateway: null }, 'gateway')).toBe('refund_payment_not_by_gateway');
	});

	it('takes a card machine refund only for a card payment, and UPI back only for UPI money', () => {
		expect(refundWayRefusal({ method: 'card', gateway: null }, 'card_machine')).toBeNull();
		expect(refundWayRefusal(online, 'card_machine')).toBe('refund_card_machine_not_card');
		expect(refundWayRefusal({ method: 'upi', gateway: null }, 'upi')).toBeNull();
		expect(refundWayRefusal({ method: 'cash', gateway: null }, 'upi')).toBe('refund_upi_not_upi');
	});

	it('lets any rupee payment go back by bank transfer, in cash or to the wallet', () => {
		for (const how of ['bank_transfer', 'cash', 'wallet'] as const) {
			expect(refundWayRefusal(online, how)).toBeNull();
			expect(refundWayRefusal({ method: 'card', gateway: null }, how)).toBeNull();
		}
	});

	it('pays UPI from a bank, cash from a cash ledger and a bank transfer from either', () => {
		expect(refundLedgerRefusal('bank_transfer', 'other')).toBe('refund_needs_cash_or_bank');
		expect(refundLedgerRefusal('bank_transfer', 'cash')).toBeNull();
		expect(refundLedgerRefusal('bank_transfer', 'bank')).toBeNull();
		expect(refundLedgerRefusal('upi', 'bank')).toBeNull();
		expect(refundLedgerRefusal('upi', 'cash')).toBe('refund_upi_needs_bank');
		expect(refundLedgerRefusal('cash', 'cash')).toBeNull();
		expect(refundLedgerRefusal('cash', 'bank')).toBe('refund_cash_needs_cash_ledger');
	});
});
