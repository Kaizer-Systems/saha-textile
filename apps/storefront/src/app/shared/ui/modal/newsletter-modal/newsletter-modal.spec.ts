import {
	APP_BASE_HREF,
	DOCUMENT,
	Location,
	LocationStrategy,
	PathLocationStrategy,
	PlatformLocation,
} from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { MOCK_PLATFORM_LOCATION_CONFIG, MockPlatformLocation } from '@angular/common/testing';
import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsentStore } from '@core/consent/consent.store';
import { NewsletterSignup } from '@core/consent/newsletter-signup';

import { NewsletterModal } from './newsletter-modal';

vi.mock('@data-access/queries/brand.queries', () => ({
	injectBrandQuery: () => ({ data: () => undefined }),
}));

vi.mock('@core/config/runtime-config', () => ({
	runtimeConfig: { apiUrl: 'https://api.test' },
	runtimeConfigReady: Promise.resolve(),
}));

type Listener = (event: never) => void;

const fakeWindow = (fineHover = true) => {
	const store = new Map<string, string>();
	const listeners = new Map<string, Listener>();
	return {
		store,
		listeners,
		innerHeight: 500,
		scrollY: 0,
		sessionStorage: {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => void store.set(key, value),
		},
		setTimeout: vi.fn(() => 42),
		clearTimeout: vi.fn(),
		addEventListener: vi.fn((name: string, listener: Listener) => void listeners.set(name, listener)),
		removeEventListener: vi.fn((name: string) => void listeners.delete(name)),
		matchMedia: () => ({ matches: fineHover }),
	};
};

const render = (
	options: {
		platform?: string;
		/** The page as the app sees it, without its language. */
		url?: string;
		locale?: string;
		/** False on a first load until the router's first navigation ends. */
		navigated?: boolean;
		cookie?: string;
		functional?: boolean;
		decided?: boolean;
		fineHover?: boolean;
		noWindow?: boolean;
		banners?: unknown;
		result?: Promise<unknown>;
		join?: (email: string, place: string) => Promise<unknown>;
	} = {},
) => {
	const join = vi.fn(options.join ?? (async (_email: string, _place: string) => null));
	const win = fakeWindow(options.fineHover);
	const docListeners = new Map<string, Listener>();
	const doc = {
		defaultView: options.noWindow ? null : win,
		cookie: options.cookie ?? '',
		documentElement: { scrollHeight: 1500 },
		addEventListener: vi.fn((name: string, listener: Listener) => void docListeners.set(name, listener)),
		removeEventListener: vi.fn((name: string) => void docListeners.delete(name)),
	};
	const open = vi.fn(() => ({ result: options.result ?? Promise.resolve('closed') }));
	const get = vi.fn(() => options.banners ?? of({ banners: [] }));
	// On a first load the router's url is still `/`, whatever page the address shows.
	const router = { events: new Subject<unknown>(), navigated: options.navigated ?? true, url: '/' };
	const locale = options.locale ?? 'en';
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbModal, useValue: { open } },
			{ provide: PLATFORM_ID, useValue: options.platform ?? 'browser' },
			{ provide: Router, useValue: router },
			// The real `Location` over the address bar, under the language's base (`/en`, `/bn`) as in the shop.
			{ provide: APP_BASE_HREF, useValue: `/${locale}` },
			{
				provide: MOCK_PLATFORM_LOCATION_CONFIG,
				useValue: { startUrl: `https://shop.test/${locale}${options.url ?? '/collections/sarees?page=2'}` },
			},
			{ provide: PlatformLocation, useClass: MockPlatformLocation },
			{ provide: LocationStrategy, useClass: PathLocationStrategy },
			{ provide: HttpClient, useValue: { get } },
			{ provide: TranslocoService, useValue: { getActiveLang: () => 'en' } },
			{ provide: NewsletterSignup, useValue: { join } },
			{
				provide: ConsentStore,
				useValue: { allows: () => options.functional ?? true, decided: () => options.decided ?? true },
			},
		],
	});
	TestBed.overrideComponent(NewsletterModal, {
		set: {
			imports: [],
			template: '<ng-template #newsletterModal></ng-template>',
			providers: [{ provide: DOCUMENT, useValue: doc }],
		},
	});
	const fixture = TestBed.createComponent(NewsletterModal);
	fixture.detectChanges();
	return { fixture, modal: fixture.componentInstance, win, doc, docListeners, open, get, join, router };
};
const flush = async () => {
	for (let i = 0; i < 12; i += 1) await Promise.resolve();
};
const scrolledHalf = (parts: ReturnType<typeof render>) => {
	parts.win.scrollY = 600;
	parts.win.listeners.get('scroll')?.(undefined as never);
};
const dwellPassed = (parts: ReturnType<typeof render>) =>
	((parts.win.setTimeout.mock.calls[0] as unknown[])[0] as () => void)();
/** The router lands on `url`: the address changes, then `NavigationEnd`. */
const landOn = (parts: ReturnType<typeof render>, url: string) => {
	TestBed.inject(Location).go(url);
	parts.router.navigated = true;
	parts.router.events.next(new NavigationEnd(1, url, url));
};

beforeEach(() => vi.useRealTimers());

describe('NewsletterModal arming', () => {
	it('does nothing on the server', () => {
		const { win } = render({ platform: 'server' });
		expect(win.addEventListener).not.toHaveBeenCalled();
	});

	it('does nothing once answered or shown this session', () => {
		expect(render({ cookie: 'x=1; st_newsletter=never' }).win.addEventListener).not.toHaveBeenCalled();
	});

	it('does nothing without a window', () => {
		const { doc } = render({ noWindow: true });
		expect(doc.addEventListener).not.toHaveBeenCalled();
	});

	it('watches scrolling, the dwell timer and the pointer on a desktop', () => {
		const { win, doc } = render();
		expect(win.listeners.has('scroll')).toBe(true);
		expect(win.setTimeout).toHaveBeenCalledOnce();
		expect(doc.addEventListener).toHaveBeenCalledWith('mouseout', expect.any(Function));
		expect(win.store.get('st_session_start')).toBeDefined();
	});

	it('skips the pointer on a touch screen', () => {
		expect(render({ fineHover: false }).doc.addEventListener).not.toHaveBeenCalled();
	});

	it('stops watching when destroyed', () => {
		const { fixture, win, doc } = render();
		fixture.destroy();
		expect(win.clearTimeout).toHaveBeenCalledWith(42);
		expect(win.removeEventListener).toHaveBeenCalled();
		expect(doc.removeEventListener).toHaveBeenCalled();
	});

	it('survives being destroyed after it already fired', async () => {
		const parts = render();
		scrolledHalf(parts);
		await flush();
		parts.fixture.destroy();
		expect(parts.win.clearTimeout).toHaveBeenCalledOnce();
	});
});

describe('NewsletterModal triggers', () => {
	it('opens past half the page, and stays shut before it', async () => {
		const parts = render();
		parts.win.scrollY = 100;
		parts.win.listeners.get('scroll')?.(undefined as never);
		await flush();
		expect(parts.open).not.toHaveBeenCalled();
		scrolledHalf(parts);
		await flush();
		expect(parts.open).toHaveBeenCalledOnce();
		expect(parts.win.store.get('st_newsletter_shown')).toBe('1');
	});

	it('does not divide by a page that cannot scroll', async () => {
		const parts = render();
		parts.doc.documentElement.scrollHeight = 100;
		scrolledHalf(parts);
		await flush();
		expect(parts.open).not.toHaveBeenCalled();
	});

	it('opens when the pointer leaves for the browser chrome only', async () => {
		const parts = render();
		const leave = parts.docListeners.get('mouseout')!;
		leave({ relatedTarget: {}, clientY: 0 } as never);
		leave({ relatedTarget: null, clientY: 200 } as never);
		await flush();
		expect(parts.open).not.toHaveBeenCalled();
		leave({ relatedTarget: null, clientY: 0 } as never);
		await flush();
		expect(parts.open).toHaveBeenCalledOnce();
	});

	it('opens when the dwell timer fires', async () => {
		const parts = render();
		const fire = (parts.win.setTimeout.mock.calls[0] as unknown[])[0] as () => void;
		fire();
		await flush();
		expect(parts.open).toHaveBeenCalledOnce();
	});

	it('will not open twice in a session', async () => {
		const parts = render();
		scrolledHalf(parts);
		await flush();
		parts.win.store.set('st_newsletter_shown', '1');
		const fire = (parts.win.setTimeout.mock.calls[0] as unknown[])[0] as () => void;
		fire();
		await flush();
		expect(parts.open).toHaveBeenCalledOnce();
	});
});

describe('NewsletterModal quiet pages (owner, 23 Dec 2026: "Keep it off those pages")', () => {
	const quiet = [
		'/auth/login?next=1',
		'/auth/register',
		'/auth/activate?token=a1',
		'/auth/verify-email?token=b2',
		'/auth/otp',
		'/offers?stop=c3',
		'/offers?confirm=d4',
		'/cart',
		'/checkout',
		'/checkout/payment-return?order=e5',
		'/pay/aB3_x-9QwErTyUiOp',
		'/account/orders',
	];

	it.each(['en', 'bn'].flatMap((locale) => quiet.map((url) => [locale, url])))(
		'stays quiet on /%s%s, even with the 30 seconds spent',
		async (locale, url) => {
			const parts = render({ locale, url });
			dwellPassed(parts);
			scrolledHalf(parts);
			await flush();
			expect(parts.open).not.toHaveBeenCalled();
			expect(parts.win.store.has('st_newsletter_shown')).toBe(false);
		},
	);

	it.each([
		['en', '/'],
		['bn', '/'],
		['en', '/collections/sarees?page=2'],
		['bn', '/product/tant-saree'],
		['en', '/offer'],
		['bn', '/cartoons'],
		['en', '/authors'],
	])('opens on the ordinary page /%s%s', async (locale, url) => {
		const parts = render({ locale, url });
		dwellPassed(parts);
		await flush();
		expect(parts.open).toHaveBeenCalledOnce();
	});

	it('waits on a quiet page, then opens on the next ordinary page', async () => {
		const parts = render({ locale: 'bn', url: '/auth/login' });
		dwellPassed(parts);
		await flush();
		parts.router.events.next(new NavigationStart(1, '/collections'));
		landOn(parts, '/offers?stop=c3');
		await flush();
		expect(parts.open).not.toHaveBeenCalled();
		landOn(parts, '/collections');
		await flush();
		expect(parts.open).toHaveBeenCalledOnce();
		landOn(parts, '/product/tant-saree');
		await flush();
		expect(parts.open).toHaveBeenCalledOnce();
	});

	it('ignores navigation while nothing waits', async () => {
		const parts = render();
		landOn(parts, '/collections');
		await flush();
		expect(parts.open).not.toHaveBeenCalled();
	});

	it("on a first load waits for the router's first navigation, then judges the page it landed on", async () => {
		const quietLoad = render({ url: '/auth/login', navigated: false });
		dwellPassed(quietLoad);
		await flush();
		landOn(quietLoad, '/auth/login');
		await flush();
		expect(quietLoad.open).not.toHaveBeenCalled();

		const redirected = render({ url: '/wishlist', navigated: false });
		dwellPassed(redirected);
		await flush();
		expect(redirected.open).not.toHaveBeenCalled();
		landOn(redirected, '/auth/login?next=%2Fwishlist');
		await flush();
		expect(redirected.open).not.toHaveBeenCalled();

		const ordinary = render({ url: '/', navigated: false });
		dwellPassed(ordinary);
		await flush();
		expect(ordinary.open).not.toHaveBeenCalled();
		landOn(ordinary, '/');
		await flush();
		expect(ordinary.open).toHaveBeenCalledOnce();
	});

	it('stops listening for pages when destroyed', () => {
		const parts = render();
		expect(parts.router.events.observed).toBe(true);
		parts.fixture.destroy();
		expect(parts.router.events.observed).toBe(false);
	});
});

describe('NewsletterModal image', () => {
	const banner = {
		position: 'newsletter_popup',
		alt: 'Festive',
		images: {
			desktop: {
				width: 800,
				height: 600,
				roles: {
					banner: [
						{ url: 'https://cdn/s.webp', width: 400, height: 300 },
						{ url: 'https://cdn/l.webp', width: 800, height: 600 },
					],
				},
			},
		},
	};

	it('uses the live banner', async () => {
		const parts = render({ banners: of({ banners: [{ position: 'other' }, banner] }) });
		scrolledHalf(parts);
		await flush();
		expect(parts.modal.image()).toEqual({
			src: 'https://cdn/l.webp',
			srcset: 'https://cdn/s.webp 400w, https://cdn/l.webp 800w',
			width: 800,
			height: 600,
			alt: 'Festive',
		});
	});

	it('keeps the theme artwork without a banner, with an empty one, or on failure', async () => {
		const emptyRoles = { ...banner, images: { desktop: { width: 1, height: 1, roles: {} } } };
		for (const banners of [
			of({ banners: [] }),
			of({ banners: [emptyRoles] }),
			throwError(() => new Error('down')),
		]) {
			const parts = render({ banners });
			scrolledHalf(parts);
			await flush();
			expect(parts.modal.image()).toBeNull();
			expect(parts.open).toHaveBeenCalledOnce();
		}
	});
});

describe('NewsletterModal answers', () => {
	it('rests for a week after closing', async () => {
		const parts = render();
		scrolledHalf(parts);
		await flush();
		expect(parts.doc.cookie).toContain('st_newsletter=snoozed; Max-Age=604800');
	});

	it('rests for a year after "do not show again", also when dismissed', async () => {
		const parts = render({ result: new Promise((_, reject) => setTimeout(() => reject(new Error('x')), 0)) });
		scrolledHalf(parts);
		await flush();
		parts.modal.neverAgain.set(true);
		await new Promise((settle) => setTimeout(settle, 1));
		await flush();
		expect(parts.doc.cookie).toContain('st_newsletter=never; Max-Age=31536000');
	});

	it('never downgrades a subscriber', async () => {
		const parts = render();
		parts.modal.markSubscribed();
		expect(parts.doc.cookie).toContain('st_newsletter=subscribed');
		parts.doc.cookie = 'st_newsletter=subscribed';
		parts.modal.markSubscribed();
		expect(parts.doc.cookie).toBe('st_newsletter=subscribed');
	});

	it('says nothing when nothing was sent', async () => {
		const { modal, join, doc } = render();
		await modal.submit('   ');
		expect(join).toHaveBeenCalledWith('   ', 'newsletter_popup');
		expect(modal.notice()).toBeNull();
		expect(doc.cookie).toBe('');
	});

	it('joins, says so in its status line, and stops asking (consent brief, 23 Dec 2026)', async () => {
		const notice = { key: 'ofr_subscribed', params: { email: 'a@b.co' }, joined: true };
		const { modal, doc } = render({ join: async () => notice });
		await modal.submit('a@b.co');
		expect(modal.notice()).toEqual(notice);
		expect(doc.cookie).toContain('st_newsletter=subscribed');
		expect(modal.busy()).toBe(false);
	});

	it('keeps asking after a refusal, and sends one at a time', async () => {
		const notice = { key: 'ofr_try_later', joined: false };
		const { modal, doc, join } = render({ join: async () => notice });
		await modal.submit('a@b.co');
		expect(modal.notice()).toEqual(notice);
		expect(doc.cookie).toBe('');
		modal.busy.set(true);
		await modal.submit('a@b.co');
		expect(join).toHaveBeenCalledOnce();
	});
});

describe('NewsletterModal and cookies', () => {
	it('stays away until the cookie choice is made', async () => {
		const parts = render({ decided: false });
		scrolledHalf(parts);
		await flush();
		expect(parts.open).not.toHaveBeenCalled();
	});

	it('remembers the answer for this visit only without consent', async () => {
		const parts = render({ functional: false });
		scrolledHalf(parts);
		await flush();
		expect(parts.open).toHaveBeenCalledOnce();
		expect(parts.doc.cookie).toBe('');
	});
});
