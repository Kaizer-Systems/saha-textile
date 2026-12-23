import { FormControl, FormGroup } from '@angular/forms';

import { describe, expect, it } from 'vitest';

import { CustomValidators } from './password-match';
import { priceValidator } from './price-validator';

describe('priceValidator (edges)', () => {
	it.each([
		['0', null],
		['0.5', null],
		['100.1', null],
		['007', null],
		[10, null],
		[10.5, null],
		['.5', { invalidPrice: true }],
		['5.', { invalidPrice: true }],
		['-5', { invalidPrice: true }],
		['1,000', { invalidPrice: true }],
		[' 10', { invalidPrice: true }],
		['10 ', { invalidPrice: true }],
		['1e3', { invalidPrice: true }],
		[10.255, { invalidPrice: true }],
	])('reads %j', (value, expected) => {
		expect(priceValidator(new FormControl<unknown>(value) as FormControl)).toEqual(expected);
	});
});

describe('CustomValidators.MatchValidator (edges)', () => {
	const validate = CustomValidators.MatchValidator('password', 'confirm');
	const group = (password: unknown, confirm: unknown) =>
		new FormGroup({ password: new FormControl(password), confirm: new FormControl(confirm) });

	it('treats two empty fields as matching', () => {
		expect(validate(group('', ''))).toBeNull();
		expect(validate(group(null, null))).toBeNull();
	});

	it('compares strictly: an empty field and a missing value differ, and so do case and spaces', () => {
		expect(validate(group('', null))).toEqual({ mismatch: true });
		expect(validate(group('Secret1', 'secret1'))).toEqual({ mismatch: true });
		expect(validate(group('Secret1', 'Secret1 '))).toEqual({ mismatch: true });
	});

	it('re-checks after either field changes', () => {
		const form = group('a', 'a');
		expect(validate(form)).toBeNull();
		form.controls.confirm.setValue('b');
		expect(validate(form)).toEqual({ mismatch: true });
		form.controls.password.setValue('b');
		expect(validate(form)).toBeNull();
	});
});
