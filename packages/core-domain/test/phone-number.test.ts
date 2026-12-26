import { normalisePhone } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { cashBuyerOf } from '../src/cash/cash-limits';
import { buyerPhoneFrom, phoneNumberFrom } from '../src/countries/index';

const india = (number: string) => ({ countryCallingCode: '91', number });

describe('a phone typed as text', () => {
	it.each([
		['98300 12345', india('9830012345')],
		['098300-12345', india('9830012345')],
		['91 98300 12345', india('9830012345')],
		['+91 (98300) 12345', india('9830012345')],
		['৯৮৩০০ ১২৩৪৫', india('9830012345')],
		['033 2552 1595', india('3325521595')],
		['+44 7700 900123', { countryCallingCode: '44', number: '7700900123' }],
		['+880 1712 345678', { countryCallingCode: '880', number: '1712345678' }],
		['+290 5123', { countryCallingCode: '290', number: '5123' }],
	])('%s is a number with its country’s code', (typed, number) => {
		expect(phoneNumberFrom(typed, normalisePhone)).toEqual(number);
		expect(buyerPhoneFrom(typed, normalisePhone)).toEqual({ mobile: number });
	});

	it.each([
		'98300 1234',
		'98300 123456',
		'+91 98300 1234',
		'+91 98300 123456',
		'44 7700 900123',
		'+290 512',
		'+44 7700 900123 4567',
		'+44 77oo 900123',
		'none',
	])('%s can’t be read, and an order’s buyer keeps it as typed', (typed) => {
		expect(phoneNumberFrom(typed, normalisePhone)).toBeNull();
		expect(buyerPhoneFrom(typed, normalisePhone)).toEqual({ mobile: null, mobileAsTyped: typed });
	});

	it('no text is no phone', () => {
		expect(phoneNumberFrom('', normalisePhone)).toBeNull();
		expect(buyerPhoneFrom('', normalisePhone)).toEqual({ mobile: null });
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
