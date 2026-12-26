import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { injectPaymentLogos, MissingPaymentLogos } from './payment-logos';

const brand = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('@data-access/queries/brand.queries', () => ({
	injectBrandQuery: () => ({ data: () => brand.data }),
}));

const logo = (name: string) => ({ name, url: `${name}.webp`, srcset: `${name}.webp 1x`, width: 60, height: 36 });
const shown = () => TestBed.runInInjectionContext(() => injectPaymentLogos());
const names = () => shown()().map((row) => row.name);

describe('injectPaymentLogos', () => {
	beforeEach(() => {
		TestBed.resetTestingModule();
		brand.data = { paymentLogos: [logo('Visa'), logo('RuPay'), logo('PayPal')] };
	});

	it('gives everything the shop accepts, in the brand’s order, whatever currency the shopper chose', () => {
		expect(names()).toEqual(['Visa', 'RuPay', 'PayPal']);
	});

	it('gives none before the brand is read, or from an answer kept since before the logos', () => {
		brand.data = undefined;
		expect(names()).toEqual([]);
		brand.data = { shopName: 'Shop' };
		expect(names()).toEqual([]);
	});

	it('leaves out a logo whose file is missing, wherever it is shown', () => {
		const logos = shown();
		TestBed.inject(MissingPaymentLogos).add('RuPay.webp');
		expect(logos().map((row) => row.name)).toEqual(['Visa', 'PayPal']);
	});
});
