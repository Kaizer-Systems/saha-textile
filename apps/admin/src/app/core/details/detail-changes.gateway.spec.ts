import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { beforeEach, expect, it } from 'vitest';

import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { DetailChangesGateway } from './detail-changes.gateway';

/** What a changed detail would do: two reads, whose failures the window says itself. */
let gateway: DetailChangesGateway;
let http: HttpTestingController;
beforeEach(() => {
	TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
	gateway = TestBed.inject(DetailChangesGateway);
	http = TestBed.inject(HttpTestingController);
});

it('asks what a change would do, with the day and the State only where there is one', async () => {
	const all = firstValueFrom(
		gateway.view({ kind: 'business', id: 'b 1' }, { on: '2027-01-02', stateCode: '18', registered: false }),
	);
	const one = http.expectOne((request) => request.url.endsWith('/admin/detail-changes/business/b%201'));
	expect(one.request.params.toString()).toBe('on=2027-01-02&stateCode=18&registered=false');
	expect(one.request.context.get(QUIET_ERRORS)).toBe(true);
	one.flush({ issued: 3 });
	expect(await all).toEqual({ issued: 3 });

	const plain = firstValueFrom(gateway.view({ kind: 'company', id: 'company' }, {}));
	const two = http.expectOne((request) => request.url.endsWith('/admin/detail-changes/company/company'));
	expect(two.request.params.toString()).toBe('');
	two.flush({ issued: 0 });
	expect(await plain).toEqual({ issued: 0 });
	http.verify();
});

it('reads the papers a page at a time', async () => {
	const read = firstValueFrom(gateway.papers({ kind: 'location', id: 'l1' }, 2));
	const one = http.expectOne((request) => request.url.endsWith('/admin/detail-changes/location/l1/papers'));
	expect([one.request.params.toString(), one.request.context.get(QUIET_ERRORS)]).toEqual(['page=2', true]);
	one.flush({ items: [], more: false });
	expect(await read).toEqual({ items: [], more: false });
	http.verify();
});
