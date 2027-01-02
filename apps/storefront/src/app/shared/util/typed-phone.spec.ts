import { FormControl, FormGroup, Validators } from '@angular/forms';

import { describe, expect, it } from 'vitest';

import { typedPhone, typedPhoneValidator } from './typed-phone';

describe('typedPhone', () => {
	it.each([
		['9830012345'],
		['98300 12345'],
		['98300-12345'],
		['(98300) 12345'],
		['+91 98300 12345'],
		['91 98300 12345'],
		['098300 12345'],
		['৯৮৩০০ ১২৩৪৫'],
		['  9830012345 '],
	])('reads %s as one Indian number', (typed) => {
		expect(typedPhone('91', typed)).toBe('+919830012345');
	});

	it('keeps the picked code abroad, and the code typed with a plus', () => {
		expect(typedPhone('44', '7700 900123')).toBe('+447700900123');
		expect(typedPhone('44', '+44 7700-900123')).toBe('+447700900123');
		expect(typedPhone('91', '+44 7700 900123')).toBe('+447700900123');
		expect(typedPhone('44', '+91 98300 12345')).toBe('+919830012345');
		// A number that begins with 0 in its own country (Côte d’Ivoire) keeps it.
		expect(typedPhone('225', '07 12 34 56 78')).toBe('+2250712345678');
	});

	it('reads with India’s code while none is picked', () => {
		expect(typedPhone(null, '98300 12345')).toBe('+919830012345');
		expect(typedPhone('', '98300 12345')).toBe('+919830012345');
	});

	it.each([
		['91', '98300 1234'],
		['91', '98300 123456'],
		['91', 'asha@example.test'],
		['44', '12'],
		['44', 'call me'],
		['91', ''],
		['91', null],
	])('with +%s, %s is no phone number', (code, typed) => {
		expect(typedPhone(code, typed)).toBeNull();
	});
});

describe('typedPhoneValidator', () => {
	/** What is wrong with the box once something is typed in it, beside its picker. */
	const form = (code: string | null, phone: string) => {
		const box = new FormControl('', [Validators.required, typedPhoneValidator]);
		new FormGroup({ country_code: new FormControl(code), phone: box });
		box.setValue(phone);
		return box.errors;
	};

	it('leaves an empty box to the rule that asks for one, and passes a number it can read', () => {
		expect(form('91', '')).toEqual({ required: true });
		expect(form('91', '+91 98300 12345')).toBeNull();
	});

	it('names the words of its country’s kind of number', () => {
		expect(form('91', '98300')).toEqual({ phone: 'gc_mobile_india' });
		expect(form(null, '98300')).toEqual({ phone: 'gc_mobile_india' });
		expect(form('44', '12')).toEqual({ phone: 'gc_mobile_abroad' });
		// Alone, without a picker beside it, a box is read as an Indian number.
		const alone = new FormControl('98300');
		expect(typedPhoneValidator(alone)).toEqual({ phone: 'gc_mobile_india' });
		expect(new FormGroup({ alone }).valid).toBe(true);
		expect(typedPhoneValidator(alone)).toEqual({ phone: 'gc_mobile_india' });
	});
});
