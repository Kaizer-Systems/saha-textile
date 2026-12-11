import { describe, expect, it } from 'vitest';

import {
	BUYER_ASKED_HOWS,
	buyerAskedWrite,
	giftCardBound,
	originalChoice,
	paidFromOf,
	rupeeChosen,
	walletBound,
} from './refund-choice';

/** Owner, 7 Dec 2026: the same refund choice in Cancel and refund, Start a return and Refund now. */

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

describe('the refund choice for rupee money', () => {
	it('lists the four ways a buyer asks, in the select’s order', () => {
		expect(BUYER_ASKED_HOWS).toEqual(['whatsapp', 'email', 'phone', 'in_store']);
	});

	it('sends the buyer’s request only once both fields are filled, their words trimmed', () => {
		expect(buyerAskedWrite('', 'Keep it')).toBeNull();
		expect(buyerAskedWrite('phone', '   ')).toBeNull();
		expect(buyerAskedWrite('phone', ' Keep it ')).toEqual({ how: 'phone', words: 'Keep it' });
	});

	it('knows the money that goes to the wallet whatever is chosen: PayPal and the wallet’s own share', () => {
		expect(walletBound({ method: 'wallet', gateway: null })).toBe(true);
		expect(walletBound({ method: 'gateway', gateway: { id: 'paypal' } } as never)).toBe(true);
		expect(walletBound({ method: 'gateway', gateway: { id: 'ccavenue' } } as never)).toBe(false);
		expect(walletBound({ method: 'upi', gateway: null })).toBe(false);
	});

	it('knows gift card money goes back to its cards, and which payments are left to choose a way for', () => {
		expect(giftCardBound({ method: 'giftCard' })).toBe(true);
		expect(giftCardBound({ method: 'upi' })).toBe(false);
		expect(rupeeChosen({ method: 'giftCard', gateway: null })).toBe(false);
		expect(rupeeChosen({ method: 'wallet', gateway: null })).toBe(false);
		expect(rupeeChosen({ method: 'gateway', gateway: { id: 'ccavenue' } } as never)).toBe(true);
	});

	it('names a payment by its gateway reference, else the reference typed, else its receipt', () => {
		const base = { method: 'upi' as const, gateway: null, reference: null, receiptNumber: 'RC/26-27/000013' };
		expect(paidFromOf(base)).toEqual({ method: 'upi', gateway: null, reference: 'RC/26-27/000013' });
		expect(paidFromOf({ ...base, reference: 'UTR998877' }).reference).toBe('UTR998877');
		expect(
			paidFromOf({
				...base,
				method: 'gateway',
				gateway: { id: 'ccavenue', attemptId: 'a', reference: '113000123', requestId: null },
			}),
		).toEqual({ method: 'gateway', gateway: 'ccavenue', reference: '113000123' });
		expect(paidFromOf({ ...base, receiptNumber: null }).reference).toBeNull();
	});

	it('writes the first choice from the first payment’s method and each payment’s gateway and reference', () => {
		expect(
			originalChoice(
				[
					{ method: 'gateway', gateway: 'ccavenue', reference: '113000123' },
					{ method: 'upi', gateway: null, reference: 'UTR1' },
				],
				t,
			),
		).toBe(
			'rf_choose_original {"method":"rf_from_gateway","details":"ord_gateway_ccavenue, rf_from_ref {\\"ref\\":\\"113000123\\"}; rf_from_ref {\\"ref\\":\\"UTR1\\"}"}',
		);
		expect(originalChoice([{ method: 'cash', gateway: null, reference: null }], t)).toBe(
			'rf_choose_original_plain {"method":"rf_from_cash"}',
		);
		expect(originalChoice([], t)).toBe('rf_choose_original_plain {"method":"rf_from_gateway"}');
	});
});
