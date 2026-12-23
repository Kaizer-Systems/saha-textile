import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PinBoxes } from './pin-boxes';
import { ApiError, ConsoleApi } from '../data/console-api';
import { ThisDevice } from '../devices/this-device';

const ID = 'd'.repeat(22);
const TICKET = {
	ticket: 't'.repeat(20),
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

/**
 * A change's dialog, as the console's dialogs hold the boxes: a form with a PIN field, and a main button that the
 * dialog keeps off until six digits are in (here `held` keeps it off for another reason).
 */
function make(word = 'Face ID', api: Record<string, unknown> = {}, inputs: Record<string, unknown> = {}) {
	localStorage.setItem('release-console-device', JSON.stringify({ id: ID, passkey: true, word }));
	const calls = {
		checkOptions: vi.fn(async () => TICKET),
		passkeyCheck: vi.fn(async () => '482913'),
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
	const host = { pin: signal(''), sent: signal(0), held: signal(false), boxes: () => fixture.componentInstance };
	form.addEventListener('submit', (e) => {
		e.preventDefault();
		host.sent.set(host.sent() + 1);
	});
	fixture.componentInstance.changed.subscribe((v) => {
		host.pin.set(v);
		button.disabled = v.length !== 6 || host.held();
	});
	fixture.detectChanges();
	const el = form;
	const render = () => {
		fixture.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	return { fixture, el, api: calls, host, render, button };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const auth = (el: HTMLElement) => el.querySelector('.xauth') as HTMLElement;

beforeEach(() => {
	localStorage.clear();
	Object.defineProperty(navigator, 'credentials', { value: { get: vi.fn(async () => SIGNED) }, configurable: true });
});
afterEach(() => {
	Reflect.deleteProperty(navigator, 'userActivation');
	localStorage.clear();
	document.body.innerHTML = '';
});

describe('the device check in a change’s dialog (D4, P10)', () => {
	it('is this device’s Face ID sheet: a tap checks it, fills the boxes and presses the main button', async () => {
		const { el, api, host, render } = make();
		expect(auth(el).textContent).toContain('Face ID');
		expect(el.querySelector('.pinbox')).toBeNull();
		expect((el.querySelector('label') as HTMLElement).hidden).toBe(true);
		expect(el.querySelector('svg path')?.getAttribute('d')).toMatch(/^M6 18V10/);
		auth(el).click();
		await vi.waitFor(() => expect(host.pin()).toBe('482913'));
		render();
		await vi.waitFor(() => expect(host.sent()).toBe(1));
		expect(api.checkOptions).toHaveBeenCalledWith(ID);
		expect(auth(el).textContent).toContain('Face ID · checked');
		// A checked sheet waits for the next try (after the change's own refusal clears it).
		auth(el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await settle();
		expect(api.passkeyCheck).toHaveBeenCalledTimes(1);
		host.boxes().clear();
		render();
		expect(auth(el).textContent?.trim()).toBe('Face ID');
	});

	it('draws a fingerprint for Touch ID, Windows Hello and the rest', () => {
		const { el } = make('Touch ID');
		expect(auth(el).textContent).toContain('Touch ID');
		expect(el.querySelector('svg path')?.getAttribute('d')).toMatch(/^M32 10/);
	});

	it('says why a check failed, asks again on the next tap, and offers the PIN instead', async () => {
		const get = vi.fn(async () => Promise.reject(new DOMException('no', 'NotAllowedError')));
		Object.defineProperty(navigator, 'credentials', { value: { get }, configurable: true });
		const { el, api, render } = make();
		auth(el).click();
		await settle();
		render();
		expect(el.querySelector('.err')?.textContent).toMatch(/cancelled or timed out/);
		expect(api.checkOptions).toHaveBeenCalledTimes(2);
		(el.querySelector('.t.c') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		render();
		expect(el.querySelector('.pinbox')).not.toBeNull();
		expect((el.querySelector('label') as HTMLElement).hidden).toBe(false);
		const viaClick = make();
		(viaClick.el.querySelector('.t.c') as HTMLElement).click();
		viaClick.render();
		expect(viaClick.el.querySelector('.pinbox')).not.toBeNull();
	});

	it('fetches a refused request again on the next tap, and words the console’s refusal', async () => {
		const checkOptions = vi
			.fn()
			.mockRejectedValueOnce(new ApiError('This device has no passkey. Use the console PIN.', 404))
			.mockRejectedValueOnce(new ApiError('Still no.', 404))
			.mockResolvedValue(TICKET);
		const { el, host, render } = make('Face ID', { checkOptions });
		await settle();
		auth(el).click();
		await settle();
		render();
		expect(el.querySelector('.err')?.textContent).toBe('Still no.');
		auth(el).click();
		await vi.waitFor(() => expect(host.pin()).toBe('482913'));
	});

	it('does nothing while the dialog is busy or a check is under way, and leaves a held button alone', async () => {
		let answer: (code: string) => void = () => undefined;
		const passkeyCheck = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
		const { el, host, render, fixture } = make('Face ID', { passkeyCheck });
		fixture.componentRef.setInput('disabled', true);
		render();
		auth(el).click();
		await settle();
		expect(passkeyCheck).not.toHaveBeenCalled();
		fixture.componentRef.setInput('disabled', false);
		host.held.set(true);
		render();
		auth(el).click();
		auth(el).click();
		await vi.waitFor(() => expect(passkeyCheck).toHaveBeenCalledTimes(1));
		answer('482913');
		await vi.waitFor(() => expect(host.pin()).toBe('482913'));
		render();
		await settle();
		expect(host.sent()).toBe(0);
		fixture.destroy();
	});

	it('starts at once when the tap that opened the dialog still counts', async () => {
		Object.defineProperty(navigator, 'userActivation', { value: { isActive: true }, configurable: true });
		const { host } = make();
		await vi.waitFor(() => expect(host.pin()).toBe('482913'));
	});

	it('stays six boxes on the lock screen, on a device without a passkey, and outside a form', async () => {
		const lock = make('Face ID', {}, { passkey: false });
		lock.render();
		expect(lock.el.querySelector('.pinbox')).not.toBeNull();
		localStorage.clear();
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: ConsoleApi, useValue: {} }] });
		expect(TestBed.inject(ThisDevice).hasPasskey()).toBe(false);
		const bare = TestBed.createComponent(PinBoxes);
		bare.detectChanges();
		expect((bare.nativeElement as HTMLElement).querySelector('.pinbox')).not.toBeNull();
		// A passkey sheet with no form around it fills the boxes and presses nothing.
		localStorage.setItem('release-console-device', JSON.stringify({ id: ID, passkey: true, word: 'Face ID' }));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{
					provide: ConsoleApi,
					useValue: { checkOptions: async () => TICKET, passkeyCheck: async () => '111111' },
				},
			],
		});
		const alone = TestBed.createComponent(PinBoxes);
		alone.detectChanges();
		const changed = vi.fn();
		alone.componentInstance.changed.subscribe(changed);
		await alone.componentInstance.ask();
		TestBed.inject(ApplicationRef).tick();
		expect(changed).toHaveBeenCalledWith('111111');
		expect(alone.componentInstance.value()).toBe('111111');
	});
});
