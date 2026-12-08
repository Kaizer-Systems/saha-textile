import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { CurrencySwitch } from '@core/state/currency-switch';
import { SettingStore } from '@core/state/setting.store';

import { Currency } from './currency';

const data = signal<unknown>(undefined);
const asked: unknown[] = [];
vi.mock('@data-access/queries/currency.queries', () => ({
	injectCurrenciesQuery: (params: () => unknown) => {
		asked.push(params());
		return { data };
	},
}));

const render = () => {
	const store = {
		setting: signal(null),
		selectedCurrency: signal<unknown>({ code: 'INR' }),
		setCurrency: vi.fn(),
		useCurrencies: vi.fn(),
	};
	const switcher = { switchTo: vi.fn(async () => undefined), watchReturns: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: SettingStore, useValue: store },
			{ provide: CurrencySwitch, useValue: switcher },
		],
	});
	TestBed.overrideComponent(Currency, { set: { imports: [], template: '' } });
	const widget = TestBed.createComponent(Currency).componentInstance;
	TestBed.tick();
	return { widget, store, switcher };
};

afterEach(() => {
	data.set(undefined);
});

describe('Header currency', () => {
	it('shows the stored currency, and follows the store when the settings arrive later (after hydration)', () => {
		const { widget, store } = render();
		expect(widget.selectedCurrency()).toEqual({ code: 'INR' });
		store.selectedCurrency.set(null);
		expect(widget.selectedCurrency()).toBeNull();
		store.selectedCurrency.set({ code: 'USD' });
		expect(widget.selectedCurrency()).toEqual({ code: 'USD' });
	});

	it('lists the shop’s currencies, empty until loaded, and hands them to the store to keep the choice current', () => {
		const { widget, store } = render();
		expect(asked.at(-1)).toEqual({ status: 1 });
		expect(widget.currencies()).toEqual([]);
		data.set({ data: [{ code: 'USD' }], total: 1 });
		expect(widget.currencies()).toEqual([{ code: 'USD' }]);
		TestBed.tick();
		expect(store.useCurrencies).toHaveBeenLastCalledWith([{ code: 'USD' }]);
	});

	it('opens and closes', () => {
		const { widget } = render();
		widget.openDropDown();
		expect(widget.open()).toBe(true);
		widget.hideDropdown();
		expect(widget.open()).toBe(false);
	});

	it('watches for the shopper coming back to the tab (3A)', () => {
		expect(render().switcher.watchReturns).toHaveBeenCalledOnce();
	});

	it('changes the currency behind the loader, with no tab reload; the one already shown changes nothing (3A)', () => {
		const { widget, switcher } = render();
		widget.open.set(true);
		widget.selectCurrency({ code: 'USD' } as never);
		expect(widget.open()).toBe(false);
		expect(switcher.switchTo).toHaveBeenCalledWith('USD');
		widget.selectCurrency({ code: 'INR' } as never);
		expect(switcher.switchTo).toHaveBeenCalledOnce();
	});
});
