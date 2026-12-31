import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { ONCE_ITEM, ONCE_STEP } from '@core/interceptors/request-flags';

import { DocumentFormatService } from './document-format.service';
import { environment } from '../../../../public/environments/environment';

/** Signatures on document formats (payroll documents brief PD6, revisions 5–6): list, save and stamp. */
describe('the document format service’s signatures', () => {
	it('lists the saved signatures, saves a cut, and stamps one on a format', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const service = TestBed.inject(DocumentFormatService);
		const http = TestBed.inject(HttpTestingController);
		const base = `${environment.apiUrl}/admin/document-formats`;
		const answers: unknown[] = [];
		service.signatures().subscribe((list) => answers.push(list));
		http.expectOne((req) => req.method === 'GET' && req.url === `${base}/signatures`).flush({
			signatures: [],
			mayChange: true,
		});
		service.saveSignature({ png: 'QUJD', name: 'Moulik Patra', title: '' }).subscribe((row) => answers.push(row));
		const save = http.expectOne((req) => req.method === 'POST' && req.url === `${base}/signatures`);
		expect(save.request.body).toEqual({ png: 'QUJD', name: 'Moulik Patra', title: '' });
		// Known by its picture until the page closes: stamping it comes after.
		expect([save.request.context.get(ONCE_ITEM), save.request.context.get(ONCE_STEP)]).toEqual(['QUJD', true]);
		save.flush({ id: 'dsg_a' });
		service
			.useSignature('fmt/1', { blockId: 'signature', signatureId: 'dsg_a' })
			.subscribe((format) => answers.push(format));
		http.expectOne((req) => req.method === 'PUT' && req.url === `${base}/fmt%2F1/signature`).flush({ id: 'fmt/1' });
		expect(answers).toEqual([{ signatures: [], mayChange: true }, { id: 'dsg_a' }, { id: 'fmt/1' }]);
		http.verify();
	});
});
