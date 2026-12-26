import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';

import { PAYROLL_KEYS, PayrollGateway } from './payroll.gateway';

/** The year's statutory bonus (brief 25 BN1): read per year, paid in parts, each part undone. */

describe('the payroll gateway’s bonus', () => {
	it('keys a year’s bonus under payroll', () => {
		expect(PAYROLL_KEYS.bonus('2026-27')).toEqual(['payroll', 'bonus', '2026-27']);
	});

	it('reads a year’s bonus pays what is left from a bank on a day, and undoes a payment', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(PayrollGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/payroll/bonus/2026-27`;
		gateway.bonusYear('2026-27').subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === api).flush({});
		const write = { requestKey: 'bonus-form-1', bankLedgerId: 'hdfc', paidOn: '2027-04-07', restPaise: 700_000 };
		gateway.payBonus('2026-27', write).subscribe();
		const pay = http.expectOne((req) => req.method === 'POST' && req.urlWithParams === `${api}/pay`);
		expect(pay.request.body).toEqual(write);
		pay.flush({});
		const undo = { paymentId: 'bonus-form-1', reason: 'Paid from the wrong bank' };
		gateway.undoBonus('2026-27', undo).subscribe();
		const undone = http.expectOne((req) => req.method === 'POST' && req.urlWithParams === `${api}/undo`);
		expect(undone.request.body).toEqual(undo);
		undone.flush({});
		http.verify();
	});
});
