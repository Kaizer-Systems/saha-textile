import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { PAYROLL_KEYS, PayrollGateway } from './payroll.gateway';

describe('the payroll gateway (accounts brief S)', () => {
	it('names its query keys after what they read', () => {
		expect([PAYROLL_KEYS.all, PAYROLL_KEYS.employees, PAYROLL_KEYS.runs]).toEqual([
			['payroll'],
			['payroll', 'employees'],
			['payroll', 'runs'],
		]);
		expect(PAYROLL_KEYS.attendance('2026-11')).toEqual(['payroll', 'attendance', '2026-11']);
		expect(PAYROLL_KEYS.run('2026-11')).toEqual(['payroll', 'run', '2026-11']);
	});

	it('calls each payroll route', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(PayrollGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/payroll/`;
		const calls: [() => unknown, string, string, unknown][] = [
			[() => gateway.employees(), 'GET', 'employees', null],
			[() => gateway.createEmployee({ name: 'Asha' } as never), 'POST', 'employees', { name: 'Asha' }],
			[() => gateway.updateEmployee('e/1', { version: 2 } as never), 'PUT', 'employees/e%2F1', { version: 2 }],
			[() => gateway.attendance('2026-11'), 'GET', 'attendance/2026-11', null],
			[
				() => gateway.saveAttendance('2026-11', { lock: true } as never),
				'PUT',
				'attendance/2026-11',
				{ lock: true },
			],
			[() => gateway.runs(), 'GET', 'runs', null],
			[() => gateway.run('2026-11'), 'GET', 'runs/2026-11', null],
			[() => gateway.prepare('2026-11'), 'POST', 'runs/2026-11', {}],
			[
				() => gateway.step('2026-11', { to: 'approved', version: 1 }),
				'POST',
				'runs/2026-11/step',
				{ to: 'approved', version: 1 },
			],
			[
				() => gateway.undoAdvance('e/1', 'adv_1', { reason: 'Entered twice' }),
				'POST',
				'advances/e%2F1/adv_1/undo',
				{ reason: 'Entered twice' },
			],
		];
		for (const [call, method, path, body] of calls) {
			(call() as { subscribe: () => void }).subscribe();
			const request = http.expectOne((req) => req.method === method && req.urlWithParams === api + path);
			expect(request.request.body).toEqual(body);
			request.flush({});
		}
		http.verify();
	});

	it('calls the routes of logins, statutory payments, undos and money paid over, and leaves each refusal to its page', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(PayrollGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/payroll/`;
		const undo = { reason: 'Entered twice', version: 3 };
		const challan = { reason: 'Entered twice', reference: 'CRN-11', stateCode: null };
		const paid = { paidOn: '2026-12-10', reference: 'CRN-11' } as never;
		const back = { how: 'received' } as never;
		// `quiet`: the page says a failure in its own place, so no general message is shown beside it.
		const calls: [() => unknown, string, string, unknown, quiet: boolean][] = [
			[() => gateway.employeeLogins(), 'GET', 'employees/logins', null, true],
			[() => gateway.openingPay(), 'GET', 'opening-pay', null, true],
			[() => gateway.undoPosting('2026-11', undo), 'POST', 'runs/2026-11/posting/undo', undo, true],
			[
				() => gateway.undoStatutoryPayment('pf', '2026-11', challan),
				'POST',
				'statutory/pf/2026-11/paid/undo',
				challan,
				true,
			],
			[() => gateway.payStatutory('esi', '2026-11', paid), 'POST', 'statutory/esi/2026-11/paid', paid, true],
			[() => gateway.statutoryLate('2026-27'), 'GET', 'statutory/late?year=2026-27', null, false],
			[() => gateway.overpayments(), 'GET', 'overpayments', null, false],
			[
				() => gateway.recordOverpayment('2026-11', 'e/1', undo as never),
				'POST',
				'overpayments/2026-11/e%2F1',
				undo,
				true,
			],
			[() => gateway.settleOverpayment('e/1', back), 'POST', 'overpayments/settle/e%2F1', back, true],
		];
		for (const [call, method, path, body, quiet] of calls) {
			(call() as { subscribe: () => void }).subscribe();
			const { request } = http.expectOne((req) => req.method === method && req.urlWithParams === api + path);
			expect([path, request.body, request.context.get(QUIET_ERRORS)]).toEqual([path, body, quiet]);
		}
		http.verify();
	});
});
