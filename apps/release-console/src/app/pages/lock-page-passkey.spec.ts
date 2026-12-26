import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LockPage } from './lock-page';
import { ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { Viewport } from '../kit/viewport';

const ASHA = 'asha-asha-asha-asha';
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
const HINT = {
	passkey: true,
	name: 'Mac · Safari',
	proof: 'Touch ID · passkey',
	platform: 'mac',
	lastSignIn: '2026-12-05T16:38:00.000Z' as string | null,
	account: ASHA,
};
const VIEW = {
	account: { id: ASHA, name: 'Asha Roy', photo: null },
	pinSet: true,
	passwordSet: false,
	preferred: 'pin',
	lockedUntil: null,
	triesLeft: 5,
};
const SESSION = 's'.repeat(40);

interface Made {
	word?: string;
	hint?: Partial<Record<keyof typeof HINT, unknown>>;
	size?: 'phone' | 'tablet';
	status?: object;
	api?: Record<string, unknown>;
}

/** The sign-in as a listed device draws it. */
function make({ word = 'Touch ID', hint = {}, size, status = {}, api: more = {} }: Made = {}) {
	localStorage.setItem('release-console-device', JSON.stringify({ id: ID, passkey: true, word }));
	const api = {
		lockStatus: vi.fn(async () => ({
			...VIEW,
			unlocked: false,
			named: true,
			account: null,
			...status,
		})),
		deviceHint: vi.fn(async () => ({ ...HINT, ...hint })),
		findAccount: vi.fn(async () => VIEW),
		signInView: vi.fn(async () => VIEW),
		signInOptions: vi.fn(async () => TICKET),
		passkeySignIn: vi.fn(async () => ({ session: SESSION, account: ASHA, named: true, device: ID })),
		unlock: vi.fn(async () => ({ session: 'p'.repeat(40), account: ASHA, named: true })),
		deviceSeen: vi.fn(async () => ({ ok: true })),
		...more,
	};
	const router = { navigateByUrl: vi.fn(async () => true), url: '/lock' };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
		],
	});
	TestBed.inject(Viewport).phone.set(!!size);
	TestBed.inject(Viewport).tablet.set(size === 'tablet');
	const fixture = TestBed.createComponent(LockPage);
	const el = fixture.nativeElement as HTMLElement;
	document.body.append(el);
	const until = <T>(what: () => T) =>
		vi.waitFor(async () => {
			fixture.detectChanges();
			await Promise.resolve();
			const got = what();
			expect(got).toBeTruthy();
			return got as NonNullable<T>;
		});
	return {
		api,
		router,
		el,
		fixture,
		until,
		main: () => el.querySelector<HTMLButtonElement>('button.btn.p'),
		box: () => el.querySelector<HTMLInputElement>('input[aria-label="Email or login ID"]'),
		pins: () => [...el.querySelectorAll<HTMLInputElement>('.pinbox input')],
		text: () => (el.textContent as string).replace(/\s+/g, ' '),
		alert: () => el.querySelector('[role="alert"]')?.textContent?.trim(),
		session: TestBed.inject(ConsoleSession),
	};
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	Object.defineProperty(navigator, 'credentials', { value: { get: vi.fn(async () => SIGNED) }, configurable: true });
});
afterEach(() => {
	TestBed.resetTestingModule();
	document.body.replaceChildren();
	localStorage.clear();
});

describe('the sign-in on a device with its own passkey', () => {
	it('draws "Sign in with Touch ID" over the email or login ID, on a computer and a tablet', async () => {
		for (const size of [undefined, 'tablet'] as const) {
			const t = make({ size });
			await t.until(t.box);
			expect(t.main()?.textContent?.trim()).toBe('Sign in with Touch ID');
			expect(t.el.querySelector('.lbl')?.textContent).toBe('or your email or login ID');
			expect(t.el.querySelector('button[type="submit"]')?.className).toBe('btn');
			await vi.waitFor(() => expect(document.activeElement).toBe(t.box()));
			expect(t.text()).toContain('Mac · Safari · last sign-in');
			t.main()?.click();
			t.fixture.detectChanges();
			expect(t.main()?.textContent?.trim()).toBe('Checking…');
			await vi.waitFor(() => expect(t.router.navigateByUrl).toHaveBeenCalledWith('/'));
			expect(t.session.token()).toBe(SESSION);
			// The passkey says whose it is: nothing was typed.
			expect(t.session.person()).toEqual({ id: ASHA, typed: '' });
			expect(t.session.lastId()).toBe('');
			sessionStorage.clear();
		}
	});

	it('draws the Face ID tile on the phone, with the email or login ID instead', async () => {
		const t = make({ size: 'phone', word: 'Face ID' });
		await t.until(t.main);
		expect(t.main()?.textContent?.trim()).toBe('Unlock with Face ID');
		expect(t.el.querySelector('svg path')?.getAttribute('d')).toMatch(/^M6 18V10/);
		expect(t.box()).toBeNull();
		// Enter on that step has nothing to send.
		(t.el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
		expect(t.api.findAccount).not.toHaveBeenCalled();
		(t.el.querySelector('.t.c') as HTMLElement).click();
		await t.until(t.box);
		expect(t.main()?.textContent?.trim()).toBe('Continue');
		const touch = make({ size: 'phone' });
		await touch.until(touch.main);
		expect(touch.el.querySelector('svg path')?.getAttribute('d')).toMatch(/^M32 10/);
		(touch.el.querySelector('.t.c') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await touch.until(touch.box);
	});

	it('opens a session that ended with the picture, the passkey first and the PIN under it', async () => {
		sessionStorage.setItem('release-console-person', JSON.stringify({ id: ASHA, typed: 'asha' }));
		const t = make();
		await t.until(() => t.pins().length === 6);
		expect(t.text()).toContain('Asha Roy');
		expect(t.main()?.textContent?.trim()).toBe('Sign in with Touch ID');
		expect(t.el.querySelector('.lbl')?.textContent).toBe('or your PIN');
		expect((t.el.querySelector('#pin-help') as HTMLElement).hidden).toBe(true);
		await vi.waitFor(() => expect(document.activeElement).toBe(t.pins()[0]));
		// The phone keeps its keyboard down: Face ID is one tap away.
		const phone = make({ size: 'phone', word: 'Face ID' });
		await phone.until(() => phone.pins().length === 6);
		await Promise.resolve();
		expect(document.activeElement).toBe(document.body);
		// Someone else's session on this device: only the PIN, as the passkey is not theirs.
		const other = make({ hint: { account: 'rohan-rohan-rohan-rohan' } });
		await other.until(() => other.pins().length === 6);
		expect(other.main()).toBeNull();
	});

	it('says why the passkey did not sign in, reads the tries again and asks again', async () => {
		const get = vi.fn(async () => Promise.reject(new DOMException('no', 'NotAllowedError')));
		Object.defineProperty(navigator, 'credentials', { value: { get }, configurable: true });
		const t = make({ size: 'phone', word: 'Face ID', status: { named: false } });
		await t.until(t.main);
		t.main()?.click();
		await t.until(() => /cancelled or timed out/.test(t.alert() ?? ''));
		await vi.waitFor(() => expect(t.api.signInOptions).toHaveBeenCalledTimes(2));
		expect(t.session.token()).toBeNull();
	});

	it('fetches a refused request again, and asks the passkey once however often its button is pressed', async () => {
		const signInOptions = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(TICKET);
		const t = make({ api: { signInOptions } });
		await t.until(t.main);
		await vi.waitFor(() => expect(signInOptions).toHaveBeenCalledTimes(1));
		await Promise.resolve();
		const page = t.fixture.componentInstance as unknown as { passkeySignIn(): Promise<void> };
		await Promise.all([page.passkeySignIn(), page.passkeySignIn()]);
		expect(signInOptions).toHaveBeenCalledTimes(2);
		expect(t.api.passkeySignIn).toHaveBeenCalledTimes(1);
		expect(t.session.token()).toBe(SESSION);
	});

	it('tells the console which device signed in with the PIN or the password', async () => {
		for (const passwordSet of [false, true]) {
			sessionStorage.setItem('release-console-person', JSON.stringify({ id: ASHA, typed: 'asha' }));
			const view = { ...VIEW, passwordSet, preferred: passwordSet ? 'password' : 'pin' };
			const t = make({
				hint: { passkey: false, lastSignIn: null },
				api: { signInView: vi.fn(async () => view) },
			});
			const box = () => t.el.querySelector<HTMLInputElement>('input[type="password"]');
			const input = (await t.until(box)) as HTMLInputElement;
			expect(t.text()).toContain('Mac · Safari');
			expect(t.text()).not.toContain('last sign-in');
			input.value = passwordSet ? 'correct horse battery' : '482913';
			input.dispatchEvent(new Event('input'));
			t.fixture.detectChanges();
			if (passwordSet) t.main()?.click();
			await vi.waitFor(() =>
				expect(t.api.deviceSeen).toHaveBeenCalledWith(ID, passwordSet ? 'correct horse battery' : '482913'),
			);
			sessionStorage.clear();
		}
	});

	it('draws nothing until the console has said what it knows of this device', async () => {
		let answer!: (v: typeof HINT) => void;
		const t = make({ api: { deviceHint: vi.fn(() => new Promise((done) => (answer = done))) } });
		await vi.waitFor(() => expect(t.api.lockStatus).toHaveBeenCalledTimes(2));
		await new Promise((done) => setTimeout(done, 0));
		t.fixture.detectChanges();
		expect(t.box()).toBeNull();
		answer(HINT);
		await t.until(t.main);
	});

	it('says "On this computer only" for a device it does not know', async () => {
		const t = make({ hint: { passkey: false, name: null, proof: null, platform: null, lastSignIn: null } });
		await t.until(t.box);
		expect(t.text()).toContain('On this computer only.');
	});
});
