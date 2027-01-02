import { createServer } from 'node:http';

import { HttpClient, HttpErrorResponse, provideHttpClient, withXhr } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AddressInfo } from 'node:net';

/** The set-up every spec starts with: a request nobody answers ends at once, also with a server running on its address. */
describe('a request a spec gave no answer to', () => {
	let asked = 0;
	const server = createServer((_request, response) => {
		asked += 1;
		response.setHeader('access-control-allow-origin', '*').end('{}');
	});
	beforeEach(async () => {
		asked = 0;
		await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
	});
	afterEach(() => new Promise((closed) => server.close(closed)));

	for (const { way, features } of [
		{ way: 'as the admin sends it', features: [] },
		{ way: 'sent with XMLHttpRequest', features: [withXhr()] },
	])
		it(`fails as with no network, and the server hears nothing: ${way}`, async () => {
			TestBed.configureTestingModule({ providers: [provideHttpClient(...features)] });
			const { port } = server.address() as AddressInfo;
			const answer = firstValueFrom(TestBed.inject(HttpClient).get(`http://127.0.0.1:${port}/`));
			const refused = await answer.catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(HttpErrorResponse);
			expect((refused as HttpErrorResponse).status).toBe(0);
			expect(asked).toBe(0);
		});
});
