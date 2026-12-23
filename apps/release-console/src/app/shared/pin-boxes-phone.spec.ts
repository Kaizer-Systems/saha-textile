import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PinBoxes } from './pin-boxes';
import { ConsoleApi } from '../data/console-api';

const TICKET = {
	ticket: 'p'.repeat(20),
	options: {
		challenge: 'AQ',
		rpId: 'localhost',
		timeout: 1,
		userVerification: 'required' as const,
		allowCredentials: [],
	},
};
const SIGNED = {
	id: 'AQ',
	rawId: new Uint8Array([1]).buffer,
	response: {
		clientDataJSON: new Uint8Array([123, 125]).buffer,
		authenticatorData: new Uint8Array([1]).buffer,
		signature: new Uint8Array([2]).buffer,
		userHandle: null,
	},
};

/** A change's dialog on a computer without its own passkey: a form with a PIN field and a main button. */
function make(api: Record<string, unknown> = {}, inputs: Record<string, unknown> = {}) {
	const calls = {
		phonePasskey: vi.fn(async () => ({ available: true, name: 'iPhone 16 Pro · installed app' })),
		phoneCheckOptions: vi.fn(async () => TICKET),
		phoneCheck: vi.fn(async () => '482913'),
		...api,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: ConsoleApi, useValue: calls }] });
	const form = document.createElement('form');
	form.innerHTML = '<div class="fld"><label>PIN</label></div><button type="submit" disabled>Go</button>';
	document.body.append(form);
	const fixture = TestBed.createComponent(PinBoxes);
	(form.querySelector('.fld') as HTMLElement).append(fixture.nativeElement as HTMLElement);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	const button = form.querySelector('button') as HTMLButtonElement;
	const host = { pin: signal(''), sent: signal(0) };
	form.addEventListener('submit', (e) => {
		e.preventDefault();
		host.sent.set(host.sent() + 1);
	});
	fixture.componentInstance.changed.subscribe((v) => {
		host.pin.set(v);
		button.disabled = v.length !== 6;
	});
	fixture.detectChanges();
	const render = () => {
		fixture.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	return { fixture, el: form, api: calls, host, render };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const line = (el: HTMLElement) =>
	[...el.querySelectorAll<HTMLElement>('.t.c')].find((s) => s.textContent?.includes('my phone'));
const back = (el: HTMLElement) =>
	[...el.querySelectorAll<HTMLElement>('.t.c')].find((s) => s.textContent?.includes('Use the PIN instead'));

beforeEach(() => {
	localStorage.clear();
	Object.defineProperty(navigator, 'credentials', { value: { get: vi.fn(async () => SIGNED) }, configurable: true });
});
afterEach(() => {
	Reflect.deleteProperty(navigator, 'userAgent');
	localStorage.clear();
	document.body.innerHTML = '';
});

describe('a phone’s passkey on a computer without its own (devices brief 2 · C)', () => {
	it('offers the line under the boxes, shows the steps while the phone confirms, then presses the main button', async () => {
		let answer: (code: string) => void = () => undefined;
		const phoneCheck = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
		const { el, api, host, render } = make({ phoneCheck });
		await settle();
		render();
		expect(api.phonePasskey).toHaveBeenCalledTimes(1);
		expect(el.querySelector('.pinbox')).not.toBeNull();
		line(el)?.click();
		render();
		expect(el.querySelector('.pinbox')).toBeNull();
		expect(el.textContent).toContain('Your browser shows a QR code');
		expect(el.textContent).toContain('The change goes ahead by itself once the phone has confirmed.');
		expect((el.querySelector('label') as HTMLElement).hidden).toBe(true);
		await vi.waitFor(() => expect(phoneCheck).toHaveBeenCalledWith('p'.repeat(20), expect.anything()));
		answer('482913');
		await vi.waitFor(() => expect(host.pin()).toBe('482913'));
		render();
		await vi.waitFor(() => expect(host.sent()).toBe(1));
		expect(el.querySelector('.pinbox')).not.toBeNull();
		expect((el.querySelector('label') as HTMLElement).hidden).toBe(false);
	});

	it('says why the phone did not answer, and goes back to the PIN', async () => {
		const phoneCheckOptions = vi.fn(async () =>
			Promise.reject(new Error('No phone with a passkey here. Use the console PIN.')),
		);
		const { el, render } = make({ phoneCheckOptions });
		await settle();
		render();
		line(el)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await settle();
		render();
		expect(el.querySelector('.err')?.textContent).toBe('No phone with a passkey here. Use the console PIN.');
		back(el)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		render();
		expect(el.querySelector('.pinbox')).not.toBeNull();
		expect(el.querySelector('.err')).toBeNull();
		line(el)?.click();
		render();
		back(el)?.click();
		render();
		expect(el.querySelector('.pinbox')).not.toBeNull();
	});

	it('asks nothing while the dialog is busy', async () => {
		const { el, api, fixture, render } = make();
		await settle();
		fixture.componentRef.setInput('disabled', true);
		render();
		line(el)?.click();
		render();
		expect(api.phoneCheckOptions).not.toHaveBeenCalled();
		expect(el.querySelector('.pinbox')).not.toBeNull();
	});

	it('is not offered without a listed phone, on the lock screen, or on a phone or tablet', async () => {
		const none = make({ phonePasskey: vi.fn(async () => ({ available: false, name: null })) });
		await settle();
		none.render();
		expect(line(none.el)).toBeUndefined();
		const lock = make({}, { passkey: false });
		await settle();
		lock.render();
		expect(lock.api.phonePasskey).not.toHaveBeenCalled();
		expect(line(lock.el)).toBeUndefined();
		Object.defineProperty(navigator, 'userAgent', {
			value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/604.1',
			configurable: true,
		});
		const phone = make();
		await settle();
		phone.render();
		expect(phone.api.phonePasskey).not.toHaveBeenCalled();
		expect(line(phone.el)).toBeUndefined();
	});
});
