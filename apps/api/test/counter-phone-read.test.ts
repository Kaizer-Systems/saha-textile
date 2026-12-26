import { normalisePhone } from '@saha-textile/contracts';
import { buyerPhoneFrom, phoneNumberFrom } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('counter_problem_', 'ret_problem_', 'cash_problem_');

const india = (number: string) => ({ countryCallingCode: '91', number });

/** What a person types at the till, read by the core with the forms' own normaliser, as the till does it. */
describe('a phone typed at the counter', () => {
	it.each([
		['98300 12345', india('9830012345')],
		['098300-12345', india('9830012345')],
		['91 98300 12345', india('9830012345')],
		['+91 (98300) 12345', india('9830012345')],
		['৯৮৩০০ ১২৩৪৫', india('9830012345')],
		['033 2552 1595', india('3325521595')],
		['+44 7700 900123', { countryCallingCode: '44', number: '7700900123' }],
		['+880 1712 345678', { countryCallingCode: '880', number: '1712345678' }],
	])('%s is a number with its country’s code', (typed, number) => {
		expect(phoneNumberFrom(typed, normalisePhone)).toEqual(number);
		expect(buyerPhoneFrom(typed, normalisePhone)).toEqual({ mobile: number });
	});

	it.each(['98300 1234', '98300 123456', '+91 98300 1234', '44 7700 900123', '+44 77oo 900123', 'none'])(
		'%s can’t be read, and stays as typed',
		(typed) => {
			expect(phoneNumberFrom(typed, normalisePhone)).toBeNull();
			expect(buyerPhoneFrom(typed, normalisePhone)).toEqual({ mobile: null, mobileAsTyped: typed });
		},
	);
});
