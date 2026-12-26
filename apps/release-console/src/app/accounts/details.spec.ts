import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { DetailFields } from './detail-fields';
import { checkDetails } from './details';

describe('an account’s name, email and login ID', () => {
	it('are kept trimmed, the email and login ID in small letters', () => {
		expect(checkDetails({ name: ' Asha Roy ', email: ' Asha@Example.com ', login: ' Asha ' })).toEqual({
			details: { name: 'Asha Roy', email: 'asha@example.com', login: 'asha' },
		});
	});

	it('say what is wrong with each one', () => {
		expect(checkDetails({ name: '', email: 'asha', login: 'a@b' })).toEqual({
			errors: {
				name: 'Type a name.',
				email: 'Type an email address, like name@example.com.',
				login: 'Use 2 to 32 letters, digits, dots, dashes or underscores.',
			},
		});
		expect(checkDetails({ name: 'Asha', email: 'asha@example.com', login: '-' })).toEqual({
			errors: { login: 'Use 2 to 32 letters, digits, dots, dashes or underscores.' },
		});
	});

	it('are typed in three boxes, each losing its own words as it is put right', () => {
		const fixture = TestBed.createComponent(DetailFields);
		fixture.componentRef.setInput('prefix', 'x-');
		fixture.componentRef.setInput('typed', { name: '', email: '', login: '' });
		fixture.componentRef.setInput('errors', { name: 'Type a name.', login: 'Use 2 to 32 letters.' });
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		const box = (key: string) => el.querySelector(`#x-${key}`) as HTMLInputElement;
		expect(box('name').classList.contains('e')).toBe(true);
		expect(box('email').autocomplete).toBe('off');
		box('name').value = 'Asha';
		box('name').dispatchEvent(new Event('input'));
		fixture.detectChanges();
		expect(fixture.componentInstance.typed()).toEqual({ name: 'Asha', email: '', login: '' });
		expect([...el.querySelectorAll('.err')].map((e) => e.textContent?.trim())).toEqual(['Use 2 to 32 letters.']);
		fixture.componentRef.setInput('own', true);
		fixture.componentRef.setInput('large', true);
		fixture.detectChanges();
		expect(box('login').autocomplete).toBe('username');
		expect(box('login').style.fontSize).toBe('16px');
	});
});
