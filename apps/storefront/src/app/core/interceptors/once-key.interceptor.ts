import { HttpEvent, HttpEventType, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { ONCE_KEY_HEADER_NAME } from '@saha-textile/http-transport';
import { Observable, tap } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';

import { OnceForms } from './once-forms';

/**
 * Puts the form's once-only key on every POST to our API, so a question, a review, an address or a message is saved once
 * however often it is sent: the button pressed twice, or again after the answer got lost. A call that adds nothing ignores
 * it. No form has a line for it.
 *
 * It stands first, above the sign-in's interceptor: what that one sends again is the same save, and carries the same key.
 */
@Injectable()
export class OnceKeyInterceptor implements HttpInterceptor {
	private readonly forms = inject(OnceForms);

	intercept<T>(request: HttpRequest<T>, next: HttpHandler): Observable<HttpEvent<T>> {
		if (request.method !== 'POST' || !request.url.startsWith(runtimeConfig.apiUrl)) return next.handle(request);
		const body = request.serializeBody();
		const save = this.forms.keys.take({
			address: request.urlWithParams,
			contents: body === null || typeof body === 'string' ? String(body) : null,
		});
		return next.handle(request.clone({ setHeaders: { [ONCE_KEY_HEADER_NAME]: save.header } })).pipe(
			tap((event) => {
				if (event.type === HttpEventType.Response) save.done();
			}),
		);
	}
}
