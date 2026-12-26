import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';

import { setDateLanguage } from '@core/i18n/date-language';

import { refused, speak } from './cash-short.testing';
import {
	GOV_CORRECTION_KEYS,
	GovCorrectionsGateway,
	govCorrectionProblemKey,
	govCorrectionRefusal,
} from './gov-corrections.gateway';

/** Accounts › Government corrections (E7): the register's calls and its refusals' words. */
describe('the government corrections gateway', () => {
	it('lists, reads, records, changes, pays and decides at the register’s paths', async () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(GovCorrectionsGateway);
		const http = TestBed.inject(HttpTestingController);
		const base = '/admin/accounts/gov-corrections';
		const calls: [Promise<unknown>, string, string][] = [
			[firstValueFrom(gateway.list({ filter: 'open', page: 2 })), 'GET', base],
			[firstValueFrom(gateway.get('gc 1')), 'GET', `${base}/gc%201`],
			[firstValueFrom(gateway.record({} as never)), 'POST', base],
			[firstValueFrom(gateway.edit('gc_1', {} as never)), 'PUT', `${base}/gc_1`],
			[firstValueFrom(gateway.pay('gc_1', {} as never)), 'POST', `${base}/gc_1/payments`],
			[firstValueFrom(gateway.decide('gc_1', {} as never)), 'POST', `${base}/gc_1/decision`],
		];
		for (const [, method, path] of calls) {
			const request = http.expectOne((r) => r.url.endsWith(path) && r.method === method);
			if (path === base && method === 'GET') expect(request.request.params.get('filter')).toBe('open');
			request.flush({});
		}
		await Promise.all(calls.map(([call]) => call));
		http.verify();
		expect(GOV_CORRECTION_KEYS.one('gc_1')).toEqual(['gov-corrections', 'gc_1']);
		expect(GOV_CORRECTION_KEYS.list({ filter: 'all' })).toEqual(['gov-corrections', 'list', { filter: 'all' }]);
	});

	it('words the register’s refusals, the books’ refusals, and leaves the rest as they came', () => {
		expect(govCorrectionProblemKey('gc_over_demand')).toBe('govc_problem_gc_over_demand');
		expect(govCorrectionProblemKey('gov_correction_changed')).toBe('govc_problem_gov_correction_changed');
		expect(govCorrectionProblemKey('payment_choose_bank_ledger')).toBe('govc_problem_payment_choose_bank_ledger');
		expect(govCorrectionProblemKey('location_out_of_scope')).toBe('govc_problem_location_out_of_scope');
		expect(govCorrectionProblemKey('voucher_problem:period_locked')).toBe('govc_problem_voucher');
		expect(govCorrectionProblemKey('Something else')).toBeNull();
	});
});

describe('a refused correction in the reader’s words', () => {
	afterEach(() => setDateLanguage('en'));

	/** The financial year 2026-27, sent in December 2026. */
	const RUNNING = refused('gc_period_running', {
		field: 'govCorrection.year',
		why: 'not_ended',
		sent: '2026-27',
		boundary: '2025-26',
		last: '2025-26',
		today: '2026-12-26', // law-values:allow an example day for specs
	});

	it('says how a notice about part of a running year is entered, in both languages', () => {
		TestBed.configureTestingModule({ imports: [TranslocoTestingModule.forRoot({ langs: { en: {}, bn: {} } })] });
		const transloco = TestBed.inject(TranslocoService);
		const said = {
			en: 'Financial year 2026-27 is not over yet. For a notice about part of it, choose “A month” under Belongs to, then the month the notice is about. Choose a year up to 2025-26.',
			bn: 'অর্থবর্ষ 2026-27 এখনও শেষ হয়নি। নোটিস এর কোনও অংশের হলে “কোন সময়ের” ঘরে “একটি মাস” বেছে নিয়ে নোটিসটা যে মাসের, সেই মাস দিন। 2025-26 বা তার আগের একটি বছর বেছে নিন।',
		} as const;
		for (const lang of ['en', 'bn'] as const) {
			const words = speak(lang);
			expect(govCorrectionRefusal(RUNNING, transloco)).toBe(said[lang]);
			// The way out names the list and its choice as the form writes them.
			for (const key of ['govc_belongs_to', 'govc_period_kind_month']) expect(said[lang]).toContain(words[key]);
		}
	});

	it('says the register’s own refusals, and what the server said when it has no words for it', () => {
		TestBed.configureTestingModule({ imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })] });
		const transloco = TestBed.inject(TranslocoService);
		const words = speak('en');
		expect(govCorrectionRefusal(refused('gc_demand_empty'), transloco)).toBe(words['govc_problem_gc_demand_empty']);
		expect(govCorrectionRefusal(refused('Something broke'), transloco)).toBe('Something broke');
		expect(govCorrectionRefusal(new Error('offline'), transloco)).toBe(words['ord_action_failed']);
	});
});
