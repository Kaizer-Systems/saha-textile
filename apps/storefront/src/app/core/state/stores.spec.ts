import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SettingService } from '@data-access/services/setting.service';

import { LoaderStore } from './loader.store';
import { SettingStore } from './setting.store';

describe('LoaderStore', () => {
	const setup = () => {
		TestBed.resetTestingModule();
		return TestBed.inject(LoaderStore);
	};

	it('stays on until the last request ends', () => {
		const store = setup();
		store.showLoader();
		store.showLoader();
		expect(store.loadingCount()).toBe(2);
		store.hideLoader();
		expect(store.status()).toBe(true);
		store.hideLoader();
		expect(store.status()).toBe(false);
		store.hideLoader();
		expect(store.loadingCount()).toBe(0);
	});

	it('counts a write without showing the page loader', () => {
		const store = setup();
		store.showLoader(false);
		expect(store.status()).toBe(false);
		expect(store.loadingCount()).toBe(1);
	});

	it('toggles the button spinner', () => {
		const store = setup();
		store.showButtonSpinner();
		expect(store.button_spinner()).toBe(true);
		store.showButtonSpinner(false);
		expect(store.button_spinner()).toBe(false);
		store.showButtonSpinner();
		store.hideButtonSpinner();
		expect(store.button_spinner()).toBe(false);
	});
});

describe('SettingStore', () => {
	const setup = (values: unknown = { general: { default_currency: { code: 'INR' } } }, platform = 'browser') => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: SettingService, useValue: { getSettingOption: () => of({ values }) } },
				{ provide: PLATFORM_ID, useValue: platform },
			],
		});
		return TestBed.inject(SettingStore);
	};

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('loads the settings and the default currency', () => {
		const store = setup();
		store.loadSettings();
		TestBed.tick();
		expect(store.selectedCurrency()).toEqual({ code: 'INR' });
	});

	it('keeps a chosen currency across loads and visits', () => {
		const store = setup();
		store.setCurrency({ code: 'USD' } as never);
		store.loadSettings();
		TestBed.tick();
		expect(store.selectedCurrency()).toEqual({ code: 'USD' });
		expect(setup().selectedCurrency()).toEqual({ code: 'USD' });
	});

	it('keeps a chosen currency whatever the cookie choice, since the shopper picked it (strictly necessary)', () => {
		setup().setCurrency({ code: 'USD' } as never);
		expect(JSON.parse(localStorage.getItem('selectedCurrency') ?? '{}')).toEqual({ code: 'USD' });
	});

	it('has no currency when the settings name none', () => {
		const store = setup({});
		store.loadSettings();
		TestBed.tick();
		expect(store.selectedCurrency()).toBeNull();
	});

	it('keeps a saved currency at today’s rate, and falls back to rupees when the shop stops selling it', () => {
		const inr = { code: 'INR', symbol: '₹', exchange_rate: 1 };
		const usd = { code: 'USD', symbol: 'US$', exchange_rate: 0.01272 };
		const store = setup();
		store.useCurrencies([inr, usd] as never);
		expect(store.selectedCurrency()).toBeNull();
		// A choice saved from the theme's demo list carried its own rate and symbol.
		store.setCurrency({ code: 'USD', symbol: '$', exchange_rate: '0.012' } as never);
		store.useCurrencies([] as never);
		expect(store.selectedCurrency()).toMatchObject({ symbol: '$' });
		store.useCurrencies([inr, usd] as never);
		expect(store.selectedCurrency()).toEqual(usd);
		expect(JSON.parse(localStorage.getItem('selectedCurrency') ?? '{}')).toEqual(usd);
		store.useCurrencies([inr, usd] as never);
		expect(store.selectedCurrency()).toBe(usd);
		store.setCurrency({ code: 'EUR', symbol: '€', exchange_rate: 0.011 } as never);
		store.useCurrencies([inr, usd] as never);
		expect(store.selectedCurrency()).toEqual(inr);
	});

	it.each([
		['text that is not JSON', '{"code":'],
		['a number', '5'],
		['a list', '["USD"]'],
		['a currency without a code', '{"symbol":"$"}'],
		['nothing at all', 'null'],
	])(
		'starts from the default currency when the saved one is %s, and the next choice writes over it',
		(_label, saved) => {
			localStorage.setItem('selectedCurrency', saved);
			const store = setup();
			expect(store.selectedCurrency()).toBeNull();
			store.loadSettings();
			TestBed.tick();
			expect(store.selectedCurrency()).toEqual({ code: 'INR' });
			store.setCurrency({ code: 'USD' } as never);
			expect(JSON.parse(localStorage.getItem('selectedCurrency') ?? '{}')).toEqual({ code: 'USD' });
		},
	);

	it('still loads the settings when the browser blocks storage, and keeps a choice for the visit', () => {
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new DOMException('The operation is insecure.', 'SecurityError');
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('The operation is insecure.', 'SecurityError');
		});
		const store = setup();
		store.loadSettings();
		TestBed.tick();
		expect(store.selectedCurrency()).toEqual({ code: 'INR' });
		store.setCurrency({ code: 'USD' } as never);
		expect(store.selectedCurrency()).toEqual({ code: 'USD' });
	});

	it('touches no storage on the server', () => {
		localStorage.setItem('selectedCurrency', '{"code":"USD"}');
		const store = setup(undefined, 'server');
		expect(store.selectedCurrency()).toBeNull();
		localStorage.clear();
		store.setCurrency({ code: 'EUR' } as never);
		expect(localStorage.getItem('selectedCurrency')).toBeNull();
	});
});
