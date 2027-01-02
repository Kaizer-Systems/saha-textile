import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { refusedStep } from '@core/accounts/refused-screen.testing';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { STOCK_KEYS, StockGateway } from '@core/purchasing/stock.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { ShopDetailsSettings, shopFormProblems } from './shop-details';

import type { ShopDetailsView, ShopDetailsWrite } from '@saha-textile/contracts';

/**
 * Settings › Shop details as drawn in picture 10 of "When a detail changes" (approved 31 Dec 2026): what is typed on a
 * page of its own is text with the way there, the phone and the email keep their boxes.
 */
const view = (over: Partial<ShopDetailsView> = {}): ShopDetailsView => ({
	legalName: 'K.R. Marketing',
	tradeName: 'Saha Textile',
	gstin: '19AAPFS4821K1ZM',
	address: '14 Hazra Road, Kalighat',
	city: 'Kolkata',
	pin: '700026',
	phone: '+91 33 4000 0000',
	email: '',
	registrationId: 'gst_home',
	locationId: 'hazra',
	updatedAt: '2026-12-31T10:40:00.000Z',
	updatedBy: 'adm_1',
	stateCode: '19',
	stateName: 'West Bengal',
	pan: 'AAPFS4821K',
	homeStateCode: '19',
	homeStateName: 'West Bengal',
	missing: [],
	canEdit: true,
	updatedByName: 'Anita Sen',
	logoUrl: null,
	brandShopName: 'Saha Textile',
	...over,
});
const EMPTY = view({
	...{ legalName: '', tradeName: '', gstin: null, address: '', city: '', pin: '', phone: '', pan: null },
	...{ stateCode: null, stateName: null, homeStateCode: null, homeStateName: null, updatedAt: null },
	missing: ['gstin', 'legalName', 'pin'],
});

const words = (lang: 'en' | 'bn') => ({ ...shippedWords(lang, /./) });

async function opened(saved: ShopDetailsView | Error = view(), lang: 'en' | 'bn' = 'en') {
	TestBed.resetTestingModule();
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const shopDetails = vi.fn(() => (saved instanceof Error ? throwError(() => saved) : of(saved)));
	const saveShopDetails = vi.fn(({ phone, email }: ShopDetailsWrite) =>
		of(view({ phone, email, updatedAt: '2026-12-31T11:00:00.000Z' })),
	);
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			ShopDetailsSettings,
			TranslocoTestingModule.forRoot({
				langs: { [lang]: words(lang) },
				translocoConfig: { availableLangs: [lang], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(queries),
			{ provide: StockGateway, useValue: { shopDetails, saveShopDetails } },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(ShopDetailsSettings);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			await fixture.whenStable();
			fixture.detectChanges();
		}
	};
	await settle();
	const at = <T extends HTMLElement = HTMLElement>(selector: string) =>
		(fixture.nativeElement as HTMLElement).querySelector(selector) as T;
	const type = async (selector: string, value: string) => {
		const box = at<HTMLInputElement>(selector);
		box.value = value;
		box.dispatchEvent(new Event('input'));
		await settle();
	};
	const press = async (selector: string) => {
		at<HTMLButtonElement>(selector).click();
		await settle();
	};
	/** The record as somebody else left it meanwhile, read again while the page is open. */
	const readAgain = async (next: ShopDetailsView) => {
		queries.setQueryData(STOCK_KEYS.shopDetails, next);
		await settle();
	};
	const text = (selector: string) => at(selector)?.textContent?.replace(/\s+/g, ' ').trim();
	return { page: fixture.componentInstance, at, text, type, press, settle, readAgain, saveShopDetails, notifier };
}

describe('the details typed elsewhere', () => {
	it('are text with the page they are changed on, and no boxes', async () => {
		const { at, text } = await opened();
		const shown = ['gstin', 'legal_name', 'trade_name', 'address', 'state', 'pan'].map((id) => {
			const way = at(`#shop_${id}`).parentElement?.querySelector('a');
			return [text(`#shop_${id}`), way?.textContent?.trim(), way?.getAttribute('href')];
		});
		const company = ['Changed in Settings › Company', '/setting/company'];
		const registrations = ['Changed in Settings › GST registrations', '/setting/gst-registrations'];
		expect(shown).toEqual([
			['19AAPFS4821K1ZM', ...registrations],
			['K.R. Marketing', ...company],
			['Saha Textile', ...company],
			['14 Hazra Road, Kalighat, Kolkata 700026', 'Changed in Settings › Locations', '/setting/locations'],
			['West Bengal (19)', ...registrations],
			['AAPFS4821K', ...company],
		]);
		expect([...at('.mega-form').querySelectorAll('input, select, textarea')].map(({ id }) => id)).toEqual([
			'shop_phone',
			'shop_email',
		]);
		expect(text('#shop_details_history')).toContain('Anita Sen');
		expect(at('#shop_details_missing')).toBeNull();
	});

	it('are blank before they are typed there, and the page lists what is missing', async () => {
		const english = await opened(EMPTY);
		for (const id of ['gstin', 'legal_name', 'address', 'state', 'pan'])
			expect(english.text(`#shop_${id}`), id).toBe('');
		expect(english.text('#shop_details_missing')).toContain('GSTIN, Legal name and PIN code');
		const bengali = await opened(EMPTY, 'bn');
		expect(bengali.text('#shop_details_missing')).toMatch(/GSTIN, .+ (ও|এবং) .+/);
		expect(bengali.text('#shop_details_missing')).not.toContain('legal_name');
	});
});

describe('the phone and the email on documents', () => {
	it('may stay empty, and say what is wrong once they were left', async () => {
		expect(shopFormProblems({ phone: '', email: ' ' })).toEqual({});
		expect(shopFormProblems({ phone: '+91 33 4000 0000', email: 'accounts@shop.example.test' })).toEqual({});
		expect(shopFormProblems({ phone: 'call the office', email: 'accounts@shop' })).toEqual({
			phone: 'shop_phone_shape',
			email: 'invalid_email',
		});
		expect(shopFormProblems({ phone: '+91 33 4000 0000 1234 5678', email: '' }).phone).toBe('shop_phone_shape');
		const { at, type, press, saveShopDetails } = await opened();
		await type('#shop_phone', '4000');
		expect(at('.invalid-feedback')).toBeNull();
		at('#shop_phone').dispatchEvent(new Event('blur'));
		await type('#shop_email', 'accounts@shop');
		expect(at('#shop_phone').parentElement?.querySelector('.invalid-feedback')).not.toBeNull();
		expect(at<HTMLButtonElement>('#shop_details_save').disabled).toBe(true);
		await type('#shop_phone', '');
		// Save shows the one that was never left.
		await press('#shop_details_save');
		expect(at('#shop_email').parentElement?.querySelector('.invalid-feedback')).not.toBeNull();
		expect(saveShopDetails).not.toHaveBeenCalled();
		at('#shop_email').dispatchEvent(new Event('blur'));
	});

	it('are saved over the copy they were opened from, and nothing is sent while nothing changed', async () => {
		const { page, at, type, press, saveShopDetails, notifier } = await opened();
		await type('#shop_email', '  ');
		expect(at<HTMLButtonElement>('#shop_details_save').disabled).toBe(true);
		await page.save();
		expect(saveShopDetails).not.toHaveBeenCalled();
		await type('#shop_email', ' office@shop.example.test ');
		await press('#shop_details_save');
		expect(saveShopDetails).toHaveBeenCalledExactlyOnceWith({
			phone: '+91 33 4000 0000',
			email: 'office@shop.example.test',
			expectedUpdatedAt: '2026-12-31T10:40:00.000Z',
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('Shop details saved.');
		expect(at<HTMLInputElement>('#shop_email').value).toBe('office@shop.example.test');
		// The next save goes on from the page's own.
		await type('#shop_phone', '');
		await press('#shop_details_save');
		expect(saveShopDetails.mock.lastCall?.[0].expectedUpdatedAt).toBe('2026-12-31T11:00:00.000Z');
	});

	it('keep what was typed when somebody saved first, until Cancel shows what is saved now', async () => {
		const { at, text, type, press, readAgain, saveShopDetails } = await opened();
		saveShopDetails.mockReturnValue(
			throwError(() => refusedStep('details_changed', { name: 'Anita Sen', at: '2026-12-31T10:50:00.000Z' })),
		);
		await type('#shop_email', 'office@shop.example.test');
		await readAgain(view({ phone: '+91 33 4000 1111', updatedAt: '2026-12-31T10:50:00.000Z' }));
		expect(at<HTMLInputElement>('#shop_email').value).toBe('office@shop.example.test');
		await press('#shop_details_save');
		expect(saveShopDetails.mock.lastCall?.[0].expectedUpdatedAt).toBe('2026-12-31T10:40:00.000Z');
		expect(text('#shop_details_error')).toBeTruthy();
		expect(at<HTMLInputElement>('#shop_email').value).toBe('office@shop.example.test');
		await press('#shop_details_cancel');
		expect(at('#shop_details_error')).toBeNull();
		expect([at<HTMLInputElement>('#shop_phone').value, at<HTMLInputElement>('#shop_email').value]).toEqual([
			'+91 33 4000 1111',
			'',
		]);
		await type('#shop_email', 'office@shop.example.test');
		await press('#shop_details_save');
		expect(saveShopDetails.mock.lastCall?.[0].expectedUpdatedAt).toBe('2026-12-31T10:50:00.000Z');
	});
});

describe('the page as others see it', () => {
	it('is read only without Edit shop details (X04D)', async () => {
		const { page, at, text, saveShopDetails } = await opened(view({ canEdit: false, logoUrl: '/logo.svg' }));
		expect(text('#shop_details_read_only')).toContain('Read only.');
		expect(at<HTMLInputElement>('#shop_phone').readOnly).toBe(true);
		expect(at('#shop_details_save')).toBeNull();
		expect(at('#shop_gstin').parentElement?.querySelector('a')).not.toBeNull();
		expect(at('img')?.getAttribute('src')).toBe('/logo.svg');
		page.set('phone', '');
		await page.save();
		expect(saveShopDetails).not.toHaveBeenCalled();
	});

	it('says so when the details can’t be read, and nothing is typed into a page without them', async () => {
		const { page, at, saveShopDetails } = await opened(new Error('down'));
		expect(at('.alert-warning')).not.toBeNull();
		page.set('phone', '4000');
		page.cancel();
		await page.save();
		expect([page.form(), page.problems(), page.changed(), saveShopDetails.mock.calls.length]).toEqual([
			null,
			{},
			false,
			0,
		]);
		expect([page.facts(), page.missingText()]).toEqual([[], '']);
	});
});
