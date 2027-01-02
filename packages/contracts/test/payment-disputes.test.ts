import { describe, expect, it } from 'vitest';

import {
	ChargebackRecoveryWrite,
	ChargebackWriteOffWrite,
	PaymentDisputeCloseWrite,
	PaymentDisputeConfirmWrite,
	PaymentDisputeDiscardWrite,
	PaymentDisputeOpenWrite,
	WalletView,
} from '../src/index';

/** Payment disputes and chargebacks (30 Nov 2026). */
describe('payment dispute contracts', () => {
	const open = { caseId: 'PP-D-12345', openedOn: '2026-11-30', amount: 100, heldINR: 10_300 };
	const message = (patch: object) =>
		PaymentDisputeOpenWrite.safeParse({ ...open, ...patch }).error?.issues[0]?.message;

	it('opens with the gateway’s balance and no fee unless given, GST only with an invoice, a bank only when it paid', () => {
		expect(PaymentDisputeOpenWrite.parse(open)).toMatchObject({
			kind: 'dispute',
			feeINR: 0,
			moneyFrom: 'gateway_balance',
			bankLedgerId: null,
		});
		expect(message({ feeGstINR: 18 })).toBe('dispute_gst_needs_invoice');
		expect(message({ moneyFrom: 'bank' })).toBe('dispute_bank_ledger');
		expect(message({ moneyFrom: 'bank', bankLedgerId: 'led_hdfc', kind: 'chargeback' })).toBeUndefined();
		expect(PaymentDisputeConfirmWrite.safeParse({ version: 0, heldINR: 10_300 }).success).toBe(true);
	});

	it('discards a draft with the copy it was read from and a reason', () => {
		expect(PaymentDisputeDiscardWrite.parse({ version: 1, reason: '  Not our payment ' })).toEqual({
			version: 1,
			reason: 'Not our payment',
		});
		for (const write of [{ reason: 'Not our payment' }, { version: 1, reason: ' no ' }, { version: 1 }])
			expect(PaymentDisputeDiscardWrite.safeParse(write).success).toBe(false);
	});

	it('closes won with what came back, or lost with an optional credit note', () => {
		expect(
			PaymentDisputeCloseWrite.parse({ outcome: 'won', version: 1, on: '2026-12-20', backINR: 10_100 }),
		).toMatchObject({
			feeBackINR: 0,
			note: '',
		});
		expect(PaymentDisputeCloseWrite.parse({ outcome: 'lost', version: 1, on: '2026-12-20' })).toMatchObject({
			creditNoteId: null,
		});
	});

	it('records a recovery with its reference, and a write-off with a real reason', () => {
		expect(
			ChargebackRecoveryWrite.safeParse({
				version: 2,
				amountINR: 500,
				on: '2026-12-21',
				ledgerId: 'led_h',
				reference: 'UT1',
			}).success,
		).toBe(false);
		// W18: a way it came back (a method, as Record payment takes it) or, with no methods set up, a books ledger.
		const back = { version: 2, amountINR: 500, on: '2026-12-21', reference: 'UTR-1234' };
		const issue = ChargebackRecoveryWrite.safeParse(back).error?.issues[0];
		expect(issue).toMatchObject({ message: 'payment_dispute_needs_method', path: ['method'] });
		expect(ChargebackRecoveryWrite.safeParse({ ...back, ledgerId: 'led_h' }).success).toBe(true);
		expect(
			ChargebackRecoveryWrite.parse({
				...back,
				method: 'card',
				methodId: 'pm_card',
				instrumentId: 'mch_1',
				placeLocationId: null,
			}),
		).toMatchObject({ method: 'card', placeLocationId: null });
		expect(ChargebackRecoveryWrite.safeParse({ ...back, method: 'gateway' }).success).toBe(false);
		expect(ChargebackWriteOffWrite.safeParse({ version: 2, reason: 'short' }).success).toBe(false);
		expect(
			WalletView.parse({ customerId: 'c', balanceINR: 0, entries: [], total: 0, page: 1, pageSize: 20 }).heldINR,
		).toBe(0);
	});
});
