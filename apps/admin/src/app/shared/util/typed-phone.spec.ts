import { describe, expect, it } from 'vitest';

import { typedPhone } from './typed-phone';

describe('typedPhone', () => {
	it.each(['9830012345', '98300 12345', '098300-12345', '91 98300 12345', '+91 98300 12345', '৯৮৩০০ ১২৩৪৫'])(
		'sends %s as one Indian number',
		(typed) => expect(typedPhone('91', typed)).toBe('+919830012345'),
	);

	it('puts the picked code before a number of another country, its own 0 included', () => {
		expect(typedPhone('44', '7700 900123')).toBe('+447700900123');
		expect(typedPhone('44', '07700 900123')).toBe('+4407700900123');
		expect(typedPhone('225', '07 12 34 56 78')).toBe('+2250712345678');
	});

	it('keeps the code a number was typed or pasted with, whichever is picked', () => {
		expect(typedPhone('91', ' +44 7700 900123 ')).toBe('+447700900123');
		expect(typedPhone('44', '+91 98300 12345')).toBe('+919830012345');
	});

	it('sends what is no number of its country for the server to refuse, and nothing for an empty box', () => {
		expect(typedPhone('91', '98300 1234')).toBe('+91983001234');
		expect(typedPhone('91', '  ')).toBe('');
	});
});
