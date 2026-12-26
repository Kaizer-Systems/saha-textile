import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	DevicesPage,
	ZERO_TRUST_URL,
	lastUsed,
	nextMode,
	pushModeText,
	pushWords,
	pushedLines,
	quietWords,
	timeZones,
} from './devices-page';
import { ConsoleApi } from '../data/console-api';
import { type KitBlock } from '../kit/blocks';
import { Viewport } from '../kit/viewport';

import type { Device, DevicesView } from '@saha-textile/release-console-contracts';

const ID = 'i'.repeat(22);
const NOW = new Date('2026-12-06T10:05:00+05:30');
const device = (over: Partial<Device> = {}): Device => ({
	id: ID,
	name: 'iPhone 16 Pro · installed app',
	proof: 'Face ID · passkey',
	platform: 'iphone',
	passkey: true,
	push: { on: true, mode: 'all' },
	createdAt: '2026-12-01T10:00:00.000Z',
	lastUsedAt: new Date('2026-12-06T10:00:00+05:30').toISOString(),
	lastWhat: 'acknowledged A-1042',
	current: true,
	...over,
});
const DEVICES = [
	device(),
	device({
		id: 'm'.repeat(22),
		name: 'MacBook Pro · Safari, in the Dock',
		proof: 'Touch ID · passkey',
		current: false,
		lastWhat: null,
	}),
	device({ id: 'w'.repeat(22), name: 'Windows PC · Edge app', push: { on: true, mode: 'critical' }, current: false }),
	device({
		id: 'u'.repeat(22),
		name: 'Ubuntu desktop · Chrome',
		proof: 'Console PIN (no fingerprint offered to websites)',
		passkey: false,
		push: { on: false, mode: 'all' },
		current: false,
	}),
];
/** What the API lists as pushed (its push kinds); a level with none is left out. */
const PUSHED: DevicesView['push']['pushed'] = [
	{ level: 'critical', items: ['container down or restarting in a loop', 'deploy failed'] },
	{ level: 'warning', items: ['memory over 90%'] },
	{ level: 'info', items: [] },
];
const view = (devices = DEVICES, push: Partial<DevicesView['push']> = {}): DevicesView => ({
	devices,
	push: {
		available: true,
		publicKey: 'B'.repeat(87),
		quiet: { from: '23:00', to: '07:00', timeZone: 'Asia/Kolkata' },
		showNames: false,
		pushed: PUSHED,
		...push,
	},
});

/** The page's members these tests use (protected on the component). */
interface Page {
	view: { data: () => DevicesView | undefined };
	phoneBlocks: () => KitBlock[];
	note: () => string;
	testWords: () => string;
	adding: { set(v: boolean): void; (): boolean };
	removing: { set(d: Device | null): void; (): Device | null };
	wording: { set(v: boolean | null): void; (): boolean | null };
	pushing: { set(v: { device: Device; mode: string } | null): void; (): { device: Device; mode: string } | null };
	setPushMode(d: Device, mode: string): Promise<void>;
	name: { set(v: string): void; (): string };
	pin: { set(v: string): void };
	message: () => string;
	addWith: () => string;
	openAdd(): void;
	add(): Promise<void>;
	remove(d: Device): Promise<void>;
	setWording(on: boolean): Promise<void>;
	pushTap(d: Device): Promise<void>;
	test(): Promise<void>;
	place: unknown;
	another: { set(v: boolean): void; (): boolean };
	quietOpen: { set(v: boolean): void; (): boolean };
	quietOff: () => boolean;
	quietButtons: () => { t: string; off?: boolean }[];
	saveQuiet(): Promise<void>;
	openQuiet(): void;
}

function draw(opts: { phone?: boolean; data?: DevicesView; api?: Record<string, unknown> } = {}) {
	const calls: Record<string, ReturnType<typeof vi.fn>> = {
		devices: vi.fn(async () => opts.data ?? view()),
		addDeviceOptions: vi.fn(async () => null),
		addDevice: vi.fn(async () => device({ id: 'n'.repeat(22) })),
		removeDevice: vi.fn(async () => ({ ok: true })),
		pushWording: vi.fn(async () => ({ ok: true })),
		pushSubscribe: vi.fn(async () => ({ ok: true })),
		pushMode: vi.fn(async () => ({ ok: true })),
		pushTest: vi.fn(async () => 2),
		...opts.api,
	};
	const api = new Proxy(calls, { get: (t, k: string) => (t[k] ??= vi.fn(async () => ({}))) });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true), url: '/console/devices' } },
		],
	});
	TestBed.inject(Viewport).phone.set(!!opts.phone);
	const f = TestBed.createComponent(DevicesPage);
	f.detectChanges();
	const render = () => {
		f.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	return { f, c: f.componentInstance as unknown as Page, api: calls, el: f.nativeElement as HTMLElement, render };
}
const loaded = async (t: ReturnType<typeof draw>) => {
	await vi.waitFor(() => expect(t.c.view.data()).toBeTruthy());
	t.render();
};

beforeEach(() => {
	localStorage.clear();
});
afterEach(() => {
	vi.useRealTimers();
	localStorage.clear();
});

describe('D2.8’s words', () => {
	it('words push, the next choice, last use and quiet hours as the picture does', () => {
		expect(pushWords(device())).toEqual({ t: 'ON · ALL', tone: 'g' });
		expect(pushWords(device({ push: { on: true, mode: 'critical' } }))).toEqual({ t: 'CRITICAL ONLY', tone: 'a' });
		expect(pushWords(device({ push: { on: true, mode: 'none' } }))).toEqual({ t: 'OFF', tone: 'm' });
		expect(pushWords(device({ push: { on: false, mode: 'all' } })).t).toBe('OFF');
		expect([nextMode('all'), nextMode('critical'), nextMode('none')]).toEqual(['critical', 'none', 'all']);
		expect(['all', 'critical', 'none'].map((m) => pushModeText(m as 'all', 'iPhone', false))).toEqual([
			'iPhone gets every push: critical ones at once, the rest after quiet hours.',
			'iPhone gets critical pushes only.',
			'iPhone gets no pushes at all, critical ones included.',
		]);
		// Another device's push: it is told first (review R5 F12).
		expect(pushModeText('none', 'iPhone', true)).toBe(
			'iPhone gets no pushes at all, critical ones included. It is told first, with a critical push.',
		);
		const now = NOW.getTime();
		expect(lastUsed(device(), now)).toBe('10:00 · acknowledged A-1042');
		expect(lastUsed(device({ lastWhat: null }), now)).toBe('10:00');
		expect(
			lastUsed(device({ lastUsedAt: new Date('2026-12-05T22:00:00+05:30').toISOString(), lastWhat: null }), now),
		).toBe('yesterday');
		expect(
			lastUsed(device({ lastUsedAt: new Date('2026-12-01T22:00:00+05:30').toISOString(), lastWhat: null }), now),
		).toBe('5 days ago');
		expect(lastUsed(device({ lastUsedAt: null }), now)).toBe('—');
		expect(lastUsed(device({ lastUsedAt: new Date().toISOString(), lastWhat: null }))).toMatch(/^\d\d:\d\d$/);
		expect(quietWords({ from: '23:00', to: '07:00', timeZone: 'Asia/Kolkata' })).toBe(
			'23:00 – 07:00 · warnings and info wait until morning · critical always comes through',
		);
		expect(quietWords({ from: '00:00', to: '00:00', timeZone: 'Asia/Kolkata' })).toBe(
			'none · every warning comes at once',
		);
		// The browser's time zones, with the one in use always there.
		expect(timeZones('UTC', { supportedValuesOf: () => ['Asia/Kolkata', 'UTC'] })).toEqual(['Asia/Kolkata', 'UTC']);
		expect(timeZones('Asia/Kolkata', { supportedValuesOf: () => ['UTC'] })).toEqual(['Asia/Kolkata', 'UTC']);
		expect(timeZones('Asia/Kolkata', {})).toEqual(['Asia/Kolkata']);
		expect(timeZones('Asia/Kolkata')).toContain('Asia/Kolkata');
		expect(pushedLines(PUSHED)).toEqual([
			{ tone: 'tr', t: 'Critical: container down or restarting in a loop, deploy failed' },
			{ tone: 'ta', t: 'Warning: memory over 90%' },
		]);
	});
});

describe('Settings › Devices and alerts on a desktop (D2.8)', () => {
	it('lists every device with its proof, push and last use, this one lit, and the three panels', async () => {
		const t = draw();
		await loaded(t);
		expect(t.el.querySelector('.xtitle')?.textContent?.trim()).toBe('Devices and alerts');
		expect(t.el.querySelector('.xtop .xbtn.p')?.textContent?.trim()).toBe('+ Add this device');
		const rows = [...t.el.querySelectorAll('tbody tr')];
		expect(rows).toHaveLength(4);
		expect(rows[0]?.classList.contains('sel')).toBe(true);
		expect([...t.el.querySelectorAll('tbody .xpill')].map((p) => p.textContent?.trim())).toEqual([
			'ON · ALL',
			'ON · ALL',
			'CRITICAL ONLY',
			'OFF',
		]);
		expect([...t.el.querySelectorAll('.xrow.c3 .xh')].map((h) => h.textContent)).toEqual([
			'What gets pushed',
			'Quiet hours',
			'Wording on lock screens',
			'One alert, one notification',
			'Test',
		]);
		expect(t.el.textContent).toContain('☐ Show server and container names (off)');
		// The device's own row is learned by this browser, as listed.
		localStorage.setItem('release-console-device', JSON.stringify({ id: ID, passkey: false, word: 'Face ID' }));
	});

	it('says so when no device is listed yet, and shows names when they are on', async () => {
		const t = draw({ data: view([], { showNames: true }) });
		await loaded(t);
		expect(t.el.querySelector('tbody td b')?.textContent).toMatch(/No device yet/);
		expect(t.el.textContent).toContain('☑ Show server and container names (on)');
	});

	it('opens the dialogs from the page: add, remove, wording; and sends a test', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const t = draw();
		await loaded(t);
		(t.el.querySelector('.xtop .xbtn.p') as HTMLElement).click();
		t.render();
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Add this device');
		const nameBox = t.el.querySelector('#rc-device-name') as HTMLInputElement;
		nameBox.value = 'My phone';
		nameBox.dispatchEvent(new Event('input'));
		expect(t.c.name()).toBe('My phone');
		t.c.adding.set(false);
		(t.el.querySelector('tbody .tr span') as HTMLElement).click();
		t.render();
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(
			'Remove iPhone 16 Pro · installed app',
		);
		// A lost device: its Cloudflare passkey goes too, in the Zero Trust dashboard the dialog links to.
		const zeroTrust = t.el.querySelector('[role="dialog"] a.tc') as HTMLAnchorElement;
		expect(zeroTrust.href).toBe(ZERO_TRUST_URL);
		expect(zeroTrust.target).toBe('_blank');
		expect(zeroTrust.closest('.t')?.textContent).toMatch(
			/delete its Cloudflare\s+passkey too.*Team & Resources › Users/s,
		);
		t.c.removing.set(null);
		(t.el.querySelector('[role="checkbox"]') as HTMLElement).click();
		t.render();
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Show names on lock screens');
		t.c.wording.set(false);
		t.render();
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(
			'Generic wording on lock screens',
		);
		t.c.wording.set(null);
		t.render();
		const test = [...t.el.querySelectorAll('.xbtn')].find((b) => b.textContent?.includes('test')) as HTMLElement;
		test.click();
		await vi.waitFor(() => expect(t.c.testWords()).toBe('Sent to 2 devices'));
		await vi.advanceTimersByTimeAsync(4000);
		expect(t.c.testWords()).toBe('Send a test alert to all devices');
		(t.el.querySelector('tbody .xpill') as HTMLElement).click();
		// Review R5 F12: the next choice waits for the device check in its own dialog.
		await vi.waitFor(() => expect(t.c.pushing()?.mode).toBe('critical'));
		expect(t.api['pushMode']).not.toHaveBeenCalled();
		t.render();
		const dialog = t.el.querySelector('[role="dialog"]') as HTMLElement;
		expect(dialog.getAttribute('aria-label')).toBe(`Push for ${(t.c.pushing()?.device as Device).name}`);
		// This device's own push: it is not told of its own change.
		expect(dialog.textContent).toContain('gets critical pushes only.');
		expect(dialog.textContent).not.toContain('It is told first');
		expect(dialog.querySelector('button[type="submit"]')?.textContent?.trim()).toBe('Set to CRITICAL ONLY');
		t.c.pushing.set(null);
	});

	it('changes a device’s push with the device check, and says why when it is refused (review R5 F12)', async () => {
		const t = draw();
		await loaded(t);
		t.c.pushing.set({ device: DEVICES[0] as Device, mode: 'none' });
		t.c.pin.set('482913');
		await t.c.setPushMode(DEVICES[0] as Device, 'none');
		expect(t.api['pushMode']).toHaveBeenCalledWith(ID, 'none', '482913');
		expect(t.c.pushing()).toBeNull();
		const refused = draw({
			api: { pushMode: vi.fn(async () => Promise.reject(new Error('Wrong PIN or password.'))) },
		});
		await loaded(refused);
		await refused.c.setPushMode(DEVICES[0] as Device, 'none');
		refused.c.pushing.set({ device: DEVICES[0] as Device, mode: 'none' });
		refused.render();
		await refused.c.setPushMode(DEVICES[0] as Device, 'none');
		expect(refused.c.message()).toBe('Wrong PIN or password.');
		expect(refused.c.pushing()).not.toBeNull();
	});
});

describe('acting on devices', () => {
	it('adds this device with its passkey or the PIN, and says why when it cannot', async () => {
		const t = draw();
		await loaded(t);
		t.c.openAdd();
		expect(t.c.adding()).toBe(true);
		expect(t.c.name()).toBeTruthy();
		t.c.pin.set('482913');
		await t.c.add();
		expect(t.api['addDevice']).toHaveBeenCalledWith(expect.objectContaining({ pin: '482913', passkey: null }));
		expect(t.c.adding()).toBe(false);
		// The device just added keeps its id here: the list read before it does not make it forget itself.
		t.render();
		expect(localStorage.getItem('release-console-device')).toContain('n'.repeat(22));
		// A device that can make a passkey asks for its request at once; a request the console refuses is no passkey.
		vi.stubGlobal('PublicKeyCredential', { isUserVerifyingPlatformAuthenticatorAvailable: async () => true });
		const refused = draw({
			api: {
				addDevice: vi.fn(async () => Promise.reject(new Error('Wrong PIN or password.'))),
				addDeviceOptions: vi.fn(async () => Promise.reject(new Error('down'))),
			},
		});
		await loaded(refused);
		refused.c.openAdd();
		await refused.c.add();
		expect(refused.c.message()).toBe('Wrong PIN or password.');
		expect(refused.c.adding()).toBe(true);
		await vi.waitFor(() => expect(refused.api['addDeviceOptions']).toHaveBeenCalledTimes(2));
		expect(refused.api['addDevice']).toHaveBeenCalledWith(expect.objectContaining({ passkey: null }));
		vi.unstubAllGlobals();
	});

	it('removes a device with the device check, forgets itself when it was this one, and says why when refused', async () => {
		localStorage.setItem('release-console-device', JSON.stringify({ id: ID, passkey: true, word: 'Face ID' }));
		const t = draw();
		await loaded(t);
		t.c.pin.set('482913');
		await t.c.remove(DEVICES[1] as Device);
		expect(localStorage.getItem('release-console-device')).not.toBeNull();
		await t.c.remove(DEVICES[0] as Device);
		expect(t.api['removeDevice']).toHaveBeenLastCalledWith(ID, '482913');
		expect(localStorage.getItem('release-console-device')).toBeNull();
		const refused = draw({
			api: { removeDevice: vi.fn(async () => Promise.reject(new Error('Wrong PIN or password.'))) },
		});
		await loaded(refused);
		refused.c.removing.set(DEVICES[1] as Device);
		await refused.c.remove(DEVICES[1] as Device);
		expect(refused.c.message()).toBe('Wrong PIN or password.');
	});

	it('changes the lock-screen wording with the device check', async () => {
		const t = draw();
		await loaded(t);
		t.c.wording.set(true);
		t.c.pin.set('482913');
		await t.c.setWording(true);
		expect(t.api['pushWording']).toHaveBeenCalledWith(true, '482913');
		expect(t.c.wording()).toBeNull();
		const refused = draw({
			api: { pushWording: vi.fn(async () => Promise.reject(new Error('Wrong PIN or password.'))) },
		});
		await loaded(refused);
		await refused.c.setWording(false);
		expect(refused.c.message()).toBe('Wrong PIN or password.');
	});

	it('turns push on here, steps another device’s choice, and says what it cannot do', async () => {
		const t = draw();
		await loaded(t);
		const subscription = {
			endpoint: 'https://fcm.googleapis.com/fcm/send/x',
			keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
		};
		t.c.place = {
			serviceWorker: {
				ready: Promise.resolve({ pushManager: { subscribe: async () => ({ toJSON: () => subscription }) } }),
			},
			requestPermission: async () => 'granted',
		};
		await t.c.pushTap(device({ push: { on: false, mode: 'all' } }));
		expect(t.api['pushSubscribe']).toHaveBeenCalledWith(
			ID,
			expect.objectContaining({ endpoint: subscription.endpoint }),
			'all',
		);
		await t.c.pushTap(DEVICES[2] as Device);
		expect(t.c.pushing()).toEqual({ device: DEVICES[2], mode: 'none' });
		expect(t.api['pushMode']).not.toHaveBeenCalled();
		// Another device's push: the dialog says it is told first.
		t.render();
		expect(t.el.querySelector('[role="dialog"]')?.textContent).toContain(
			'gets no pushes at all, critical ones included. It is told first, with a critical push.',
		);
		t.c.pushing.set(null);
		await t.c.pushTap(DEVICES[3] as Device);
		expect(t.c.note()).toBe('Turn push on from Ubuntu desktop · Chrome itself.');
		t.render();
		expect(t.el.querySelector('.xp > .xm.tr')?.textContent).toContain('Turn push on');
		const bare = draw({ data: view(DEVICES, { available: false, publicKey: null }) });
		await loaded(bare);
		await bare.c.pushTap(device({ push: { on: false, mode: 'all' } }));
		expect(bare.c.note()).toMatch(/no key pair/);
		const empty = draw({ api: { devices: vi.fn(async () => Promise.reject(new Error('down'))) } });
		await empty.c.pushTap(device({ push: { on: false, mode: 'all' } }));
		expect(empty.c.note()).toMatch(/no key pair/);
	});

	it('says why a test was not sent', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const t = draw({
			api: { pushTest: vi.fn(async () => Promise.reject(new Error('Push has no key pair yet.'))) },
		});
		await t.c.test();
		expect(t.c.testWords()).toBe('Push has no key pair yet.');
		const one = draw({ api: { pushTest: vi.fn(async () => 1) } });
		await one.c.test();
		expect(one.c.testWords()).toBe('Sent to 1 device');
	});
});

describe('Devices and alerts on the phone', () => {
	it('draws the page as the generator draws every console page, with the same actions', async () => {
		const t = draw({ phone: true });
		await loaded(t);
		expect(t.el.querySelector('.plt')?.textContent?.trim()).toBe('Devices and alerts');
		const blocks = t.c.phoneBlocks();
		expect(blocks.map((b) => (b.k === 'card' ? b.title : b.k))).toEqual([
			'Devices',
			'What gets pushed',
			'Quiet hours',
			'One alert, one notification',
		]);
		const [devices, pushed, quiet, one] = blocks as Extract<KitBlock, { k: 'card' }>[];
		expect(pushed?.items?.map((i) => (i.k === 'note' ? i.t : ''))).toEqual(pushedLines(PUSHED).map((l) => l.t));
		expect(devices?.buttons?.map((b) => b.t)).toEqual([
			'+ Add this device',
			'Add another device…',
			'Push here: ON · ALL',
		]);
		devices?.buttons?.[0]?.run();
		expect(t.c.adding()).toBe(true);
		devices?.buttons?.[1]?.run();
		expect(t.c.another()).toBe(true);
		t.c.another.set(false);
		devices?.buttons?.[2]?.run();
		await vi.waitFor(() => expect(t.c.pushing()?.mode).toBe('critical'));
		const table = devices?.items?.[0];
		if (table?.k !== 'table') throw new Error('table');
		table.rows[1]?.cells[4]?.act?.();
		expect(t.c.removing()?.name).toBe('MacBook Pro · Safari, in the Dock');
		expect(quiet?.buttons?.map((b) => b.t)).toEqual(['Change quiet hours…', '☐ Show server and container names']);
		quiet?.buttons?.[0]?.run();
		expect(t.c.quietOpen()).toBe(true);
		quiet?.buttons?.[1]?.run();
		expect(t.c.wording()).toBe(true);
		one?.buttons?.[0]?.run();
		await vi.waitFor(() => expect(t.api['pushTest']).toHaveBeenCalled());
		t.c.place = {};
		await t.c.pushTap(DEVICES[3] as Device);
		expect(t.c.phoneBlocks()[0]).toMatchObject({ items: [{ k: 'table' }, { k: 'note' }] });
		const none = draw({ phone: true, data: view(DEVICES.slice(1), { showNames: true }) });
		await loaded(none);
		expect((none.c.phoneBlocks()[0] as Extract<KitBlock, { k: 'card' }>).buttons).toHaveLength(2);
		expect((none.c.phoneBlocks()[2] as Extract<KitBlock, { k: 'card' }>).buttons?.[1]?.t).toBe(
			'☑ Show server and container names',
		);
	});
});

describe('Add another device and Change quiet hours (devices brief 2 · A, B)', () => {
	const STARTED = {
		id: 'j'.repeat(22),
		code: 'K7Q-2MX',
		url: `https://console.sahatextile.com/join?t=${'t'.repeat(43)}`,
		expiresAt: new Date(Date.now() + 292_000).toISOString(),
	};
	const quietDialog = (el: HTMLElement) =>
		[...el.querySelectorAll('[role="dialog"]')].find((d) => d.getAttribute('aria-label') === 'Quiet hours');

	it('opens Add another device from the title row, by click or Enter, and refuses its request on Cancel', async () => {
		const joinRefuse = vi.fn(async () => ({}));
		const t = draw({ api: { joinStart: vi.fn(async () => STARTED), joinRefuse } });
		await loaded(t);
		const open = [...t.el.querySelectorAll<HTMLElement>('.xtop .xbtn')].find((b) =>
			b.textContent?.includes('Add another device'),
		) as HTMLElement;
		open.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		t.render();
		expect(t.c.another()).toBe(true);
		t.c.another.set(false);
		t.render();
		open.click();
		t.render();
		await vi.waitFor(() => expect(t.api['joinStart']).toHaveBeenCalled());
		t.render();
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Add another device');
		const cancel = [...t.el.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
			(b) => b.textContent?.trim() === 'Cancel',
		);
		cancel?.click();
		t.render();
		expect(t.c.another()).toBe(false);
		expect(joinRefuse).toHaveBeenCalledWith(STARTED.id);
	});

	it('changes quiet hours with the device check: from, until, the time zone, or none', async () => {
		const t = draw({ api: { setQuiet: vi.fn(async () => ({ ok: true })) } });
		await loaded(t);
		const change = [...t.el.querySelectorAll<HTMLElement>('.xm.tc')].find((s) =>
			s.textContent?.includes('Change quiet hours'),
		) as HTMLElement;
		change.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		t.render();
		expect(quietDialog(t.el)).toBeTruthy();
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		t.render();
		expect(t.c.quietOpen()).toBe(false);
		change.click();
		t.render();
		const from = t.el.querySelector('#rc-quiet-from') as HTMLInputElement;
		const to = t.el.querySelector('#rc-quiet-to') as HTMLInputElement;
		const zone = t.el.querySelector('#rc-quiet-zone') as HTMLSelectElement;
		expect([from.value, to.value, zone.value]).toEqual(['23:00', '07:00', 'Asia/Kolkata']);
		from.value = '25:00';
		from.dispatchEvent(new Event('input'));
		t.c.pin.set('482913');
		t.render();
		expect(t.c.quietButtons()[1]).toMatchObject({ t: 'Save · PIN', off: true });
		from.value = '22:30';
		from.dispatchEvent(new Event('input'));
		to.value = '06:30';
		to.dispatchEvent(new Event('input'));
		zone.value = 'Europe/London';
		zone.dispatchEvent(new Event('change'));
		t.render();
		expect(t.c.quietButtons()[1]?.off).toBe(false);
		(quietDialog(t.el)?.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
		await vi.waitFor(() =>
			expect(t.api['setQuiet']).toHaveBeenCalledWith({
				from: '22:30',
				to: '06:30',
				timeZone: 'Europe/London',
				off: false,
				pin: '482913',
			}),
		);
		await vi.waitFor(() => expect(t.c.quietOpen()).toBe(false));
		// No quiet hours: the tick (click or Enter) sends an empty window.
		t.c.openQuiet();
		t.render();
		const tick = quietDialog(t.el)?.querySelector('[role="checkbox"]') as HTMLElement;
		tick.click();
		t.render();
		expect(t.c.quietOff()).toBe(true);
		expect(tick.textContent).toContain('yes');
		tick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		tick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		t.c.pin.set('482913');
		await t.c.saveQuiet();
		expect(t.api['setQuiet']).toHaveBeenLastCalledWith(
			expect.objectContaining({ from: '00:00', to: '00:00', off: true }),
		);
		expect(t.c.quietOpen()).toBe(false);
	});

	it('opens with no quiet hours ticked when there are none, and says why a change was refused', async () => {
		const t = draw({
			data: view(DEVICES, { quiet: { from: '00:00', to: '00:00', timeZone: 'Europe/London' } }),
			api: { setQuiet: vi.fn(async () => Promise.reject(new Error('That time zone is not known.'))) },
		});
		await loaded(t);
		expect(t.el.textContent).toContain('none · every warning comes at once');
		t.c.openQuiet();
		t.render();
		expect(t.c.quietOff()).toBe(true);
		expect((t.el.querySelector('#rc-quiet-from') as HTMLInputElement).value).toBe('23:00');
		expect((t.el.querySelector('#rc-quiet-zone') as HTMLSelectElement).value).toBe('Europe/London');
		await t.c.saveQuiet();
		expect(t.c.message()).toBe('That time zone is not known.');
		t.render();
		expect(quietDialog(t.el)?.querySelector('.err')?.textContent).toBe('That time zone is not known.');
		const cancel = [...(quietDialog(t.el)?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
			(b) => b.textContent?.trim() === 'Cancel',
		);
		cancel?.click();
		t.render();
		expect(t.c.quietOpen()).toBe(false);
		// Before the list is read, it opens with the usual hours.
		const early = draw({ api: { devices: vi.fn(() => new Promise(() => undefined)) } });
		early.c.openQuiet();
		early.render();
		expect((early.el.querySelector('#rc-quiet-from') as HTMLInputElement).value).toBe('23:00');
		expect(early.c.quietOff()).toBe(false);
	});
});
