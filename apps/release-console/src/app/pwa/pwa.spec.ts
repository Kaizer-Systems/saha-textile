import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { InstallCard } from './install-card';
import { HOW_TO_INSTALL, Pwa, platformOf } from './pwa';
import { Viewport } from '../kit/viewport';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile Safari';
const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.1 Safari';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36';

/** A window with this browser in it: its navigator, its display mode, and the events it fires. */
function browser(nav: Record<string, unknown>, modes: string[] = []) {
	const listeners: Record<string, () => void> = {};
	const view = {
		navigator: nav,
		matchMedia: (q: string) => ({ matches: modes.some((m) => q.includes(m)) }),
		addEventListener: (type: string, l: () => void) => (listeners[type] = l),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: DOCUMENT, useValue: { defaultView: view } }] });
	return { pwa: TestBed.inject(Pwa), fire: (type: string) => listeners[type]?.() };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('where the console runs, and how to install it there (brief D4, P12)', () => {
	it('tells an iPhone, an iPad (even one asking for the desktop site), Android, a Mac, Windows and Linux apart', () => {
		expect(platformOf(IPHONE, 5)).toBe('ios');
		expect(platformOf('Mozilla/5.0 (iPad; CPU OS 26_1 like Mac OS X)', 5)).toBe('ios');
		expect(platformOf(IPAD_AS_MAC, 5)).toBe('ios');
		expect(platformOf(IPAD_AS_MAC, 0)).toBe('mac');
		expect(platformOf(ANDROID, 5)).toBe('android');
		expect(platformOf(WINDOWS, 0)).toBe('windows');
		expect(platformOf(LINUX, 0)).toBe('linux');
		expect(platformOf('', 0)).toBe('linux');
	});

	it('words each install route as the brief does', () => {
		expect(HOW_TO_INSTALL).toEqual({
			ios: 'Safari › Share › Add to Home Screen › Open as Web App.',
			android: 'Chrome › Install app.',
			mac: 'Safari › File › Add to Dock, or Chrome › Install.',
			windows: 'Edge or Chrome › Install.',
			linux: 'Chrome › Install.',
		});
	});
});

describe('the installable app', () => {
	it('offers the install card on an iPhone in Safari until it is on the Home Screen', () => {
		const { pwa, fire } = browser({ userAgent: IPHONE, maxTouchPoints: 5 });
		pwa.start(false);
		expect([pwa.platform, pwa.installed(), pwa.canInstall()]).toEqual(['ios', false, true]);
		expect(pwa.how).toBe(HOW_TO_INSTALL.ios);
		fire('appinstalled');
		expect(pwa.canInstall()).toBe(false);
	});

	it('knows a Home Screen app on an iPhone, and an installed app anywhere else', () => {
		const home = browser({ userAgent: IPHONE, maxTouchPoints: 5, standalone: true });
		home.pwa.start(false);
		expect([home.pwa.installed(), home.pwa.canInstall()]).toEqual([true, false]);
		for (const mode of ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay']) {
			const app = browser({ userAgent: ANDROID }, [mode]);
			app.pwa.start(false);
			expect(app.pwa.installed()).toBe(true);
		}
	});

	it('offers the card elsewhere only once the browser says it can install the console', () => {
		const { pwa, fire } = browser({ userAgent: ANDROID, maxTouchPoints: 5 });
		pwa.start(false);
		expect(pwa.canInstall()).toBe(false);
		fire('beforeinstallprompt');
		expect([pwa.canInstall(), pwa.how]).toEqual([true, HOW_TO_INSTALL.android]);
	});

	it('registers its service worker in a built console only, and lives with a refusal', async () => {
		const register = vi.fn(async () => ({}));
		const { pwa } = browser({ userAgent: LINUX, serviceWorker: { register } });
		pwa.start(false);
		expect(register).not.toHaveBeenCalled();
		pwa.start(true);
		expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
		register.mockRejectedValueOnce(new Error('insecure'));
		pwa.start(true);
		await Promise.resolve();
		// A browser without service workers, and the development server (Vite's own `import.meta.env.PROD`).
		browser({ userAgent: LINUX }).pwa.start(true);
		const dev = browser({ userAgent: LINUX, serviceWorker: { register } });
		register.mockClear();
		dev.pwa.start();
		expect(register).not.toHaveBeenCalled();
	});

	it('reads nothing where there is no window, and sees no app mode where it cannot ask', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: DOCUMENT, useValue: { defaultView: null } }] });
		const none = TestBed.inject(Pwa);
		none.start(false);
		expect([none.platform, none.installed(), none.canInstall()]).toEqual(['linux', false, false]);
		none.badge(2);
		TestBed.resetTestingModule();
		const plain = { navigator: { userAgent: LINUX }, addEventListener: vi.fn() };
		TestBed.configureTestingModule({ providers: [{ provide: DOCUMENT, useValue: { defaultView: plain } }] });
		const pwa = TestBed.inject(Pwa);
		pwa.start(false);
		expect(pwa.installed()).toBe(false);
		expect(plain.addEventListener).toHaveBeenCalledTimes(2);
	});

	it('puts the count on the app icon, clears it at zero, and lives without the Badging API or with a refusal', async () => {
		const setAppBadge = vi.fn(async () => undefined);
		const clearAppBadge = vi.fn(async () => undefined);
		const { pwa } = browser({ userAgent: IPHONE, setAppBadge, clearAppBadge });
		pwa.badge(3);
		pwa.badge(0);
		expect(setAppBadge).toHaveBeenCalledWith(3);
		expect(clearAppBadge).toHaveBeenCalledTimes(1);
		setAppBadge.mockRejectedValueOnce(new Error('alerts not allowed'));
		pwa.badge(1);
		await Promise.resolve();
		const bare = browser({ userAgent: LINUX }).pwa;
		expect(() => {
			bare.badge(4);
			bare.badge(0);
		}).not.toThrow();
	});
});

describe('the install card (P12)', () => {
	function card(canInstall: boolean, phone: boolean, tablet: boolean) {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: Pwa, useValue: { canInstall: () => canInstall, how: HOW_TO_INSTALL.ios } },
				{ provide: Viewport, useValue: { phone: () => phone, tablet: () => tablet } },
			],
		});
		const f = TestBed.createComponent(InstallCard);
		f.detectChanges();
		return f.nativeElement as HTMLElement;
	}

	it('draws P12’s card word for word, at the phone pictures’ size in the phone app only', () => {
		const phone = card(true, true, false).querySelector('.xnoti') as HTMLElement;
		expect(phone.querySelector('b')?.textContent).toBe('Install once');
		expect(phone.textContent?.replace(/\s+/g, ' ').trim()).toBe(
			'Install once Safari › Share › Add to Home Screen › Open as Web App. Then tap Allow alerts inside the app.',
		);
		expect(phone.querySelector('i')?.textContent).toBe('Allow alerts');
		expect(phone.style.zoom).toBe('1.41305');
		expect((card(true, true, true).querySelector('.xnoti') as HTMLElement).style.zoom).toBe('');
		expect((card(true, false, false).querySelector('.xnoti') as HTMLElement).style.zoom).toBe('');
	});

	it('draws nothing when the console is installed or cannot be installed here', () => {
		expect(card(false, true, false).querySelector('.xnoti')).toBeNull();
	});
});
