import { HttpEvent, HttpEventType, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { ONCE_KEY_HEADER_NAME } from '@saha-textile/http-transport';
import { Observable, tap } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';

import { OnceForms } from './once-forms';
import { ONCE_ITEM, ONCE_STEP } from './request-flags';

/** What a form saves with: a new record goes by POST, and by PUT where one address saves a new one and a changed one alike. */
const SAVES = new Set(['POST', 'PUT']);

/**
 * Puts the form's once-only key on every save to our API, so whatever a form adds is added once however often it is sent:
 * Save pressed twice, or again after the answer got lost. A save that adds nothing ignores it. No form has a line for it.
 *
 * It stands first, above the sign-in's interceptor and the one that asks for a cash sheet's reason: what they send again is
 * the same save, and carries the same key.
 */
@Injectable()
export class OnceKeyInterceptor implements HttpInterceptor {
	private readonly forms = inject(OnceForms);

	intercept<T>(request: HttpRequest<T>, next: HttpHandler): Observable<HttpEvent<T>> {
		const { method, url } = request;
		if (!SAVES.has(method) || !url.startsWith(runtimeConfig.apiUrl)) return next.handle(request);
		const body = request.serializeBody();
		const item = request.context.get(ONCE_ITEM);
		const save = this.forms.keys.take({
			address: `${method} ${request.urlWithParams}`,
			contents: body === null || typeof body === 'string' ? String(body) : null,
			step: request.context.get(ONCE_STEP),
			...(item === null ? {} : { item }),
		});
		return next.handle(request.clone({ setHeaders: { [ONCE_KEY_HEADER_NAME]: save.header } })).pipe(
			tap((event) => {
				if (event.type === HttpEventType.Response) save.done();
			}),
		);
	}
}
