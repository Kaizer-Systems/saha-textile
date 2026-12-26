import { describe, expect, it } from 'vitest';

import {
	buyerAskedRecord,
	cancelCharge,
	refundsToWallet,
	rupeeShareToWallet,
	WALLET_NEEDS_BUYER_REQUEST,
	walletRefundAllowed,
	walletKey,
	walletOwner,
	walletPayment,
	walletTake,
	markupBackOnCreditNote,
	markupPaise,
} from '../src/wallet/wallet-rules';

/** Customer wallet rules (owner, 29 Nov 2026). */

describe('customer wallet rules', () => {
	it('belongs to the customer account: the business for a business order, else the person (developer, 30 Nov)', () => {
		expect(walletOwner({ kind: 'business', customerId: null, businessId: 'biz_1' })).toBe('biz_1');
		expect(walletOwner({ kind: 'person', customerId: 'cus_1', businessId: null })).toBe('cus_1');
		expect(walletOwner({ kind: 'business', customerId: 'cus_1', businessId: null })).toBeNull();
		expect(walletOwner({ kind: 'person', customerId: null, businessId: null })).toBeNull();
		expect(walletOwner(null)).toBeNull();
		expect(walletOwner(undefined)).toBeNull();
	});

	it('sends PayPal payments and the wallet’s own share back to the wallet, and nothing else', () => {
		expect(refundsToWallet({ method: 'gateway', gateway: { id: 'paypal' } } as never)).toBe(true);
		expect(refundsToWallet({ method: 'wallet', gateway: null })).toBe(true);
		expect(refundsToWallet({ method: 'gateway', gateway: { id: 'ccavenue' } } as never)).toBe(false);
		expect(refundsToWallet({ method: 'gateway', gateway: null })).toBe(false);
		expect(refundsToWallet({ method: 'upi', gateway: null })).toBe(false);
	});

	it('sends a rupee payment to the wallet only on the buyer’s recorded request (owner, 7 Dec 2026)', () => {
		const upi = { method: 'upi', gateway: null } as const;
		const paypal = { method: 'gateway', gateway: { id: 'paypal' } } as never;
		expect(rupeeShareToWallet({ words: 'Please keep it in my wallet' })).toBe(true);
		expect(rupeeShareToWallet({ words: '   ' })).toBe(false);
		expect(rupeeShareToWallet(null)).toBe(false);
		expect(rupeeShareToWallet(undefined)).toBe(false);
		expect(walletRefundAllowed(upi, null)).toBe(false);
		expect(walletRefundAllowed(upi, { words: 'Keep it in my wallet' })).toBe(true);
		// PayPal money goes to the wallet with or without asking (29 Nov).
		expect(walletRefundAllowed(paypal, null)).toBe(true);
		expect(WALLET_NEEDS_BUYER_REQUEST).toBe('refund_wallet_needs_buyer_request');
	});

	it('keeps the buyer’s request trimmed, with who recorded it and when', () => {
		expect(
			buyerAskedRecord(
				{ how: 'whatsapp', words: '  Keep it, I will buy the blue one  ' },
				'adm_1',
				'2026-12-07T10:00:00.000Z',
			),
		).toEqual({
			how: 'whatsapp',
			words: 'Keep it, I will buy the blue one',
			recordedBy: 'adm_1',
			recordedAt: '2026-12-07T10:00:00.000Z',
		});
	});

	it('takes the smaller of the balance and what is due, never below nothing', () => {
		expect(walletTake(5_000, 8_500)).toBe(5_000);
		expect(walletTake(19_400, 17_000)).toBe(17_000);
		expect(walletTake(0, 100)).toBe(0);
		expect(walletTake(100, -5)).toBe(0);
	});

	it('keeps the cancellation charge in paise, never more than the amount or below nothing', () => {
		expect(cancelCharge(10_600, 6)).toEqual({ keptINR: 636, backINR: 9_964 });
		expect(cancelCharge(999.99, 6)).toEqual({ keptINR: 60, backINR: 939.99 });
		expect(cancelCharge(100, 0)).toEqual({ keptINR: 0, backINR: 100 });
		expect(cancelCharge(100, -3)).toEqual({ keptINR: 0, backINR: 100 });
		expect(cancelCharge(100, 150)).toEqual({ keptINR: 100, backINR: 0 });
	});

	it('keys an entry by its document and kind', () => {
		expect(walletKey('creditNote', 'cn_1', 'refund')).toBe('creditNote:cn_1:refund');
	});

	it('makes the wallet’s share a received payment in the order’s currency, with its receipt and ledger', () => {
		expect(
			walletPayment({
				id: 'pay_w',
				order: { id: 'ord_1', currency: 'GBP' },
				share: { takesINR: 5_000, takes: 49.82 },
				receiptNumber: 'RC/26-27/000430',
				ledgerId: 'led_wallet',
				receivedOn: '2026-11-29',
				recordedBy: null,
				at: '2026-11-29T10:00:00.000Z',
			}),
		).toMatchObject({
			method: 'wallet',
			state: 'received',
			amountINR: 5_000,
			currency: 'GBP',
			amount: 49.82,
			ledgerId: 'led_wallet',
			gateway: null,
		});
	});
});

describe('the PayPal mark-up given back with a credit note (owner, 30 Nov; CA A2.10)', () => {
	it('goes back when the fault was ours or the courier’s, and never otherwise', () => {
		expect(
			(
				[
					'damaged_on_arrival',
					'wrong_item',
					'not_as_described',
					'size_or_fit',
					'changed_mind',
					'other',
				] as const
			).map((reason) => markupBackOnCreditNote('goods_returned', reason)),
		).toEqual([true, true, true, false, false, false]);
		expect(markupBackOnCreditNote('lost_in_transit', null)).toBe(true);
		expect(markupBackOnCreditNote('goods_returned', null)).toBe(false);
		// Q8: a faulty or wrong piece the buyer keeps is a price adjustment that names the fault; any other names none.
		expect(markupBackOnCreditNote('price_adjustment', 'damaged_on_arrival')).toBe(true);
		expect(markupBackOnCreditNote('price_adjustment', 'wrong_item')).toBe(true);
		expect(markupBackOnCreditNote('price_adjustment', null)).toBe(false);
		expect(markupBackOnCreditNote('undelivered', null)).toBe(false);
		expect(markupBackOnCreditNote('undelivered', 'wrong_item')).toBe(false);
	});

	it('is the amount × the order’s mark-up, to the paisa, and never below nothing', () => {
		expect([markupPaise(1_000_000, 6), markupPaise(468_000, 6), markupPaise(1_000, -6)]).toEqual([
			60_000, 28_080, 0,
		]);
	});
});
