import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { DateRulesGateway } from './date-rules.gateway';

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
