import { AddressProblem } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	type AddressBox,
	addressProblem,
	addressReason,
	addressRefusalWords,
	refusedAddress,
	refusedBoxes,
} from './address-refusal';
import { refusedAt } from './address-refusal.testing';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

const words = (lang: 'en' | 'bn') =>
	({
		getActiveLang: () => lang,
		translate: (key: string, params: Record<string, string> = {}) =>
			Object.entries(params).reduce(
				(text, [name, value]) => text.replace(`{{${name}}}`, value),
				String(({ en, bn }[lang] as Record<string, string>)[key] ?? `no words: ${key}`),
			),
	}) as never;
const box = (name: AddressBox, code: string, params = {}) => ({ box: name, code, params });
/** The codes of the address's request check, which come as the message. */
const CHECKED = ['english_letters_only', 'phone_digits', 'calling_code_shape'];

describe('why an address was refused', () => {
	it.each(['en', 'bn'] as const)('has words for every reason the API can give: %s', (lang) => {
		for (const code of [...AddressProblem.options, ...CHECKED]) {
			const said = addressReason(box('city', code, { countryCode: 'GB' }), {}, words(lang));
			expect(said, code).toBeTruthy();
			expect(said, code).not.toMatch(/no words|\{\{/);
		}
		expect(addressReason(box('city', 'brand_new'), {}, words(lang))).toBeNull();
	});

	it('says an Indian PIN code and number in India’s own words, and any other country’s in general ones', () => {
		const shape = box('postalCode', 'postal_code_shape');
		expect(addressReason(shape, { countryCode: 'IN' }, words('en'))).toBe('A PIN code has 6 digits.');
		expect(addressReason(shape, { country: 'GB' }, words('en'))).toBe(
			'It doesn’t look like a postal code of this country.',
		);
		const number = box('altMobile', 'alt_mobile_invalid');
		const said = (countryCallingCode: string) =>
			addressReason(number, { altMobile: { countryCallingCode } }, words('en'));
		expect(said('91')).toBe('10 digits, without the leading 0');
		expect(said('44')).toBe('Check this number and its country code.');
		expect(addressReason(number, { altMobile: null }, words('bn'))).toBe('নম্বর আর দেশের কোড দেখে নিন।');
	});

	it('names the box as its country calls it, and only the box for a reason without words', () => {
		const pin = box('postalCode', 'pin_unknown');
		expect(addressProblem(pin, {}, words('en'))).toBe('PIN code: India Post doesn’t list this PIN code.');
		expect(addressProblem(box('postalCode', 'x'), { countryCode: 'GB' }, words('en'))).toBe(
			'The address could not be saved: Postcode',
		);
		expect(addressProblem(box('postalCode', 'postal_code_required'), {}, words('en'))).toBe(
			'Postal code: This country’s addresses need one.',
		);
		expect(addressProblem(box('countryCode', 'country_not_offered', { countryCode: 'GB' }), {}, words('bn'))).toBe(
			'দেশ: আমরা এই দেশে পরিষেবা দিই না: যুক্তরাজ্য।',
		);
	});

	it('reads the box from any depth of the path, and leaves out a part that is no box of an address', () => {
		const part = (...path: string[]) => ({ path, code: 'phone_digits', params: {} });
		expect(refusedBoxes([part('addresses', '1', 'mobile', 'number'), part('email'), part()])).toEqual([
			box('mobile', 'phone_digits'),
		]);
	});

	it('is an address’s refusal only when a box of it has one of its reasons', () => {
		const wrong = refusedAt(['postalCode', 'pin_unknown'], ['mobile', 'mobile_india_ten_digits']);
		expect(refusedAddress(wrong)).toEqual([
			box('postalCode', 'pin_unknown'),
			box('mobile', 'mobile_india_ten_digits'),
		]);
		expect(addressRefusalWords(wrong, words('en'))).toBe(
			'PIN code: India Post doesn’t list this PIN code. · Mobile number: 10 digits, without the leading 0',
		);
		// A shop's own mobile, or a city of another form, refused for something else keeps that form's words.
		const other = [refusedAt(['mobile', 'store_phone_wrong']), refusedAt(['id', 'pin_unknown']), new Error('down')];
		for (const error of [...other, null]) {
			expect(refusedAddress(error)).toEqual([]);
			expect(addressRefusalWords(error, words('en'))).toBeNull();
		}
	});
});
