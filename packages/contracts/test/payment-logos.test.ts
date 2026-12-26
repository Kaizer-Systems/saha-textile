import { describe, expect, it } from 'vitest';

import { PaymentLogo, StorefrontBrand } from '../src/site-settings';

const visa = {
	name: 'Visa',
	url: 'https://cdn.test/v.webp',
	srcset: 'https://cdn.test/v.webp 1x',
	width: 60,
	height: 36,
};

describe('payment logos in the shop brand', () => {
	it('are none where an older answer has no such part', () => {
		expect(StorefrontBrand.shape.paymentLogos.parse(undefined)).toEqual({ rupees: [], otherCurrencies: [] });
	});

	it('need a name, because it is the picture’s alternative text', () => {
		expect(PaymentLogo.parse(visa)).toEqual(visa);
		expect(PaymentLogo.safeParse({ ...visa, name: undefined }).success).toBe(false);
	});
});
