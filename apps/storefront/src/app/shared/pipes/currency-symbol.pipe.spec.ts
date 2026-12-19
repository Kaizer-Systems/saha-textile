import { CurrencyPipe } from '@angular/common';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { SettingStore } from '@core/state/setting.store';

import { CurrencySymbolPipe } from './currency-symbol.pipe';

const pipeFor = (currency: unknown) => {
	const selectedCurrency = signal(currency);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [CurrencyPipe, CurrencySymbolPipe, { provide: SettingStore, useValue: { selectedCurrency } }],
	});
	return { pipe: TestBed.inject(CurrencySymbolPipe), selectedCurrency };
};

describe('CurrencySymbolPipe (price shown in the chosen currency)', () => {
	it('puts the dollar sign first when no currency is chosen yet', () => {
		const { pipe } = pipeFor(null);
		expect(pipe.transform(1234.5)).toBe('$ 1,234.50');
		expect(pipe.symbol).toBe('$');
	});

	it('follows the position argument while no currency is chosen', () => {
		const { pipe } = pipeFor(null);
		expect(pipe.transform(5, 'after_price')).toBe('5.00 $');
	});

	it('lets the chosen currency override the position argument', () => {
		const { pipe } = pipeFor({ symbol: '₹', symbol_position: 'before_price', exchange_rate: 1 });
		expect(pipe.transform(5, 'after_price')).toBe('₹ 5.00');
	});

	it('keeps the position argument when the currency names none', () => {
		const { pipe } = pipeFor({ symbol: '€', exchange_rate: 1 });
		expect(pipe.transform(5, 'after_price')).toBe('5.00 €');
	});

	it('falls back to the dollar sign when the currency has an empty symbol', () => {
		const { pipe } = pipeFor({ symbol: '', symbol_position: 'before_price', exchange_rate: 1 });
		expect(pipe.transform(2)).toBe('$ 2.00');
		expect(pipe.symbol).toBe('$');
	});

	it('uses a rate of 1 when the currency carries no exchange rate', () => {
		const { pipe } = pipeFor({ symbol: '£', symbol_position: 'before_price' });
		expect(pipe.transform(3)).toBe('£ 3.00');
	});

	it('turns a numeric string into a number before converting', () => {
		const { pipe } = pipeFor({ symbol: '€', symbol_position: 'after_price', exchange_rate: 0.5 });
		expect(pipe.transform('10' as unknown as number)).toBe('5.00 €');
	});

	it('shows zero for a zero price', () => {
		const { pipe } = pipeFor({ symbol: '€', symbol_position: 'before_price', exchange_rate: 3 });
		expect(pipe.transform(0)).toBe('€ 0.00');
	});

	it('still shows zero for a price that is not there yet', () => {
		const { pipe } = pipeFor(null);
		expect(pipe.transform(undefined)).toBe('$ 0.00');
		expect(pipe.transform(null as unknown as number)).toBe('$ 0.00');
	});

	it.each([
		['NaN', Number.NaN],
		['infinity', Number.POSITIVE_INFINITY],
		['minus infinity', Number.NEGATIVE_INFINITY],
		['text that is not a number', 'abc' as unknown as number],
	])('shows nothing, never "$ undefined", for %s', (_label, value) => {
		const { pipe } = pipeFor(null);
		expect(pipe.transform(value)).toBe('');
		expect(pipe.transform(value, 'after_price')).toBe('');
	});

	it('shows nothing when the chosen currency carries a rate that is not a number', () => {
		const { pipe } = pipeFor({ symbol: '€', symbol_position: 'before_price', exchange_rate: Number.NaN });
		expect(pipe.transform(10)).toBe('');
	});

	it('shows nothing when the formatter gives nothing back', () => {
		const { pipe } = pipeFor(null);
		(pipe as unknown as { currencyPipe: { transform: () => null } }).currencyPipe = { transform: () => null };
		expect(pipe.transform(10)).toBe('');
	});

	it('re-reads the chosen currency on every call (impure pipe)', () => {
		const { pipe, selectedCurrency } = pipeFor(null);
		expect(pipe.transform(10)).toBe('$ 10.00');
		selectedCurrency.set({ symbol: '€', symbol_position: 'after_price', exchange_rate: 2 });
		expect(pipe.transform(10)).toBe('20.00 €');
	});
});
