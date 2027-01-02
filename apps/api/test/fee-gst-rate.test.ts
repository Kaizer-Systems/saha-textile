import { HSN_RATES } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PaymentRoutingService } from '../src/fx/payment-routing.service';
import { PAYMENT_FEE_SAC, paymentFeeGstRate } from '../src/payment-methods/fee-gst-rate';
import { PaymentMethodsService } from '../src/payment-methods/payment-methods.service';
import { inSteps } from './steps';

/** Owner lock (12 Dec 2026): the GST on a payment fee with no agreed rate comes from RS-HSN-RATES, by the day. */

describe('the GST rate on a payment fee', () => {
	const templates = { ruleSetEntries: vi.fn(async (_code: string) => HSN_RATES.entries) };

	it('reads SAC 997158 in the installed GST rate list on the payment’s day, and nothing before it or without it', async () => {
		expect(PAYMENT_FEE_SAC).toBe('997158');
		expect(await paymentFeeGstRate(templates, '2026-12-12')).toBe(18);
		expect(templates.ruleSetEntries).toHaveBeenCalledWith('RS-HSN-RATES');
		// Before GST there is no entry in force.
		expect(await paymentFeeGstRate(templates, '2017-06-30')).toBeNull();
		expect(await paymentFeeGstRate(null, '2026-12-12')).toBeNull();
		// Two dated entries: each day takes its own.
		const shipped = HSN_RATES.entries.find((e) => e.code === PAYMENT_FEE_SAC);
		const dated = [
			{ ...shipped, ratePercent: 18, to: '2026-12-31' },
			{ ...shipped, ratePercent: 12, from: '2027-01-01' },
		];
		const changed = { ruleSetEntries: async () => dated as never };
		expect(await paymentFeeGstRate(changed, '2026-12-31')).toBe(18);
		expect(await paymentFeeGstRate(changed, '2027-01-01')).toBe(12);
	});

	it('is what the gateway routing and the payment methods answer for a day', async () => {
		const routing = new PaymentRoutingService({} as never, {} as never, null, null, null, null, templates as never);
		expect(await routing.feeGstRate('2026-12-12')).toBe(18);
		const methods = new PaymentMethodsService(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			inSteps,
			null,
			null,
			null,
			templates as never,
		);
		expect(await methods.feeGstRate('2026-12-12')).toBe(18);
	});
});
