import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { JOIN_POLL_MS } from './add-another';
import { JoinPage, askerWords, shortName } from './join-page';
import { ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { Viewport } from '../kit/viewport';
import { LockPage } from '../pages/lock-page';

import type { JoinPublic } from '@saha-textile/release-console-contracts';

const TOKEN = 't'.repeat(43);
const DEVICE = 'n'.repeat(22);
const visit = (over: Partial<JoinPublic> = {}): JoinPublic => ({
	code: 'K7Q-2MX',
	askedBy: 'MacBook Pro · Safari, in the Dock',
	state: 'opened',
	expiresAt: new Date(Date.now() + 290_000).toISOString(),
	session: null,
	device: null,
	...over,
});
const TICKET = {
	ticket: 'a'.repeat(20),
	options: {
		challenge: 'AQ',
		rp: { id: 'localhost', name: 'Release Console' },
		user: { id: 'AQ', name: 'owner · iPhone', displayName: 'Release Console · iPhone' },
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

/** The page's members these tests use (protected on the component). */
interface Page {
	pin: { set(v: string): void };
	busy: { set(v: boolean): void };
	message: () => string;
	follow(): Promise<void>;
}

function make(
	opts: {
		token?: string | null;
		account?: string;
		platform?: boolean;
		phone?: boolean;
		api?: Record<string, unknown>;
	} = {},
) {
	vi.stubGlobal('PublicKeyCredential', {
		isUserVerifyingPlatformAuthenticatorAvailable: async () => opts.platform ?? true,
	});
	const calls: Record<string, ReturnType<typeof vi.fn>> = {
		lockStatus: vi.fn(async () => ({ unlocked: false, pinSet: true, passwordSet: false, preferred: 'pin' })),
		joinVisit: vi.fn(async () => visit()),
		joinOptions: vi.fn(async () => TICKET),
		joinByCode: vi.fn(async () => ({ token: TOKEN, kind: 'device' })),
		joinMade: vi.fn(async () => visit({ state: 'made' })),
		...opts.api,
	};
	const router = { navigateByUrl: vi.fn(async () => true) };
	const token = opts.token === undefined ? TOKEN : opts.token;
	const link = { ...(token ? { t: token } : {}), ...(opts.account ? { a: opts.account } : {}) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: calls },
			{ provide: Router, useValue: router },
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { queryParamMap: convertToParamMap(link) } },
			},
		],
	});
	// The lock screen behind is drawn by its own tests.
	TestBed.overrideComponent(LockPage, { set: { imports: [], template: '' } });
	TestBed.inject(Viewport).phone.set(!!opts.phone);
	const f = TestBed.createComponent(JoinPage);
	f.detectChanges();
	const render = () => {
		f.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	const el = f.nativeElement as HTMLElement;
	const submit = () => (el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
	return { f, c: f.componentInstance as unknown as Page, api: calls, el, router, render, submit };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const button = (el: HTMLElement, words: string) =>
	[...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === words);

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	Object.defineProperty(navigator, 'credentials', {
		value: { create: vi.fn(async () => MADE) },
		configurable: true,
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	localStorage.clear();
});

describe('Join the console (devices brief 2 · A-P1)', () => {
	it('names the asking device by its first words', () => {
		expect(shortName('MacBook Pro · Safari, in the Dock')).toBe('MacBook Pro');
		expect(shortName('Mac')).toBe('Mac');
		expect(askerWords('MacBook Pro · Safari, in the Dock')).toEqual({
			lead: 'MacBook Pro · Safari, in the Dock',
			onThe: 'MacBook Pro',
			step: 'MacBook Pro',
			mid: 'MacBook Pro',
		});
		expect(askerWords(null)).toEqual({
			lead: 'A signed-in device',
			onThe: 'signed-in device',
			step: 'The signed-in device',
			mid: 'the signed-in device',
		});
	});

	it('opens the link over the lock screen, makes its passkey, waits, and opens the console once approved', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const joinVisit = vi
			.fn()
			.mockResolvedValueOnce(visit())
			.mockResolvedValueOnce(visit({ state: 'made' }))
			.mockResolvedValue(visit({ state: 'approved', session: 's'.repeat(64), device: DEVICE }));
		const t = make({ phone: true, api: { joinVisit } });
		await settle();
		t.render();
		expect(t.api['joinVisit']).toHaveBeenCalledWith(TOKEN);
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Join the console');
		expect(t.el.textContent).toContain('MacBook Pro · Safari, in the Dock asked to add this device.');
		expect(t.el.querySelector('.xkv dd')?.textContent).toBe('K7Q-2MX · the same as on the MacBook Pro');
		expect(t.el.textContent).toContain('Make its passkey here');
		expect(t.el.querySelector('.pinbox')).toBeNull();
		const name = t.el.querySelector('#rc-join-name') as HTMLInputElement;
		expect(t.api['joinOptions']).toHaveBeenCalledWith(TOKEN, name.value);
		name.value = 'My iPhone';
		name.dispatchEvent(new Event('input'));
		t.render();
		t.submit();
		await vi.waitFor(() =>
			expect(t.api['joinMade']).toHaveBeenCalledWith(
				TOKEN,
				expect.objectContaining({
					name: 'My iPhone',
					proof: expect.stringMatching(/passkey$/),
					pin: null,
					passkey: expect.objectContaining({ ticket: TICKET.ticket }),
				}),
			),
		);
		t.render();
		expect(t.el.textContent).toContain('Its passkey is made');
		expect(t.el.textContent).toContain('Keep this page open: the console opens here once MacBook Pro approves it');
		// Still made: it keeps waiting; then approved, it is signed in and opens Devices and alerts.
		await vi.advanceTimersByTimeAsync(JOIN_POLL_MS);
		expect(t.router.navigateByUrl).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(JOIN_POLL_MS);
		await vi.waitFor(() => expect(t.router.navigateByUrl).toHaveBeenCalledWith('/console/devices'));
		expect(TestBed.inject(ConsoleSession).token()).toBe('s'.repeat(64));
		expect(JSON.parse(localStorage.getItem('release-console-device') as string)).toMatchObject({
			id: DEVICE,
			passkey: true,
		});
		t.f.destroy();
	});

	it('joins with the console PIN on a device that offers websites no face or finger, and hears a refusal', async () => {
		const joinVisit = vi
			.fn()
			.mockResolvedValueOnce(visit({ askedBy: null }))
			.mockResolvedValue(visit({ askedBy: null, state: 'refused' }));
		const joinMade = vi.fn(async () => visit({ askedBy: null, state: 'made' }));
		const t = make({ platform: false, api: { joinVisit, joinMade } });
		await settle();
		t.render();
		// Asked from a device that is not listed (signed in with the PIN only).
		expect(t.el.textContent).toContain('A signed-in device asked to add this device.');
		expect(t.el.querySelector('.xkv dd')?.textContent).toBe('K7Q-2MX · the same as on the signed-in device');
		expect(t.el.textContent).toContain('The signed-in device approves it');
		expect(t.el.textContent).toContain('give the console PIN: this device offers websites no face or finger');
		expect(t.el.querySelector('.pinbox')).not.toBeNull();
		expect(button(t.el, 'Join · PIN')?.disabled).toBe(true);
		t.c.pin.set('482913');
		t.render();
		expect(button(t.el, 'Join · PIN')?.disabled).toBe(false);
		t.submit();
		await vi.waitFor(() =>
			expect(t.api['joinMade']).toHaveBeenCalledWith(
				TOKEN,
				expect.objectContaining({ passkey: null, pin: '482913', proof: expect.stringMatching(/Console PIN/) }),
			),
		);
		expect(t.api['joinOptions']).not.toHaveBeenCalled();
		t.render();
		expect(t.el.textContent).toContain('The console PIN is checked');
		expect(t.el.textContent).toContain('once the signed-in device approves it');
		await t.c.follow();
		t.render();
		expect(t.el.querySelector('[role="status"]')?.textContent?.trim()).toBe(
			'The device that asked refused this one.',
		);
		button(t.el, 'Back to the lock screen')?.click();
		expect(t.router.navigateByUrl).toHaveBeenCalledWith('/lock');
	});

	it('takes a typed code on a device without a camera, and says why a code was refused', async () => {
		const joinByCode = vi
			.fn()
			.mockRejectedValueOnce(new Error('No request has this code. Check it on the device that asked.'))
			.mockResolvedValue({ token: TOKEN, kind: 'device' });
		const t = make({ token: null, api: { joinByCode } });
		await t.c.follow();
		t.render();
		expect(t.el.textContent).toContain(
			'Type the code you were sent, or the one on the device that asked to add this one.',
		);
		expect(button(t.el, 'Continue')?.disabled).toBe(true);
		button(t.el, 'Cancel')?.click();
		expect(t.router.navigateByUrl).toHaveBeenCalledWith('/lock');
		const code = t.el.querySelector('#rc-join-code') as HTMLInputElement;
		code.value = 'k7q 2mx';
		code.dispatchEvent(new Event('input'));
		t.render();
		expect(button(t.el, 'Continue')?.disabled).toBe(false);
		t.submit();
		await vi.waitFor(() => expect(t.c.message()).toMatch(/No request has this code/));
		t.render();
		expect(t.el.querySelector('.err')?.textContent).toMatch(/No request has this code/);
		t.submit();
		await vi.waitFor(() => expect(t.api['joinVisit']).toHaveBeenCalledWith(TOKEN));
		expect(joinByCode).toHaveBeenLastCalledWith('k7q 2mx');
		t.render();
		expect(t.el.querySelector('#rc-join-name')).not.toBeNull();
		button(t.el, 'Cancel')?.click();
		expect(t.router.navigateByUrl).toHaveBeenCalledWith('/lock');
	});

	it('opens a person’s own code, from its link or typed, and goes to the sign-in when it is left', async () => {
		const accountInvite = vi.fn(async () => ({
			person: { id: 'rohan-rohan-rohan-rohan', name: 'Rohan Sen', photo: null },
			login: 'rohan',
			kind: 'join',
			expiresAt: new Date(Date.now() + 290_000).toISOString(),
		}));
		const link = make({ token: null, account: 'a'.repeat(43), api: { accountInvite } });
		await vi.waitFor(() => {
			link.render();
			expect(link.el.textContent).toContain('Rohan Sen');
		});
		expect(accountInvite).toHaveBeenCalledWith('a'.repeat(43));
		button(link.el, 'Cancel')?.click();
		expect(link.router.navigateByUrl).toHaveBeenCalledWith('/lock');
		const typed = make({
			token: null,
			api: { accountInvite, joinByCode: vi.fn(async () => ({ token: 'b'.repeat(43), kind: 'account' })) },
		});
		const code = typed.el.querySelector('#rc-join-code') as HTMLInputElement;
		code.value = 'K7Q-2MX';
		code.dispatchEvent(new Event('input'));
		typed.render();
		typed.submit();
		await vi.waitFor(() => expect(accountInvite).toHaveBeenCalledWith('b'.repeat(43)));
	});

	it('says when the link is dead, the passkey request never came, or the passkey was cancelled', async () => {
		const dead = make({
			api: {
				joinVisit: vi.fn(async () =>
					Promise.reject(new Error('This link has been used or has ended. Ask for a new code.')),
				),
			},
		});
		await settle();
		dead.render();
		expect(dead.el.querySelector('[role="status"]')?.textContent?.trim()).toBe(
			'This link has been used or has ended. Ask for a new code.',
		);
		const noTicket = make({ api: { joinOptions: vi.fn(async () => Promise.reject(new Error('down'))) } });
		await settle();
		noTicket.submit();
		await vi.waitFor(() =>
			expect(noTicket.c.message()).toBe('The passkey request did not come. Open the link again.'),
		);
		Object.defineProperty(navigator, 'credentials', {
			value: { create: vi.fn(async () => Promise.reject(new DOMException('no', 'NotAllowedError'))) },
			configurable: true,
		});
		const cancelled = make();
		await settle();
		cancelled.submit();
		await vi.waitFor(() => expect(cancelled.c.message()).toMatch(/cancelled or timed out/));
		expect(cancelled.api['joinMade']).not.toHaveBeenCalled();
	});

	it('clears the PIN a refused join gave, waits while one is sent, and ends when the request ends or fails', async () => {
		let answer: (j: JoinPublic) => void = () => undefined;
		const joinMade = vi
			.fn()
			.mockRejectedValueOnce(new Error('Wrong PIN or password.'))
			.mockImplementation(() => new Promise<JoinPublic>((resolve) => (answer = resolve)));
		const joinVisit = vi
			.fn()
			.mockResolvedValueOnce(visit())
			.mockResolvedValueOnce(visit({ state: 'expired' }));
		const t = make({ platform: false, api: { joinMade, joinVisit } });
		await settle();
		t.c.pin.set('000000');
		t.submit();
		await vi.waitFor(() => expect(t.c.message()).toBe('Wrong PIN or password.'));
		t.render();
		expect(t.el.querySelector('.err')?.textContent).toBe('Wrong PIN or password.');
		t.c.pin.set('482913');
		t.submit();
		t.submit();
		t.render();
		expect(button(t.el, 'Waiting…')?.disabled).toBe(true);
		await vi.waitFor(() => expect(joinMade).toHaveBeenCalledTimes(2));
		answer(visit({ state: 'made' }));
		await settle();
		await t.c.follow();
		t.render();
		expect(t.el.querySelector('[role="status"]')?.textContent?.trim()).toBe(
			'This request has ended. Ask for a new code.',
		);
		const failing = make({
			platform: false,
			api: {
				joinVisit: vi
					.fn()
					.mockResolvedValueOnce(visit())
					.mockRejectedValue(new Error('This link has been used or has ended. Ask for a new code.')),
			},
		});
		await settle();
		failing.c.pin.set('482913');
		failing.submit();
		await vi.waitFor(() => expect(failing.api['joinMade']).toHaveBeenCalled());
		await settle();
		await failing.c.follow();
		failing.render();
		expect(failing.el.querySelector('[role="status"]')?.textContent?.trim()).toMatch(/used or has ended/);
	});
});
