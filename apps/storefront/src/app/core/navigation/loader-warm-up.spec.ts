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

const setup = (platform = 'browser', dark = false, answer: () => Promise<unknown> = () => Promise.resolve({})) => {
	const listeners = new Map<string, () => void>();
	const fetch = vi.fn((_url: string, _options: RequestInit) => answer());
	const page = {
		addEventListener: vi.fn((type: string, fn: () => void) => listeners.set(type, fn)),
		removeEventListener: vi.fn((type: string) => listeners.delete(type)),
		defaultView: { fetch } as { fetch: typeof fetch } | null,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: DOCUMENT, useValue: page },
			{ provide: PLATFORM_ID, useValue: platform },
			{ provide: ThemeModeStore, useValue: { dark: signal(dark) } },
		],
	});
	const fetched = () => fetch.mock.calls.map(([url]) => url);
	return { warmUp: TestBed.inject(LoaderWarmUp), page, listeners, fetch, fetched };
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

	it('does nothing on the server', () => {
		const server = setup('server');
		server.warmUp.arm();
		expect(server.page.addEventListener).not.toHaveBeenCalled();
	});
});
