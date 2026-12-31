import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { type Observable } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { PAYROLL_KEYS, PayrollGateway } from './payroll.gateway';

describe('the payroll gateway: rules, structures, payslips, returns and advances (accounts brief S1, S4, S6, S7, S9)', () => {
	it('names the new query keys', () => {
		expect([PAYROLL_KEYS.rules, PAYROLL_KEYS.structures, PAYROLL_KEYS.statutory, PAYROLL_KEYS.advances]).toEqual([
			['payroll', 'rules'],
			['payroll', 'structures'],
			['payroll', 'statutory'],
			['payroll', 'advances'],
		]);
		expect(PAYROLL_KEYS.ptYearCap('2027-04-01')).toEqual(['payroll', 'pt-year-cap', '2027-04-01']);
		expect(PAYROLL_KEYS.schemes('2026-11')).toEqual(['payroll', 'schemes', '2026-11']);
		expect(PAYROLL_KEYS.payslip('2026-11', 'e1')).toEqual(['payroll', 'payslip', '2026-11', 'e1']);
		expect(PAYROLL_KEYS.advance('e1')).toEqual(['payroll', 'advance', 'e1']);
	});

	it('calls each new route with its body', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(PayrollGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/payroll/`;
		const body = { b: 1 } as never;
		const calls: [() => unknown, string, string, unknown][] = [
			[() => gateway.rules(), 'GET', 'rules', null],
			[() => gateway.addRules(body), 'POST', 'rules', body],
			[() => gateway.ptYearCap('2027-04-01'), 'GET', 'rules/pt-year-cap?on=2027-04-01', null],
			[() => gateway.schemes('2026-11'), 'GET', 'schemes/2026-11', null],
			[() => gateway.structures(), 'GET', 'structures', null],
			[() => gateway.previewStructure(body), 'POST', 'structures/preview', body],
			[() => gateway.createStructure(body, 'structure 1'), 'POST', 'structures', body],
			[() => gateway.updateStructure('s/1', body), 'PUT', 'structures/s%2F1', body],
			[() => gateway.payslip('2026-11', 'e/1'), 'GET', 'runs/2026-11/payslips/e%2F1', null],
			[() => gateway.statutory(), 'GET', 'statutory', null],
			[() => gateway.statutoryFile('pf', '2026-11'), 'GET', 'statutory/pf/2026-11/file', null],
			[() => gateway.markFiled('tds', '2026-10', body), 'POST', 'statutory/tds/2026-10/filed', body],
			[() => gateway.advances(), 'GET', 'advances', null],
			[() => gateway.advance('e/1'), 'GET', 'advances/e%2F1', null],
			[() => gateway.giveAdvance('e/1', body), 'POST', 'advances/e%2F1', body],
		];
		for (const [call, method, path, sent] of calls) {
			(call() as { subscribe: () => void }).subscribe();
			const request = http.expectOne((req) => req.method === method && req.urlWithParams === api + path);
			expect(request.request.body).toEqual(sent);
			request.flush({});
		}
		http.verify();
	});

	it('leaves the words for a save that failed to its page', () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(PayrollGateway);
		const http = TestBed.inject(HttpTestingController);
		const body = {} as never;
		const saves: Observable<unknown>[] = [
			gateway.createEmployee(body),
			gateway.updateEmployee('e1', body),
			gateway.reviseSalary('e1', body),
			gateway.saveIncrementPlan(body),
			gateway.acceptIncrements(body),
			gateway.keepFigures('2026-11', ['e1']),
			gateway.addRules(body),
			gateway.createStructure(body, 'structure 1'),
			gateway.updateStructure('s1', body),
			gateway.markFiled('pf', '2026-11', body),
			gateway.giveAdvance('e1', body),
		];
		for (const save of saves) save.subscribe();
		const sent = http.match(() => true).map(({ request }) => request);
		expect(sent).toHaveLength(saves.length);
		expect(sent.filter(({ context }) => !context.get(QUIET_ERRORS)).map(({ url }) => url)).toEqual([]);
	});
});
