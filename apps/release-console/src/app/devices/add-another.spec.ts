import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AddAnotherDialog, JOIN_POLL_MS, leftWords, qrImage } from './add-another';
import { ConsoleApi } from '../data/console-api';
import { Viewport } from '../kit/viewport';

import type { JoinStarted, JoinView } from '@saha-textile/release-console-contracts';

const ID = 'j'.repeat(22);
const STARTED: JoinStarted = {
	id: ID,
	code: 'K7Q-2MX',
	url: `https://console.sahatextile.com/join?t=${'t'.repeat(43)}`,
	expiresAt: new Date(Date.now() + 292_000).toISOString(),
};
const view = (over: Partial<JoinView> = {}): JoinView => ({
	id: ID,
	code: 'K7Q-2MX',
	state: 'waiting',
	expiresAt: STARTED.expiresAt,
	openedAt: null,
	madeAt: null,
	device: null,
	...over,
});
const PHONE = { name: 'iPhone 16 Pro · installed app', proof: 'Face ID · passkey', platform: 'iphone' as const };

/** The dialog's members these tests use (protected on the component). */
interface Dialog {
	pin: { set(v: string): void };
	busy: { set(v: boolean): void };
	message: () => string;
	view: { set(v: JoinView | null): void };
	follow(): Promise<void>;
	approve(): Promise<void>;
	refuse(): Promise<void>;
	close(): void;
}

function make(opts: { phone?: boolean; passkey?: boolean; api?: Record<string, unknown> } = {}) {
	if (opts.passkey)
		localStorage.setItem(
			'release-console-device',
			JSON.stringify({ id: 'd'.repeat(22), passkey: true, word: 'Face ID' }),
		);
	const calls: Record<string, ReturnType<typeof vi.fn>> = {
		joinStart: vi.fn(async () => STARTED),
		joinView: vi.fn(async () => view()),
		joinApprove: vi.fn(async () => view({ state: 'approved' })),
		joinRefuse: vi.fn(async () => view({ state: 'refused' })),
		phonePasskey: vi.fn(async () => ({ available: false, name: null })),
		checkOptions: vi.fn(async () => new Promise(() => undefined)),
		...opts.api,
	};
	TestBed.resetTestingModule();
	const queries = new QueryClient();
	TestBed.configureTestingModule({
		providers: [provideTanStackQuery(queries), { provide: ConsoleApi, useValue: calls }],
	});
	TestBed.inject(Viewport).phone.set(!!opts.phone);
	const f = TestBed.createComponent(AddAnotherDialog);
	const closed = vi.fn();
	f.componentInstance.closed.subscribe(closed);
	f.detectChanges();
	const render = () => {
		f.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	return {
		f,
		c: f.componentInstance as unknown as Dialog,
		api: calls,
		el: f.nativeElement as HTMLElement,
		render,
		closed,
		queries,
	};
}
const button = (el: HTMLElement, words: string) =>
	[...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === words);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => localStorage.clear());
afterEach(() => {
	vi.useRealTimers();
	localStorage.clear();
});

describe('the QR code and the minutes left', () => {
	it('draws the link as a black-on-white SVG image, and words the time as m:ss', () => {
		const src = qrImage('https://console.sahatextile.com/join?t=abc');
		expect(src.startsWith('data:image/svg+xml;base64,')).toBe(true);
		expect(atob(src.split(',')[1] as string)).toMatch(/^<svg/);
		expect(leftWords(292_400)).toBe('4:52');
		expect(leftWords(300_400)).toBe('5:00');
		expect(leftWords(-3000)).toBe('0:00');
	});
});

describe('Add another device (devices brief 2 · A-D1, A-P2)', () => {
	it('shows the QR code, its code for a device without a camera, the minutes left, and Approve dimmed', async () => {
		let start: (s: JoinStarted) => void = () => undefined;
		const t = make({ api: { joinStart: vi.fn(() => new Promise<JoinStarted>((r) => (start = r))) } });
		expect(t.el.querySelector('[role="status"]')?.textContent?.trim()).toBe('Making a code…');
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Add another device');
		start(STARTED);
		await settle();
		t.render();
		const qr = t.el.querySelector('[role="img"]');
		expect(qr?.getAttribute('aria-label')).toBe(`QR code for ${STARTED.url}`);
		expect(qr?.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/);
		expect(t.el.textContent).toContain('open console.sahatextile.com/join and type K7Q-2MX');
		expect(t.el.textContent).toMatch(/once, for 5 minutes · 4:5\d left/);
		expect(t.el.textContent).toContain('Point the new device');
		expect(t.el.textContent).toContain('you approve it here with the PIN');
		expect(button(t.el, 'Approve · PIN')?.disabled).toBe(true);
	});

	it('words the phone’s sheet, and the passkey a device approves with', async () => {
		const t = make({ phone: true, passkey: true });
		await settle();
		t.render();
		expect(t.el.textContent).toContain('Scan this code with the new device');
		expect(t.el.textContent).toContain('you approve it here with Face ID');
		expect(button(t.el, 'Approve · Face ID')?.disabled).toBe(true);
	});

	it('says why no code came', async () => {
		const t = make({ api: { joinStart: vi.fn(async () => Promise.reject(new Error('Sign in again.'))) } });
		await settle();
		t.render();
		expect(t.el.querySelector('[role="status"]')?.textContent?.trim()).toBe('Sign in again.');
		// With no request, following, refusing and closing ask nothing.
		await t.c.follow();
		await t.c.refuse();
		t.c.close();
		expect(t.api['joinView']).not.toHaveBeenCalled();
		expect(t.api['joinRefuse']).not.toHaveBeenCalled();
		expect(t.closed).toHaveBeenCalledTimes(2);
	});

	it('follows the new device every second: opened, then ended with a new code offered', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const joinView = vi
			.fn()
			.mockRejectedValueOnce(new Error('down'))
			.mockResolvedValueOnce(view({ state: 'opened', openedAt: '2026-12-07T04:31:07.000Z' }))
			.mockResolvedValue(view({ state: 'expired', openedAt: '2026-12-07T04:31:07.000Z' }));
		const t = make({ api: { joinView } });
		await settle();
		await vi.advanceTimersByTimeAsync(JOIN_POLL_MS / 2);
		await vi.advanceTimersByTimeAsync(JOIN_POLL_MS / 2);
		t.render();
		expect(t.el.textContent).toContain('Opened on the new device');
		expect(t.el.querySelector('.step .xm')?.textContent).toMatch(/^\d\d:\d\d:\d\d$/);
		await vi.advanceTimersByTimeAsync(JOIN_POLL_MS / 2);
		t.render();
		expect(t.el.textContent).toContain('ended: ask for a new code');
		button(t.el, 'New code')?.click();
		await vi.waitFor(() => expect(t.api['joinStart']).toHaveBeenCalledTimes(2));
		t.f.destroy();
		t.f.destroy();
	});

	it('waits while it approves, and stops asking once the device is made', async () => {
		const t = make();
		await settle();
		t.c.busy.set(true);
		await t.c.follow();
		expect(t.api['joinView']).not.toHaveBeenCalled();
		t.c.busy.set(false);
		t.c.view.set(view({ state: 'made', device: PHONE }));
		await t.c.follow();
		expect(t.api['joinView']).not.toHaveBeenCalled();
	});
});

describe('Approve the new device (devices brief 2 · A-D2)', () => {
	const made = (device: JoinView['device'] = PHONE) =>
		view({ state: 'made', openedAt: '2026-12-07T04:31:07.000Z', madeAt: '2026-12-07T04:31:22.000Z', device });

	it('shows the new device and its code, approves it with the device check, and closes', async () => {
		const t = make({ api: { joinView: vi.fn(async () => made()) } });
		await settle();
		await t.c.follow();
		t.render();
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Approve the new device');
		expect(t.el.textContent).toContain('Its passkey is made: Face ID');
		expect([...t.el.querySelectorAll('.xkv dd')].map((d) => d.textContent?.trim())).toEqual([
			PHONE.name,
			PHONE.proof,
			'K7Q-2MX · the same on its screen',
		]);
		expect(button(t.el, 'Approve · PIN')?.disabled).toBe(true);
		// Fewer than six digits approve nothing.
		await t.c.approve();
		expect(t.api['joinApprove']).not.toHaveBeenCalled();
		const invalidate = vi.spyOn(t.queries, 'invalidateQueries');
		t.c.pin.set('482913');
		t.render();
		expect(button(t.el, 'Approve · PIN')?.disabled).toBe(false);
		await t.c.approve();
		expect(t.api['joinApprove']).toHaveBeenCalledWith(ID, '482913');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['devices'] });
		expect(t.closed).toHaveBeenCalledTimes(1);
	});

	it('says why an approval was refused, and refuses the device', async () => {
		const t = make({
			api: {
				// Made with the PIN; an answer without its opening time shows no time.
				joinView: vi.fn(async () => ({
					...made({ name: 'Linux desktop · Chrome', proof: 'Console PIN', platform: 'linux' }),
					openedAt: null,
				})),
				joinApprove: vi.fn(async () => Promise.reject(new Error('Wrong PIN or password.'))),
				joinRefuse: vi.fn(async () => Promise.reject(new Error('gone'))),
			},
		});
		await settle();
		await t.c.follow();
		t.render();
		expect(t.el.textContent).toContain('It has no passkey: it gave the console PIN');
		expect(t.el.querySelector('.step .xm')?.textContent).toBe('');
		t.c.pin.set('000000');
		t.c.busy.set(true);
		await t.c.approve();
		expect(t.api['joinApprove']).not.toHaveBeenCalled();
		t.c.busy.set(false);
		t.render();
		(t.el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
		await vi.waitFor(() => expect(t.c.message()).toBe('Wrong PIN or password.'));
		t.render();
		expect(t.el.querySelector('.err')?.textContent).toBe('Wrong PIN or password.');
		button(t.el, 'Refuse')?.click();
		await vi.waitFor(() => expect(t.closed).toHaveBeenCalledTimes(1));
		expect(t.api['joinRefuse']).toHaveBeenCalledWith(ID);
	});

	it('refuses a waiting device when the dialog closes, whatever the console answers', async () => {
		const t = make({ api: { joinRefuse: vi.fn(async () => Promise.reject(new Error('gone'))) } });
		await settle();
		t.render();
		button(t.el, 'Cancel')?.click();
		expect(t.api['joinRefuse']).toHaveBeenCalledWith(ID);
		expect(t.closed).toHaveBeenCalledTimes(1);
		await settle();
	});
});
