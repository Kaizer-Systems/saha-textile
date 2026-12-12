import { describe, expect, it } from 'vitest';

import { AdminPaymentRouting, GatewayCharge, PaymentRoutingSettings } from '../src/fx';

/** Brief 26 revision 8 (E1): each gateway's bank from a day, the agreed charges, and where its money waits. */

describe('a gateway’s bank and charges (revision 8, E1)', () => {
	it('starts with no bank and no agreed charges, at the law’s GST rate for the fee (none typed)', () => {
		const settings = PaymentRoutingSettings.parse({});
		expect(settings.paysInto).toEqual({ ccavenue: [], razorpay: [], paypal: [] });
		expect(settings.expectedCharges.ccavenue.card).toEqual({ percent: 0, flatINR: 0, gstPercent: null });
		expect(Object.keys(settings.expectedCharges.razorpay)).toEqual(['card', 'upi', 'netBanking', 'wallet']);
	});

	it('keeps each change of bank from its own later day, oldest first', () => {
		const paysInto = {
			ccavenue: [
				{ bankAccountId: 'bank_1', from: '2026-11-01' },
				{ bankAccountId: 'bank_2', from: '2026-12-01' },
			],
			razorpay: [],
			paypal: [{ bankAccountId: 'bank_1', from: '2026-11-30' }],
		};
		expect(PaymentRoutingSettings.parse({ paysInto }).paysInto).toEqual(paysInto);
		const backwards = { ...paysInto, ccavenue: [...paysInto.ccavenue].reverse() };
		const refused = PaymentRoutingSettings.safeParse({ paysInto: backwards });
		expect([refused.success, refused.error?.issues[0]?.message]).toEqual([false, 'pay_bank_dates_order']);
		const sameDay = { ...paysInto, paypal: [paysInto.paypal[0], paysInto.paypal[0]] };
		expect(PaymentRoutingSettings.safeParse({ paysInto: sameDay }).success).toBe(false);
		const badDay = { ...paysInto, paypal: [{ bankAccountId: 'bank_1', from: '30/11/2026' }] };
		expect(PaymentRoutingSettings.safeParse({ paysInto: badDay }).success).toBe(false);
	});

	it('takes a charge as a percentage, a flat amount or both, with an agreed GST rate within a technical bound', () => {
		// No rate typed: null, the law's rate for the fee service (RS-HSN-RATES SAC 997158) on the payment's day.
		expect(GatewayCharge.parse({ percent: 2, flatINR: 0 })).toEqual({ percent: 2, flatINR: 0, gstPercent: null });
		expect(GatewayCharge.parse({ percent: 2, flatINR: 0, gstPercent: 18 }).gstPercent).toBe(18);
		expect(GatewayCharge.parse({ percent: 0, flatINR: 15, gstPercent: 0 }).flatINR).toBe(15);
		for (const bad of [
			{ percent: -1, flatINR: 0 },
			{ percent: 101, flatINR: 0 },
			{ percent: 0, flatINR: -1 },
			{ percent: 0, flatINR: 0, gstPercent: 101 },
		])
			expect(GatewayCharge.safeParse(bad).success).toBe(false);
	});

	it('names where each gateway’s money waits on the settings page, with no ledger until it is made', () => {
		const view = {
			settings: PaymentRoutingSettings.parse({}),
			keysOnServer: { ccavenue: true, razorpay: false, paypal: true },
			built: { ccavenue: true, razorpay: false, paypal: true },
			clearing: {
				ccavenue: { ledgerId: 'led_role_gateway_clearing_ccavenue', name: 'CCAvenue clearing' },
				razorpay: { ledgerId: null, name: 'Razorpay clearing' },
				paypal: { ledgerId: null, name: 'PayPal clearing' },
			},
		};
		expect(AdminPaymentRouting.parse(view).clearing).toEqual(view.clearing);
		expect(AdminPaymentRouting.safeParse({ ...view, clearing: undefined }).success).toBe(false);
	});
});
