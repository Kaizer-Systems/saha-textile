import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { GstReturnsGateway } from './gst-returns.gateway';

/** Audit V-01: the credit a GSTIN's first GSTR-3B here starts from, read beside our books and recorded. */

describe('the first GSTR-3B’s opening credit', () => {
	it('is read for one GSTIN and month, and recorded at the same address', async () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(GstReturnsGateway);
		const http = TestBed.inject(HttpTestingController);
		const view = { first: true, books: null, booksOn: null, record: null };
		const read = firstValueFrom(gateway.opening({ gstRegistrationId: 'gst_wb', month: '2026-04' }));
		const asked = http.expectOne((r) => r.url.endsWith('/admin/accounts/gst/opening') && r.method === 'GET');
		expect(asked.request.params.get('gstRegistrationId')).toBe('gst_wb');
		expect(asked.request.params.get('month')).toBe('2026-04');
		asked.flush(view);
		expect(await read).toEqual(view);
		const write = { gstRegistrationId: 'gst_wb', month: '2026-04' } as Parameters<typeof gateway.recordOpening>[0];
		const saved = firstValueFrom(gateway.recordOpening(write));
		const sent = http.expectOne((r) => r.url.endsWith('/admin/accounts/gst/opening') && r.method === 'POST');
		expect(sent.request.body).toEqual(write);
		sent.flush(view);
		expect(await saved).toEqual(view);
		http.verify();
	});
});
