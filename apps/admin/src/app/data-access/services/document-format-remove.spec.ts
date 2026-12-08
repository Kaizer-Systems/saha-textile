import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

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
});
