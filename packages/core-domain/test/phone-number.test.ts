import { describe, expect, it, vi } from 'vitest';

import { cashBuyerOf } from '../src/cash/cash-limits';
import { buyerPhoneFrom, phoneNumberFrom } from '../src/countries/index';

const india = (number: string) => ({ countryCallingCode: '91', number });

/** The caller's normaliser: here only spaces go. How the forms' own one reads what is typed is tested in the API. */
const noSpaces = (typed: string) => typed.replaceAll(' ', '');

describe('a phone typed as text', () => {
	it('is brought to its international form by the caller’s normaliser', () => {
		const normalise = vi.fn(() => '+919830012345');
		expect(phoneNumberFrom('98300 12345', normalise)).toEqual(india('9830012345'));
		expect(normalise).toHaveBeenCalledExactlyOnceWith('98300 12345');
	});

	it.each([
		['+91 98300 12345', india('9830012345')],
		['+44 7700 900123', { countryCallingCode: '44', number: '7700900123' }],
		['+880 1712 345678', { countryCallingCode: '880', number: '1712345678' }],
		['+290 5123', { countryCallingCode: '290', number: '5123' }],
	])('%s is a number with its country’s code', (typed, number) => {
		expect(phoneNumberFrom(typed, noSpaces)).toEqual(number);
		expect(buyerPhoneFrom(typed, noSpaces)).toEqual({ mobile: number });
	});

	it.each([
		'98300 12345',
		'+91 98300 1234',
		'+91 98300 123456',
		'+290 512',
		'+44 7700 900123 4567',
		'+44 77oo 900123',
		'none',
	])('%s, as it reaches the reader, can’t be read, and an order’s buyer keeps it as typed', (typed) => {
		expect(phoneNumberFrom(typed, noSpaces)).toBeNull();
		expect(buyerPhoneFrom(typed, noSpaces)).toEqual({ mobile: null, mobileAsTyped: typed });
	});

	it('no text is no phone', () => {
		expect(phoneNumberFrom('', noSpaces)).toBeNull();
		expect(buyerPhoneFrom('', noSpaces)).toEqual({ mobile: null });
	});
});

describe('the buyer the day’s cash limit knows an order by', () => {
	it('has the order’s number, or the text that can’t be read as one', () => {
		expect(cashBuyerOf({ userId: 'cus_1', buyer: { mobile: india('9830012345'), gstin: null } })).toEqual({
			customerId: 'cus_1',
			businessId: null,
			gstin: null,
			mobile: india('9830012345'),
		});
		expect(cashBuyerOf({ buyer: { mobile: null, mobileAsTyped: '98300 1234' } }).mobile).toBe('98300 1234');
		expect(cashBuyerOf({}).mobile).toBeNull();
	});
});
