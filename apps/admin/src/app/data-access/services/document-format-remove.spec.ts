import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { ONCE_ITEM, QUIET_ERRORS } from '@core/interceptors/request-flags';

import { DocumentFormatService } from './document-format.service';
import { environment } from '../../../../public/environments/environment';

/** Deleting a document format not in use (brief 26 N12). */

describe('the document format service’s delete', () => {
	it('deletes the format named', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const service = TestBed.inject(DocumentFormatService);
		const http = TestBed.inject(HttpTestingController);
		let answer: unknown;
		service.remove('fmt/1').subscribe((done) => (answer = done));
		http.expectOne(
			(req) =>
				req.method === 'DELETE' && req.urlWithParams === `${environment.apiUrl}/admin/document-formats/fmt%2F1`,
		).flush({ done: true });
		expect(answer).toEqual({ done: true });
		http.verify();
	});

	it('names a new layout by its document and its name, so the next one is not taken for the last sent again', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		TestBed.inject(DocumentFormatService).create({ doc: 'taxInvoice', from: 'ours', name: 'Festive' }).subscribe();
		const { request } = TestBed.inject(HttpTestingController).expectOne((req) => req.method === 'POST');
		expect(request.context.get(ONCE_ITEM)).toBe('taxInvoice/Festive');
	});

	it('asks every step of its own address, and leaves what was refused for the page to say', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const service = TestBed.inject(DocumentFormatService);
		const http = TestBed.inject(HttpTestingController);
		const body = { blocks: [] } as never;
		const calls: [call: () => { subscribe: () => unknown }, method: string, path: string, sent: unknown][] = [
			[() => service.one('fmt/1'), 'GET', '/fmt%2F1', null],
			[() => service.create(body), 'POST', '', body],
			[() => service.save('fmt/1', body), 'PUT', '/fmt%2F1', body],
			[() => service.duplicate('fmt/1'), 'POST', '/fmt%2F1/duplicate', {}],
			[() => service.switchOn('fmt/1'), 'POST', '/fmt%2F1/switch-on', {}],
			[() => service.switchOff('fmt/1'), 'POST', '/fmt%2F1/switch-off', {}],
			[() => service.preview('fmt/1', body), 'POST', '/fmt%2F1/preview', body],
			[() => service.pdf('fmt/1'), 'GET', '/fmt%2F1/pdf', null],
			[() => service.draftPdf('fmt/1', body), 'POST', '/fmt%2F1/pdf', body],
		];
		for (const [call, method, path, sent] of calls) {
			call().subscribe();
			const { request } = http.expectOne(
				(req) => req.method === method && req.url === `${environment.apiUrl}/admin/document-formats${path}`,
			);
			expect([path, request.body, request.context.get(QUIET_ERRORS)]).toEqual([path, sent, true]);
		}
	});
});
