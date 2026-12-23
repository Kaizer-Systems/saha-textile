import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LockPage } from './lock-page';
import { ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { Viewport } from '../kit/viewport';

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
	lastSignIn: '2026-12-05T16:38:00.000Z',
};

/** The page's members these tests use (protected on the component). */
interface Page {
	passkeyHere: () => boolean;
	lastSignIn: () => string;
	message: () => string;
	busy: { set(v: boolean): void };
	pinChosen: () => boolean;
	hint: { data: () => unknown };
	usePin(): void;
	passkeySignIn(): Promise<void>;
	submit(e?: Event): Promise<void>;
	pin: { set(v: string): void };
}

function make(
	opts: { word?: string; hint?: object; phone?: boolean; template?: boolean; api?: Record<string, unknown> } = {},
) {
	localStorage.setItem(
		'release-console-device',
		JSON.stringify({ id: ID, passkey: true, word: opts.word ?? 'Touch ID' }),
	);
	const calls: Record<string, ReturnType<typeof vi.fn>> = {
		lockStatus: vi.fn(async () => ({
			unlocked: false,
			pinSet: true,
			passwordSet: false,
			preferred: 'pin',
			lockedUntil: null,
			triesLeft: 5,
		})),
		deviceHint: vi.fn(async () => opts.hint ?? HINT),
		signInOptions: vi.fn(async () => TICKET),
		passkeySignIn: vi.fn(async () => ({ session: 's'.repeat(40), device: ID })),
		unlock: vi.fn(async () => ({ session: 'p'.repeat(40) })),
		deviceSeen: vi.fn(async () => ({ ok: true })),
		...opts.api,
	};
	const api = new Proxy(calls, { get: (t, k: string) => (t[k] ??= vi.fn(async () => ({}))) });
	const router = { navigateByUrl: vi.fn(async () => true), navigate: vi.fn(async () => true), url: '/lock' };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
		],
	});
	if (!opts.template) TestBed.overrideComponent(LockPage, { set: { imports: [], template: '' } });
	TestBed.inject(Viewport).phone.set(!!opts.phone);
	const fixture = TestBed.createComponent(LockPage);
	fixture.detectChanges();
	const c = fixture.componentInstance as unknown as Page;
	return {
		c,
		api: calls,
		router,
		fixture,
		el: fixture.nativeElement as HTMLElement,
		session: TestBed.inject(ConsoleSession),
	};
}
const ready = async (t: ReturnType<typeof make>) => {
	await vi.waitFor(() => expect(t.c.passkeyHere()).toBe(true));
	t.fixture.detectChanges();
};

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	Object.defineProperty(navigator, 'credentials', { value: { get: vi.fn(async () => SIGNED) }, configurable: true });
});
afterEach(() => localStorage.clear());

describe('the lock screen with this device’s passkey (D4, round 1 d-lock and p-lock)', () => {
	it('draws "Sign in with Touch ID" over "or your PIN" on a desktop, and names the device and its last sign-in', async () => {
		const t = make({ template: true });
		await ready(t);
		const button = t.el.querySelector('button.btn.p') as HTMLButtonElement;
		expect(button.textContent?.trim()).toBe('Sign in with Touch ID');
		expect(t.el.querySelector('.lbl')?.textContent).toBe('or your PIN');
		expect(t.el.querySelector('.pinbox')).not.toBeNull();
		expect((t.el.querySelector('#pin-help') as HTMLElement).hidden).toBe(true);
		expect(t.el.textContent).toContain('Mac · Safari · last sign-in');
		button.click();
		await vi.waitFor(() => expect(t.router.navigateByUrl).toHaveBeenCalledWith('/'));
		expect(t.session.token()).toBe('s'.repeat(40));
	});

	it('draws the Face ID tile, "Unlock with Face ID" and "Use the PIN instead" on the phone', async () => {
		const t = make({ template: true, phone: true, word: 'Face ID' });
		await ready(t);
		expect(t.el.querySelector('button.btn.p')?.textContent?.trim()).toBe('Unlock with Face ID');
		expect(t.el.querySelector('svg path')?.getAttribute('d')).toMatch(/^M6 18V10/);
		expect(t.el.querySelector('.pinbox')).toBeNull();
		(t.el.querySelector('.t.c') as HTMLElement).click();
		t.fixture.detectChanges();
		expect(t.el.querySelector('.pinbox')).not.toBeNull();
		const touch = make({ template: true, phone: true });
		await ready(touch);
		expect(touch.el.querySelector('svg path')?.getAttribute('d')).toMatch(/^M32 10/);
		(touch.el.querySelector('.t.c') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		touch.fixture.detectChanges();
		expect(touch.c.pinChosen()).toBe(true);
	});

	it('says why the passkey did not sign in, on the phone too, and asks again', async () => {
		const get = vi.fn(async () => Promise.reject(new DOMException('no', 'NotAllowedError')));
		Object.defineProperty(navigator, 'credentials', { value: { get }, configurable: true });
		const t = make({ template: true, phone: true, word: 'Face ID' });
		await ready(t);
		(t.el.querySelector('button.btn.p') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(t.c.message()).toMatch(/cancelled or timed out/));
		t.fixture.detectChanges();
		expect(t.el.querySelector('[role="alert"]')?.textContent).toMatch(/cancelled/);
		expect(t.api['signInOptions']).toHaveBeenCalledTimes(2);
		expect(t.session.token()).toBeNull();
	});

	it('fetches a refused request again, waits while busy, and leaves the PIN as it was', async () => {
		const signInOptions = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(TICKET);
		const t = make({ api: { signInOptions } });
		await ready(t);
		await vi.waitFor(() => expect(signInOptions).toHaveBeenCalledTimes(1));
		t.c.busy.set(true);
		await t.c.passkeySignIn();
		expect(signInOptions).toHaveBeenCalledTimes(1);
		t.c.busy.set(false);
		await t.c.passkeySignIn();
		expect(t.session.token()).toBe('s'.repeat(40));
		t.c.usePin();
		expect(t.c.pinChosen()).toBe(true);
	});

	it('tells the console which device signed in with the PIN', async () => {
		const t = make({ hint: { ...HINT, passkey: false, lastSignIn: null } });
		await vi.waitFor(() => expect(t.c.hint.data()).toBeTruthy());
		expect(t.c.passkeyHere()).toBe(false);
		expect(t.c.lastSignIn()).toBe('');
		t.c.pin.set('482913');
		await t.c.submit();
		await vi.waitFor(() => expect(t.api['deviceSeen']).toHaveBeenCalledWith(ID, '482913'));
	});

	it('says "On this computer only" for a device it does not know', async () => {
		localStorage.clear();
		const t = make({
			template: true,
			hint: { passkey: false, name: null, proof: null, platform: null, lastSignIn: null },
		});
		localStorage.clear();
		await vi.waitFor(() => expect(t.c.hint.data()).toBeTruthy());
		t.fixture.detectChanges();
		expect(t.el.textContent).toContain('On this computer only.');
	});
});
