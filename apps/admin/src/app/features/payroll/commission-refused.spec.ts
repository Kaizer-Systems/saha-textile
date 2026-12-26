import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { refusedScreen, refusedStep, said } from '@core/accounts/refused-screen.testing';
import { CommissionGateway } from '@core/commission/commission.gateway';

import { CommissionPage } from './commission-page';

/** Print refused on Sales commission: the notice says why, in the shipped words of both languages. */
describe.each(['en', 'bn'] as const)('commission statements that can’t be printed, in %s', (lang) => {
	const none = convertToParamMap({});
	const route = { paramMap: of(none), queryParamMap: of(none), snapshot: { data: {} } };
	const printed = async (error: unknown) => {
		const { page, notices } = refusedScreen(CommissionPage, lang, error, {
			gateways: [[CommissionGateway, { month: () => of({ rows: [] }) }]],
			providers: [{ provide: ActivatedRoute, useValue: route }],
		});
		await page.print();
		return notices;
	};

	it('says that nobody in reach has earned a commission, and anything else in general', async () => {
		const words = said(lang, 'scm_err_commission_statement_none');
		expect(await printed(refusedStep('commission_statement_none'))).toEqual([words]);
		expect(words).not.toBe('scm_err_commission_statement_none');
		expect(await printed(refusedStep('unheard_of'))).toEqual([said(lang, 'payroll_problem_failed')]);
	});
});
