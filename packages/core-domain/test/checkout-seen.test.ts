import { describe, expect, it } from 'vitest';

import {
	checkoutChoicesText,
	checkoutOrderKeyText,
	checkoutSeenText,
	type CheckoutChoices,
	type CheckoutSeenAddress,
	type CheckoutSeenFacts,
	type CheckoutSeenLine,
} from '../src/orders/checkout-seen';

/** What tells one checkout from another: what the shopper saw, who buys, and what they chose since. */

const kolkata: CheckoutSeenAddress = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	gstStateCode: '19',
	postalCode: '700029',
	country: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
};
const howrah = { ...kolkata, city: 'Howrah', postalCode: '711101' };

describe('the choices a request and an order share', () => {
	const choices = (over: Partial<CheckoutChoices> = {}): CheckoutChoices => ({
		currency: 'INR',
		couponCodes: ['WELCOME', 'FREESHIP'],
		delivery: kolkata,
		billing: null,
		addressInIndia: null,
		wallet: false,
		giftCards: false,
		...over,
	});
	const asKept = checkoutChoicesText(choices());

	it('read the same however they were written down', () => {
		const typed = choices({
			currency: 'inr ',
			couponCodes: ['freeship', 'Welcome', 'WELCOME'],
			delivery: { ...kolkata, city: ' Kolkata ', line2: '', landmark: null, altMobile: null, country: 'in' },
		});
		expect(checkoutChoicesText(typed)).toBe(asKept);
	});

	it.each<[string, Partial<CheckoutChoices>]>([
		['another delivery address', { delivery: howrah }],
		['a billing address', { billing: howrah }],
		['the same address typed for billing', { billing: kolkata }],
		['an address in India', { addressInIndia: kolkata }],
		['another currency', { currency: 'USD' }],
		['one coupon fewer', { couponCodes: ['WELCOME'] }],
		['the wallet', { wallet: true }],
		['the gift card balance', { giftCards: true }],
	])('read differently with %s', (_name, over) => {
		expect(checkoutChoicesText(choices(over))).not.toBe(asKept);
	});
});

describe('what the shopper saw', () => {
	const saree: CheckoutSeenLine = {
		lineId: 'l1',
		productId: 'p1',
		variationId: null,
		quantity: 1,
		unitPriceINR: 5_490,
		lineTotalINR: 5_490,
		lineTotal: 5_490,
		couponINR: 100,
		options: [{ code: 'blouse', value: 'Stitched', priceDeltaINR: 500 }],
		measurements: [{ code: 'bust', value: 34, unit: 'in' }],
		parts: [{ productId: 'p2', variationId: null, quantity: 1 }],
		madeToOrder: false,
		giftCard: null,
	};
	const card: CheckoutSeenLine = {
		...saree,
		lineId: 'l2',
		options: [],
		measurements: [],
		parts: [],
		giftCard: {
			designId: 'gcd_1',
			amount: 1_000,
			currency: 'inr',
			delivery: 'email',
			recipientName: 'Priya',
			recipientContact: 'priya@example.test',
			recipientMobile: null,
			message: 'Happy birthday',
			fromName: 'Ananya',
			sendAt: null,
		},
	};
	const facts = (over: Partial<CheckoutSeenFacts> = {}): CheckoutSeenFacts => ({
		customerId: 'cus_1',
		currency: 'INR',
		lines: [saree, card],
		coupons: [
			{ code: 'WELCOME', amountINR: 100, deliveryAmountINR: 0 },
			{ code: 'FREESHIP', amountINR: 0, deliveryAmountINR: 200 },
		],
		shipping: { chargeINR: 0, charge: 0, zone: 'domestic' },
		totalINR: 6_390,
		total: 6_390,
		wallet: { takesINR: 0, takes: 0 },
		giftCards: { takesINR: 0, takes: 0 },
		delivery: kolkata,
		billing: kolkata,
		billingSameAsDelivery: true,
		addressInIndia: null,
		invoiceSource: 'billing',
		...over,
	});

	it('is one text whatever order the coupons were typed in, twice the same code too', () => {
		const [first, second] = facts().coupons;
		if (!first || !second) throw new Error('two coupons');
		expect(checkoutSeenText(facts({ coupons: [second, first] }))).toBe(checkoutSeenText(facts()));
		expect(checkoutSeenText(facts({ coupons: [first, first] }))).not.toBe(checkoutSeenText(facts()));
	});

	it.each<[string, Partial<CheckoutSeenFacts>]>([
		['the price', { lines: [{ ...saree, unitPriceINR: 5_990 }, card] }],
		['the address', { delivery: howrah }],
		['an address in India', { addressInIndia: howrah }],
		['what the wallet takes', { wallet: { takesINR: 100, takes: 100 } }],
	])('is another text when %s changes', (_name, over) => {
		expect(checkoutSeenText(facts(over))).not.toBe(checkoutSeenText(facts()));
	});

	it('makes one key for one customer, sight and buyer, and another for a business', () => {
		const person = { businessName: null, gstin: null, taxId: null };
		const key = checkoutOrderKeyText('cus_1', 'seen', person);
		expect(checkoutOrderKeyText('cus_1', 'seen', { ...person })).toBe(key);
		expect(checkoutOrderKeyText('cus_1', 'seen', { ...person, businessName: 'Das Sarees' })).not.toBe(key);
		expect(checkoutOrderKeyText('cus_1', 'other', person)).not.toBe(key);
	});
});
