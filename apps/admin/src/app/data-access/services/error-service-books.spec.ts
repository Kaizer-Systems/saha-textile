import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, describe, expect, it } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { DAY_REFUSED_SAID, dayRefused } from '@core/date-rules/day-refused.testing';
import { setDateLanguage } from '@core/i18n/date-language';

import { ErrorService } from './error.service';

/** Whatever language a case spoke, the next one reads dates in English. */
afterEach(() => setDateLanguage('en'));

/** A step the books refused shows in words in the error notice (Postings and Convert brief AP2). */
describe('the error notice for a books refusal', () => {
	it('puts a books code in words, and leaves other messages as they came', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				TranslocoTestingModule.forRoot({
					langs: { en: { books_no_bank_received_by_bank: 'Set a bank account first.' } },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
		});
		const service = TestBed.inject(ErrorService);
		const refused = (message: string) => ({ error: { error: { issues: [{ code: message, message }] } } });
		expect(service.getClientErrorMessage(refused('money_lands_not_set:received_by_bank'))).toBe(
			'Set a bank account first.',
		);
		expect(service.getClientErrorMessage({ error: { code: 'x', message: 'Readable' } })).toBe('Readable');
		// A sentence beside the code: the code is what is looked up, for the books and for a record that isn't there.
		const beside = (code: string) => ({ error: { error: { issues: [{ code, message: 'In English' }] } } });
		expect(service.getClientErrorMessage(beside('books_need_a_location'))).toBe('books_need_a_location');
		expect(service.getClientErrorMessage(beside('voucher_not_found'))).toBe('location_problem_not_found');
	});

	it('puts the codes of the cash pages, the counter and a bill already in the books in words', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				TranslocoTestingModule.forRoot({
					langs: {
						en: {
							cash_problem_cash_box_none_here: 'There is no cash box here.',
							cash_problem_cash_box_short_asked: 'The box holds {{holds}}, and {{asked}} was asked.',
							counter_problem_line_out_of_stock: '{{sku}} is out of stock here.',
							counter_problem_cash_handed_short: 'Less cash than the bill.',
							bill_seen_meanwhile: 'Someone saved this bill just now.',
							pbk_problem_leaf_used: '{{number}} is on order {{order}}.',
						},
					},
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
		});
		const service = TestBed.inject(ErrorService);
		const said = (code: string, params = {}) =>
			service.getClientErrorMessage({ error: { error: { issues: [{ code, message: code, params }] } } });
		expect([
			said('cash_box_none_here'),
			said('cash_box_short_by', { holdsINR: 1200, askedINR: 1500 }),
			said('counter_line_problem:out_of_stock:TNT'),
			said('cash_handed_short'),
			said('bill_seen_meanwhile'),
			said('leaf_used', { number: 'HB/0041', order: 'ST-9' }),
		]).toEqual([
			'There is no cash box here.',
			'The box holds ₹1,200, and ₹1,500 was asked.',
			'TNT is out of stock here.',
			'Less cash than the bill.',
			'Someone saved this bill just now.',
			'HB/0041 is on order ST-9.',
		]);
	});

	it.each(['en', 'bn'] as const)('says why a day is refused, and which days work, in %s', (lang) => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })] });
		const words = speak(lang);
		expect(
			TestBed.inject(ErrorService).getClientErrorMessage(dayRefused('purchasePayment.paidOn', 'paid_in_future')),
		).toBe(`${words['date_field_purchasePayment_paidOn']} ${DAY_REFUSED_SAID[lang]}`);
	});

	it.each(['en', 'bn'] as const)('says what keeps a category from being deleted, in %s', (lang) => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })] });
		const words = speak(lang);
		const said = (code: string, params = {}) =>
			TestBed.inject(ErrorService).getClientErrorMessage({
				error: { error: { issues: [{ code, message: 'In English', params }] } },
			});
		const names = 'Silk, Cotton';
		const refused = said('category_is_second_parent', { names });
		expect(refused).toBe(words['prod_problem_category_is_second_parent']!.replace('{{names}}', names));
		// It names the field as its form does.
		expect(refused).toContain(`“${words['also_appears_under']}”`);
		for (const code of ['category_has_children', 'category_has_products', 'product_category_missing'])
			expect(said(code)).toBe(words[`prod_problem_${code}`]);
		const named = said('category_in_use', { kind: 'coupon', names: 'SILK10', resting: 1 });
		const resting = words['category_use_resting']!.replace('{{use}}', `${words['tag_use_coupon']}: SILK10`);
		expect(named).toBe(words['prod_problem_category_in_use']!.replace('{{uses}}', resting));
	});

	it.each(['en', 'bn'] as const)('says what became of a form that was saved already, in %s', (lang) => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })] });
		const words = speak(lang);
		const said = (code: string, params = {}) =>
			TestBed.inject(ErrorService).getClientErrorMessage({
				error: { error: { issues: [{ code, message: 'In English', params }] } },
			});
		const saved = said('once_saved_already', { number: 'PO-0012' });
		expect(saved).toBe(words['refused_once_saved_already']!.replaceAll('{{number}}', 'PO-0012'));
		expect(saved).toContain('PO-0012');
		for (const code of ['key_missing', 'saved_already_unnumbered', 'saved_removed', 'still_saving'])
			expect(said(`once_${code}`)).toBe(words[`refused_once_${code}`]);
	});

	it('names a country we don’t offer in the page’s language', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				TranslocoTestingModule.forRoot({
					langs: {
						bn: {
							country_not_offered: 'দেশ: {{country}}',
							prod_problem_product_no_price: 'দাম নেই',
							order_settings_unreadable: 'পড়া যাচ্ছে না: {{setting}}',
						},
					},
					translocoConfig: { availableLangs: ['bn'], defaultLang: 'bn' },
					preloadLangs: true,
				}),
			],
		});
		const issue = { code: 'country_not_offered', params: { country: 'San Marino', countryCode: 'SM' } };
		const refused = { error: { error: { issues: [issue] } } };
		const sanMarino = new Intl.DisplayNames(['bn'], { type: 'region' }).of('SM');
		const service = TestBed.inject(ErrorService);
		expect(service.getClientErrorMessage(refused)).toBe(`দেশ: ${sanMarino}`);
		expect(service.getClientErrorMessage({ error: { error: { issues: [{ code: 'product_no_price' }] } } })).toBe(
			'দাম নেই',
		);
		const unread = { code: 'order_settings_unreadable', params: { setting: 'paymentLinkDays' } };
		expect(service.getClientErrorMessage({ error: { error: { issues: [unread] } } })).toBe(
			'পড়া যাচ্ছে না: paymentLinkDays',
		);
	});

	it('puts a books code in words too when the answer comes without the request around it', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				TranslocoTestingModule.forRoot({
					langs: { en: { books_need_a_location: 'Choose the location first.' } },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
		});
		const service = TestBed.inject(ErrorService);
		expect(service.getClientErrorMessage({ code: 'validation_failed', message: 'books_need_a_location' })).toBe(
			'Choose the location first.',
		);
	});

	it('shows the code as it came where no translations are loaded', () => {
		TestBed.resetTestingModule();
		const service = TestBed.inject(ErrorService);
		expect(service.getClientErrorMessage({ error: { code: 'x', message: 'books_need_a_location' } })).toBe(
			'books_need_a_location',
		);
		expect(service.getClientErrorMessage(null)).toBe('Something went wrong. Please try again.');
	});
});
