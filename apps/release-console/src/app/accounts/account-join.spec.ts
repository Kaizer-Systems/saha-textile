import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AccountJoin } from './account-join';
import { ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';

const TOKEN = 'a'.repeat(43);
const ROHAN = 'rohan-rohan-rohan-rohan';
const INVITE = {
	person: { id: ROHAN, name: 'Rohan Sen', photo: null },
	login: 'rohan',
	kind: 'join',
	expiresAt: '2026-12-25T09:05:00.000Z',
};
const TICKET = {
	ticket: 'c'.repeat(20),
	options: {
		challenge: 'AQ',
		rp: { id: 'localhost', name: 'Release Console' },
		user: { id: 'AQ', name: 'rohan', displayName: 'Rohan Sen' },
		pubKeyCredParams: [{ type: 'public-key' as const, alg: -7 }],
		timeout: 1,
		excludeCredentials: [],
		authenticatorSelection: { residentKey: 'preferred' as const, userVerification: 'required' as const },
		attestation: 'none' as const,
	},
};
const MADE = {
	id: 'AQ',
	rawId: new Uint8Array([1]).buffer,
	type: 'public-key',
	response: {
		clientDataJSON: new Uint8Array([123, 125]).buffer,
		attestationObject: new Uint8Array([3]).buffer,
		getTransports: () => ['internal'],
	},
};

function make(more: Record<string, unknown> = {}, platform = true) {
	vi.stubGlobal('PublicKeyCredential', { isUserVerifyingPlatformAuthenticatorAvailable: async () => platform });
	const api = {
		accountInvite: vi.fn(async () => INVITE),
		joinAccount: vi.fn(async () => ({ session: 'session-1', account: ROHAN, named: true })),
		addDeviceOptions: vi.fn(async () => TICKET),
		addDevice: vi.fn(async () => ({ id: 'd'.repeat(22), passkey: true })),
		...more,
	};
	const router = { navigateByUrl: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
		],
	});
	const fixture = TestBed.createComponent(AccountJoin);
	fixture.componentRef.setInput('token', TOKEN);
	const closed = vi.fn();
	fixture.componentInstance.closed.subscribe(closed);
	const el = fixture.nativeElement as HTMLElement;
	const text = () => (el.textContent as string).replace(/\s+/g, ' ');
	const button = (words: string) =>
		[...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === words) as HTMLButtonElement;
	const until = (words: string) =>
		vi.waitFor(() => {
			fixture.detectChanges();
			expect(text()).toContain(words);
		});
	const send = () => {
		(el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
		fixture.detectChanges();
	};
	return {
		api,
		router,
		el,
		fixture,
		closed,
		text,
		button,
		until,
		send,
		pin: (digits: string) => {
			const box = el.querySelector('.pinbox input') as HTMLInputElement;
			box.value = digits;
			box.dispatchEvent(new Event('input'));
			fixture.detectChanges();
		},
		session: TestBed.inject(ConsoleSession),
	};
}
/** Rohan's PIN, chosen and typed again. */
async function chosen(t: ReturnType<typeof make>) {
	await t.until('Choose your 6-digit PIN');
	t.pin('135791');
	await t.until('The same 6 digits again');
	t.pin('135791');
}

beforeEach(() => {
	Object.defineProperty(navigator, 'credentials', { value: { create: vi.fn(async () => MADE) }, configurable: true });
});
afterEach(() => {
	vi.unstubAllGlobals();
	sessionStorage.clear();
	localStorage.clear();
});

describe('the page a person’s joining code opens', () => {
	it('lets them choose a PIN, typed twice, signs them in and offers this device’s passkey', async () => {
		const t = make();
		t.fixture.detectChanges();
		expect(t.text()).toContain('Opening the code…');
		await t.until('Rohan Sen');
		expect(t.text()).toContain('You sign in with your email or login ID and this PIN.');
		// The button is off until six digits are there, and Enter sends nothing.
		expect(t.button('Continue').disabled).toBe(true);
		t.send();
		t.pin('135791');
		await t.until('The same 6 digits again');
		expect(t.button('Join')).toBeTruthy();
		t.pin('135792');
		await t.until('The two PINs differ. Start again.');
		await chosen(t);
		await t.until('You are in.');
		expect(t.api.joinAccount).toHaveBeenCalledWith(TOKEN, '135791');
		expect(t.session.token()).toBe('session-1');
		expect(t.session.person()).toEqual({ id: ROHAN, typed: 'rohan' });
		expect(t.session.lastId()).toBe('rohan');
		// The passkey was cancelled once: said, and asked for again.
		vi.mocked(navigator.credentials.create).mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
		t.send();
		expect(t.button('Waiting…').disabled).toBe(true);
		t.send();
		await t.until('cancelled or timed out');
		t.send();
		await vi.waitFor(() => expect(t.router.navigateByUrl).toHaveBeenCalledWith('/'));
		expect(t.api.addDevice).toHaveBeenCalledWith(expect.objectContaining({ pin: '135791' }));
	});

	it('opens the console without a passkey: not now, none on this device, or its request did not come', async () => {
		const later = make();
		await chosen(later);
		await later.until('You are in.');
		later.button('Not now').click();
		expect(later.router.navigateByUrl).toHaveBeenCalledWith('/');
		const none = make({}, false);
		await chosen(none);
		await vi.waitFor(() => expect(none.router.navigateByUrl).toHaveBeenCalledWith('/'));
		expect(none.api.addDeviceOptions).not.toHaveBeenCalled();
		const refused = make({ addDeviceOptions: vi.fn(async () => Promise.reject(new Error('down'))) });
		await chosen(refused);
		await vi.waitFor(() => expect(refused.router.navigateByUrl).toHaveBeenCalledWith('/'));
	});

	it('gives a forgotten PIN again without asking for a passkey', async () => {
		const t = make({ accountInvite: vi.fn(async () => ({ ...INVITE, kind: 'reset' })) });
		await t.until('Your old PIN stops working');
		await chosen(t);
		await vi.waitFor(() => expect(t.router.navigateByUrl).toHaveBeenCalledWith('/'));
		expect(t.api.addDeviceOptions).not.toHaveBeenCalled();
	});

	it('leaves the console’s first account, still without a name, to the sign-in', async () => {
		const person = { id: ROHAN, name: '', photo: null };
		const t = make({
			accountInvite: vi.fn(async () => ({ ...INVITE, person, login: '', kind: 'reset' })),
			joinAccount: vi.fn(async () => ({ session: 'session-2', account: ROHAN, named: false })),
		});
		await chosen(t);
		await vi.waitFor(() => expect(t.closed).toHaveBeenCalled());
		expect(t.session.nameless()).toEqual({ session: 'session-2', account: ROHAN });
		expect(t.session.token()).toBeNull();
	});

	it('says when the code is over, and when the PIN was refused', async () => {
		const words = 'This link has been used or has ended. Ask for a new code.';
		const over = make({ accountInvite: vi.fn(async () => Promise.reject(new Error(words))) });
		await over.until(words);
		over.button('Go to the sign-in').click();
		expect(over.closed).toHaveBeenCalled();
		const t = make({ joinAccount: vi.fn(async () => Promise.reject(new Error(words))) });
		await chosen(t);
		await t.until(words);
		expect(t.text()).toContain('Choose your 6-digit PIN');
		t.button('Cancel').click();
		expect(t.closed).toHaveBeenCalled();
	});
});
