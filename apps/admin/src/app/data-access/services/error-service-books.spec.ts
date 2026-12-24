import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { ErrorService } from './error.service';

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
		]).toEqual([
			'There is no cash box here.',
			'The box holds ₹1,200, and ₹1,500 was asked.',
			'TNT is out of stock here.',
			'Less cash than the bill.',
			'Someone saved this bill just now.',
		]);
	});

	it('shows the code as it came where no translations are loaded', () => {
		TestBed.resetTestingModule();
		const service = TestBed.inject(ErrorService);
		expect(service.getClientErrorMessage({ error: { code: 'x', message: 'books_need_a_location' } })).toBe(
			'books_need_a_location',
		);
	});
});
