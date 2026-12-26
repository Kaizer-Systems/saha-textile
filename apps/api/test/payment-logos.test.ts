import { PaymentLogos } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { paymentLogos } from '../src/media/payment-logos';

const logos = paymentLogos((key) => `https://cdn.test/${key}`);
const all = [...logos.rupees, ...logos.otherCurrencies];

describe('paymentLogos', () => {
	it('gives rupee shoppers the gateway’s brands and everyone else PayPal alone', () => {
		expect(logos.rupees.map((logo) => logo.name)).toEqual([
			'Visa',
			'Mastercard',
			'RuPay',
			'American Express',
			'BHIM UPI',
			'CCAvenue',
		]);
		expect(logos.otherCurrencies.map((logo) => logo.name)).toEqual(['PayPal']);
		expect(PaymentLogos.parse(logos)).toEqual(logos);
	});

	it('shows every logo at one height, because the brands ask for equal size', () => {
		expect(new Set(all.map((logo) => logo.height))).toEqual(new Set([36]));
	});

	it('offers sharper files for denser screens, each named by its width and its content', () => {
		for (const logo of all) {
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
