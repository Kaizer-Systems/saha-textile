import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { expect, it } from 'vitest';

import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { CompanyGateway } from './company.gateway';

import type { CompanyProfileWrite, DetailChange } from '@saha-textile/contracts';

it.each([
	['saveProfile', '/admin/company'],
	['saveWithBooks', '/admin/company/with-books'],
] as const)('%s sends the copy read, and how a name was changed only when that was asked', async (save, path) => {
	TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
	const gateway = TestBed.inject(CompanyGateway);
	const http = TestBed.inject(HttpTestingController);
	const profile = { legalName: 'Saha Textile' } as CompanyProfileWrite;
	const copy = '2027-01-02T05:00:00.000Z';
	const change: DetailChange = {
		kind: 'day',
		on: '2027-01-02',
		reason: '',
		take: [],
		leave: [],
		putRight: [],
		sendAgain: [],
	};
	for (const [answered, body] of [
		[null, { profile, expectedUpdatedAt: copy }],
		[change, { profile, expectedUpdatedAt: copy, change }],
	] as const) {
		const done = firstValueFrom(answered ? gateway[save](profile, copy, answered) : gateway[save](profile, copy));
		const sent = http.expectOne((request) => request.url.endsWith(path));
		expect([sent.request.method, sent.request.body, sent.request.context.get(QUIET_ERRORS)]).toEqual([
			'PUT',
			body,
			true,
		]);
		sent.flush({ legalName: 'Saha Textile' });
		expect(await done).toEqual({ legalName: 'Saha Textile' });
	}
	http.verify();
});
