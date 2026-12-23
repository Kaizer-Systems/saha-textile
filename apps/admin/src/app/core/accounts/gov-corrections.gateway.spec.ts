import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { GOV_CORRECTION_KEYS, GovCorrectionsGateway, govCorrectionProblemKey } from './gov-corrections.gateway';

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
