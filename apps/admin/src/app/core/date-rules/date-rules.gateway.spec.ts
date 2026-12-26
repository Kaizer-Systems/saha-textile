import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { DateRulesGateway } from './date-rules.gateway';

import type { DateRulesWrite } from '@saha-textile/contracts';

describe('the read of a date’s limits', () => {
	it('asks for the field and its record, leaving out what there is none of', () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		TestBed.inject(DateRulesGateway)
			.bounds({ field: 'order.deliveredOn', record: 'ord_1', row: undefined })
			.subscribe();
		const { request } = http.expectOne((sent) => sent.url.endsWith('/admin/date-rules/bounds'));
		expect(request.params.toString()).toBe('field=order.deliveredOn&record=ord_1');
		http.verify();
	});
});

describe('the read of the ages for work', () => {
	it('goes to the employees’ own address', () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		TestBed.inject(DateRulesGateway).employeeDayRules().subscribe();
		const http = TestBed.inject(HttpTestingController);
		http.expectOne(({ method, url }) => method === 'GET' && url.endsWith('/admin/payroll/employees/day-rules'));
		http.verify();
	});
});

describe('the settings of the date rules', () => {
	it('are read and saved at the page’s own address', () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		const gateway = TestBed.inject(DateRulesGateway);
		gateway.settings().subscribe();
		gateway.saveSettings({ revision: 3 } as DateRulesWrite).subscribe();
		const asked = http.match((sent) => sent.url.endsWith('/admin/settings/date-rules'));
		expect(asked.map(({ request }) => [request.method, request.body])).toEqual([
			['GET', null],
			['PUT', { revision: 3 }],
		]);
		http.verify();
	});
});
