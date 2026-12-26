import { describe, expect, it } from 'vitest';

import { CheckoutBuyer, CheckoutPlace, CheckoutRequest, OrderBuyer, TaxInvoiceParty } from '../src/index';

/** Buying as a business at the shop checkout (owner OD7, 27 Nov). */

describe('checkout buyer (OD7)', () => {
	it('buys as a person when an older client sends nothing', () => {
		const request = CheckoutRequest.parse({
			delivery: { kind: 'saved', savedAddressId: 'adr_1' },
			billing: null,
			currency: 'INR',
		});
		expect(request.buyer).toEqual({ kind: 'personal' });
	});

	it('takes a business with a checked GSTIN, upper-cased, or with a tax ID instead', () => {
		expect(
			CheckoutBuyer.parse({ kind: 'business', businessName: ' Rang Mahal ', gstin: '19aaaaa0000a1zz' }),
		).toEqual({ kind: 'business', businessName: 'Rang Mahal', gstin: '19AAAAA0000A1ZZ', taxId: null });
		expect(CheckoutBuyer.parse({ kind: 'business', businessName: 'Loom Ltd', taxId: 'GB123456789' })).toMatchObject(
			{
				gstin: null,
				taxId: 'GB123456789',
			},
		);
	});

	it('refuses a business with no name, a GSTIN that fails its checks, or a tax ID too short', () => {
		expect(CheckoutBuyer.safeParse({ kind: 'business', businessName: ' ' }).success).toBe(false);
		const wrong = CheckoutBuyer.safeParse({ kind: 'business', businessName: 'A', gstin: '19AAAAA0000A1Z6' });
		expect(wrong.error?.issues[0]?.message).toBe('gstin_check_digit:Z');
		expect(CheckoutBuyer.safeParse({ kind: 'business', businessName: 'A', taxId: 'GB' }).success).toBe(false);
	});

	it('reads an older order and invoice with no business details', () => {
		expect(OrderBuyer.parse({ kind: 'person', name: 'Kavya Sharma' })).toMatchObject({
			businessName: null,
			taxId: null,
		});
		expect(TaxInvoiceParty.parse({ name: 'Kavya Sharma', stateCode: '19' }).taxId).toBeUndefined();
	});
});

describe('paying with the wallet at the shop (review B11)', () => {
	it('needs the figures the screen showed', () => {
		const place = {
			delivery: { kind: 'saved', savedAddressId: 'adr_1' },
			billing: null,
			currency: 'INR',
			idempotencyKey: 'shop-0123456789abcdef',
			seen: 'a'.repeat(43),
		};
		// Every order says what the screen showed, the wallet used or not.
		for (const useWallet of [false, true]) {
			expect(CheckoutPlace.safeParse({ ...place, useWallet }).error?.issues[0]?.message).toBe(
				'checkout_expected_needed',
			);
			expect(
				CheckoutPlace.safeParse({ ...place, useWallet, expected: { total: 100, walletTakes: 50 } }).success,
			).toBe(true);
		}
	});
});
