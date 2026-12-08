import { DOCUMENT } from '@angular/common';
import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it, vi } from 'vitest';

import { ThemeModeStore } from '@core/brand/theme-mode';

import { LoaderWarmUp } from './loader-warm-up';

const brand = signal<unknown>(undefined);
vi.mock('@data-access/queries/brand.queries', () => ({ injectBrandQuery: () => ({ data: brand }) }));

const loader = (id: string, screens: string[], isDefault = false) => ({
	id,
	light: `https://cdn.test/${id}-light.svg`,
	dark: `https://cdn.test/${id}-dark.svg`,
	screens,
	isDefault,
});

const setup = (
	platform = 'browser',
	dark = false,
	answer: () => Promise<unknown> = () => Promise.resolve({}),
	reduce?: boolean,
) => {
	const listeners = new Map<string, () => void>();
	const fetch = vi.fn((_url: string, _options: RequestInit) => answer());
	const pictures: HTMLImageElement[] = [];
	const matchMedia = reduce === undefined ? undefined : vi.fn((query: string) => ({ matches: reduce, media: query }));
	const page = {
		addEventListener: vi.fn((type: string, fn: () => void) => listeners.set(type, fn)),
		removeEventListener: vi.fn((type: string) => listeners.delete(type)),
		defaultView: { fetch, matchMedia } as { fetch: typeof fetch; matchMedia?: typeof matchMedia } | null,
		createElement: (tag: string) => {
			const element = document.createElement(tag) as HTMLImageElement;
			pictures.push(element);
			return element;
		},
	};
	const theme = {
		dark: signal(dark),
		pick: <T>(light: T | null | undefined, darkOne: T | null | undefined) => (dark && darkOne) || light || null,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: DOCUMENT, useValue: page },
			{ provide: PLATFORM_ID, useValue: platform },
			{ provide: ThemeModeStore, useValue: theme },
		],
	});
	const fetched = () => fetch.mock.calls.map(([url]) => url);
	return { warmUp: TestBed.inject(LoaderWarmUp), page, listeners, fetch, fetched, pictures, matchMedia };
};

describe('LoaderWarmUp (page-change brief rev 3, owner 2 Dec 2026)', () => {
	it('downloads nothing until the shopper first touches the page, then each cover’s file once, quietly', () => {
		brand.set({ loaders: [loader('quick', [], true)] });
		const { warmUp, page, listeners, fetch } = setup();
		warmUp.arm();
		warmUp.arm();
		expect([...listeners.keys()]).toEqual(['pointerdown', 'touchstart', 'keydown', 'wheel']);
		expect(page.addEventListener).toHaveBeenCalledTimes(4);
		expect(fetch).not.toHaveBeenCalled();
		listeners.get('touchstart')?.();
		// A plain fetch into the cache, as a picture asks for it: never a picture, whose clock the cover would join.
		expect(fetch.mock.calls).toEqual([
			['https://cdn.test/quick-light.svg', { mode: 'no-cors', credentials: 'include', priority: 'low' }],
		]);
		expect(listeners.size).toBe(0);
	});

	it('takes the dark files in dark mode, a loader of their own per cover, and none without loaders', () => {
		brand.set({ loaders: [loader('quick', [], true), loader('loom', ['currency_change'])] });
		const dark = setup('browser', true);
		dark.warmUp.arm();
		dark.listeners.get('keydown')?.();
		expect(dark.fetched()).toEqual(['https://cdn.test/quick-dark.svg', 'https://cdn.test/loom-dark.svg']);
		brand.set(undefined);
		const none = setup();
		none.warmUp.arm();
		none.listeners.get('pointerdown')?.();
		expect(none.fetch).not.toHaveBeenCalled();
	});

	it('stays quiet when the line fails, and where the page has no window', async () => {
		brand.set({ loaders: [loader('quick', [], true)] });
		const failing = setup('browser', false, () => Promise.reject(new Error('offline')));
		failing.warmUp.arm();
		failing.listeners.get('wheel')?.();
		await Promise.resolve();
		expect(failing.fetch).toHaveBeenCalledOnce();
		const windowless = setup();
		windowless.page.defaultView = null;
		windowless.warmUp.arm();
		expect(() => windowless.listeners.get('wheel')?.()).not.toThrow();
	});

	it('on a device set to reduce motion, loads the still seal the loader will show instead, at its size (8A)', () => {
		const seal = {
			url: 'https://cdn.test/seal.webp',
			srcset: 'https://cdn.test/seal-240.webp 240w',
			width: 960,
			height: 957,
		};
		const sealDark = { ...seal, srcset: 'https://cdn.test/seal-dark-240.webp 240w' };
		brand.set({ loaders: [loader('quick', [], true)], seal, sealDark });
		const still = setup('browser', true, undefined, true);
		still.warmUp.arm();
		still.listeners.get('touchstart')?.();
		expect(still.matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
		expect(still.fetch).not.toHaveBeenCalled();
		expect(still.pictures).toHaveLength(1);
		expect(still.pictures[0]?.getAttribute('srcset')).toBe('https://cdn.test/seal-dark-240.webp 240w');
		expect(still.pictures[0]?.getAttribute('sizes')).toBe('180px');
		// No seal in the Brand Kit: the loader file shows for everyone, so it is the file that is fetched.
		brand.set({ loaders: [loader('quick', [], true)], seal: null, sealDark: null });
		const noSeal = setup('browser', false, undefined, true);
		noSeal.warmUp.arm();
		noSeal.listeners.get('touchstart')?.();
		expect(noSeal.pictures).toHaveLength(0);
		expect(noSeal.fetched()).toEqual(['https://cdn.test/quick-light.svg']);
		// Motion as usual: the loader file.
		brand.set({ loaders: [loader('quick', [], true)], seal, sealDark });
		const moving = setup('browser', false, undefined, false);
		moving.warmUp.arm();
		moving.listeners.get('touchstart')?.();
		expect(moving.pictures).toHaveLength(0);
		expect(moving.fetched()).toEqual(['https://cdn.test/quick-light.svg']);
	});

	it('does nothing on the server', () => {
		const server = setup('server');
		server.warmUp.arm();
		expect(server.page.addEventListener).not.toHaveBeenCalled();
	});
});
