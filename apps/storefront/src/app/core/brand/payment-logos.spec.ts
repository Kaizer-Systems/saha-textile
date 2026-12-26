import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SettingStore } from '@core/state/setting.store';

import { injectPaymentLogos, MissingPaymentLogos } from './payment-logos';

const brand = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('@data-access/queries/brand.queries', () => ({
	injectBrandQuery: () => ({ data: () => brand.data }),
}));

const logo = (name: string) => ({ name, url: `${name}.webp`, srcset: `${name}.webp 1x`, width: 60, height: 36 });
const names = (currency: { code: string } | null) => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [{ provide: SettingStore, useValue: { selectedCurrency: signal(currency) } }],
	});
	return TestBed.runInInjectionContext(() => injectPaymentLogos())().map((row) => row.name);
};

describe('injectPaymentLogos', () => {
	beforeEach(() => {
		brand.data = { paymentLogos: { rupees: [logo('Visa'), logo('RuPay')], otherCurrencies: [logo('PayPal')] } };
	});

	it('gives the rupee gateway’s brands in rupees, and before a currency is known', () => {
		expect(names({ code: 'INR' })).toEqual(['Visa', 'RuPay']);
		expect(names(null)).toEqual(['Visa', 'RuPay']);
	});

	it('gives PayPal alone in any other currency', () => {
		expect(names({ code: 'USD' })).toEqual(['PayPal']);
	});

	it('gives none before the brand is read, or from an answer kept since before the logos', () => {
		brand.data = undefined;
		expect(names(null)).toEqual([]);
		brand.data = { shopName: 'Shop' };
		expect(names(null)).toEqual([]);
	});

	it('leaves out a logo whose file is missing, wherever it is shown', () => {
		names({ code: 'INR' });
		const shown = TestBed.runInInjectionContext(() => injectPaymentLogos());
		TestBed.inject(MissingPaymentLogos).add('RuPay.webp');
		expect(shown().map((row) => row.name)).toEqual(['Visa']);
	});
});
