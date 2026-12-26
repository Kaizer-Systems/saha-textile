import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SettingStore } from '@core/state/setting.store';

import { PaymentLogos } from './payment-logos';

const logo = (name: string) => ({ name, url: `/${name}.webp`, srcset: `/${name}.webp 1x`, width: 60, height: 36 });
vi.mock('@data-access/queries/brand.queries', () => ({
	injectBrandQuery: () => ({
		data: () => ({ paymentLogos: { rupees: [logo('Visa'), logo('RuPay')], otherCurrencies: [] } }),
	}),
}));

const create = () => {
	TestBed.configureTestingModule({
		providers: [{ provide: SettingStore, useValue: { selectedCurrency: signal(null) } }],
	});
	const fixture = TestBed.createComponent(PaymentLogos);
	fixture.detectChanges();
	const pictures = () => [...(fixture.nativeElement as HTMLElement).querySelectorAll('img')];
	return { fixture, pictures, names: () => pictures().map((img) => img.alt) };
};

/** What the browser says about a picture once its loading has ended: broken pictures have no width. */
const loaded = (widthOf: (img: HTMLImageElement) => number) => {
	vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
	vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockImplementation(function (this: HTMLImageElement) {
		return widthOf(this);
	});
};

describe('PaymentLogos', () => {
	beforeEach(() => TestBed.resetTestingModule());
	afterEach(() => vi.restoreAllMocks());

	it('shows each logo with its name, size and sharper files', () => {
		const { pictures, names } = create();
		expect(names()).toEqual(['Visa', 'RuPay']);
		expect(pictures()[0].getAttribute('srcset')).toBe('/Visa.webp 1x');
		expect([pictures()[0].width, pictures()[0].height]).toEqual([60, 36]);
	});

	it('takes a logo out when its file does not load', () => {
		const { fixture, pictures, names } = create();
		pictures()[1].dispatchEvent(new Event('error'));
		fixture.detectChanges();
		expect(names()).toEqual(['Visa']);
	});

	it('takes out a logo that had failed on the server’s page before the app started, and keeps the loaded ones', () => {
		loaded((img) => (img.alt === 'RuPay' ? 0 : 60));
		const { fixture, names } = create();
		fixture.detectChanges();
		expect(names()).toEqual(['Visa']);
	});
});
