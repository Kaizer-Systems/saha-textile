import { PaymentLogo } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { paymentLogos } from '../src/media/payment-logos';

const logos = paymentLogos((key) => `https://cdn.test/${key}`);

describe('paymentLogos', () => {
	it('is one list of everything the shop accepts, the rupee gateway’s brands and PayPal', () => {
		expect(logos.map((logo) => logo.name)).toEqual([
			'Visa',
			'Mastercard',
			'RuPay',
			'American Express',
			'BHIM UPI',
			'CCAvenue',
			'PayPal',
		]);
		expect(PaymentLogo.array().parse(logos)).toEqual(logos);
	});

	it('shows every logo at one height, because the brands ask for equal size', () => {
		expect(new Set(logos.map((logo) => logo.height))).toEqual(new Set([36]));
	});

	it('offers sharper files for denser screens, each named by its width and its content', () => {
		for (const logo of logos) {
			const files = logo.srcset.split(', ');
			expect(logo.url).toBe(files[0]?.split(' ')[0]);
			files.forEach((file, index) => {
				const [address, density] = file.split(' ');
				expect(density).toBe(`${index + 1}x`);
				expect(address).toMatch(
					new RegExp(
						`^https://cdn\\.test/brand/payment-logos/[a-z-]+-${logo.width * (index + 1)}w-[0-9a-f]{8}\\.webp$`,
					),
				);
			});
		}
	});
});
