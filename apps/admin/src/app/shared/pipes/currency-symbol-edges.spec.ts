import { CurrencyPipe } from '@angular/common';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { SettingStore } from '@core/state/setting.store';

import { CurrencySymbolPipe } from './currency-symbol.pipe';

const pipeFor = (default_currency: unknown) => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			CurrencyPipe,
			CurrencySymbolPipe,
			{
				provide: SettingStore,
				useValue: {
					setting: signal(default_currency === undefined ? null : { general: { default_currency } }),
				},
			},
		],
	});
	return TestBed.inject(CurrencySymbolPipe);
};

describe('CurrencySymbolPipe (admin, edges)', () => {
	it('groups thousands and keeps two decimals in rupees', () => {
		expect(pipeFor(undefined).transform(1234567.891)).toBe('₹1,234,567.89');
	});

	it('ignores a rate of zero rather than showing every price as nothing', () => {
		expect(pipeFor({ exchange_rate: 0, symbol: '₹' }).transform(50)).toBe('₹50.00');
	});

	it('keeps the rupee sign when the settings name a currency without a symbol', () => {
		expect(pipeFor({ exchange_rate: 2 }).transform(5)).toBe('₹10.00');
	});

	it('turns a numeric string into a number first', () => {
		expect(pipeFor(undefined).transform('12.5' as unknown as number)).toBe('₹12.50');
	});

	it('shows a negative amount with its sign after the symbol', () => {
		expect(pipeFor(undefined).transform(-5)).toBe('₹-5.00');
	});

	it('formats a zero price like any other amount', () => {
		expect(pipeFor(undefined).transform(0)).toBe('₹0.00');
		expect(pipeFor({ exchange_rate: 2, symbol: '€', symbol_position: 'after_price' }).transform(0)).toBe('0.00€');
	});

	it.each([
		['NaN', Number.NaN],
		['infinity', Number.POSITIVE_INFINITY],
		['minus infinity', Number.NEGATIVE_INFINITY],
		['text that is not a number', 'abc' as unknown as number],
	])('shows nothing, never "₹NaN", for %s', (_label, value) => {
		expect(pipeFor(undefined).transform(value)).toBe('');
		expect(pipeFor({ symbol: '€', symbol_position: 'after_price' }).transform(value)).toBe('');
	});

	it('shows nothing when a rate turns the amount into infinity', () => {
		expect(pipeFor({ exchange_rate: Number.POSITIVE_INFINITY }).transform(5)).toBe('');
	});

	it('puts the symbol after when the settings say so, whatever position is asked', () => {
		expect(pipeFor({ symbol: '€', symbol_position: 'after_price' }).transform(3, 'before_price')).toBe('3.00€');
	});
});
