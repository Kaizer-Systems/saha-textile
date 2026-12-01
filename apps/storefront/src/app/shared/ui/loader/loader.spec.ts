import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it, vi } from 'vitest';

import { ThemeModeStore } from '@core/brand/theme-mode';

import { Loader } from './loader';

const brand = signal<unknown>(undefined);
vi.mock('@data-access/queries/brand.queries', () => ({ injectBrandQuery: () => ({ data: brand }) }));

const loader = (id: string, screens: string[], isDefault = false) => ({
	id,
	light: `https://cdn.test/${id}-light.svg`,
	dark: `https://cdn.test/${id}-dark.svg`,
	screens,
	isDefault,
});

const render = (dark = false) => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: ThemeModeStore, useValue: { dark: signal(dark) } }] });
	TestBed.overrideComponent(Loader, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(Loader);
	return { fixture, loader: fixture.componentInstance };
};

describe('Loader (loader brief version 3, owner 1 Dec 2026)', () => {
	it('is the spinner with no screen, and until the Brand Kit has arrived', () => {
		const { fixture, loader: view } = render();
		brand.set(undefined);
		expect(view.loaderClass()).toBe('loader-wrapper');
		expect(view.spinner()).toBe(true);
		expect(view.art()).toBeNull();
		fixture.componentRef.setInput('screen', 'cart');
		expect(view.art()).toBeNull();
		brand.set({ loaders: [loader('drape', [], true)] });
		fixture.componentRef.setInput('screen', null);
		expect(view.art()).toBeNull();
	});

	it('plays the loader chosen for its screen, else the default, the dark file in dark mode', () => {
		brand.set({ loaders: [loader('drape', [], true), loader('loom', ['currency_change'])] });
		const light = render();
		light.fixture.componentRef.setInput('screen', 'currency_change');
		expect(light.loader.art()).toBe('https://cdn.test/loom-light.svg');
		light.fixture.componentRef.setInput('screen', 'account');
		expect(light.loader.art()).toBe('https://cdn.test/drape-light.svg');
		const dark = render(true);
		dark.fixture.componentRef.setInput('screen', 'account');
		expect(dark.loader.art()).toBe('https://cdn.test/drape-dark.svg');
	});

	it('is the spinner when no loader is chosen and none is the default', () => {
		brand.set({ loaders: [loader('loom', ['cart'])] });
		const { fixture, loader: view } = render();
		fixture.componentRef.setInput('screen', 'account');
		expect(view.art()).toBeNull();
		brand.set({});
		expect(view.art()).toBeNull();
	});
});
