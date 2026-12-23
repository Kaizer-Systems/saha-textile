import { TestBed } from '@angular/core/testing';

import { describe, expect, it, vi } from 'vitest';

import { NewsletterSignup } from '@core/consent/newsletter-signup';

import { Newsletter } from './newsletter';

const render = (join: (email: string) => Promise<unknown>) => {
	const signup = { join: vi.fn(join) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: NewsletterSignup, useValue: signup }] });
	TestBed.overrideComponent(Newsletter, { set: { imports: [], template: '' } });
	return { box: TestBed.createComponent(Newsletter).componentInstance, signup };
};

describe('the newsletter box (home page, Page Builder strip)', () => {
	it('sends the typed address and shows the status line ("Check your email" for a guest)', async () => {
		const notice = { key: 'ofr_check_email', params: { email: 'guest@example.test' }, joined: true };
		const { box, signup } = render(async () => notice);
		await box.subscribe('guest@example.test');
		expect(signup.join).toHaveBeenCalledWith('guest@example.test');
		expect(box.notice()).toEqual(notice);
		expect(box.busy()).toBe(false);
	});

	it('keeps the line as it was when nothing was sent, and sends one at a time', async () => {
		const { box, signup } = render(async () => null);
		await box.subscribe('');
		expect(box.notice()).toBeNull();
		box.busy.set(true);
		await box.subscribe('guest@example.test');
		expect(signup.join).toHaveBeenCalledOnce();
	});
});
