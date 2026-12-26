import { HttpErrorResponse, HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Injectable } from '@angular/core';

import { Observable, catchError, from, mergeMap, throwError } from 'rxjs';

/** The API's refusal inside a body that came as a file or as plain text; undefined when it is something else. */
async function readRefusal(body: Blob | string): Promise<unknown> {
	try {
		const read: unknown = JSON.parse(typeof body === 'string' ? body : await body.text());
		return read && typeof read === 'object' ? read : undefined;
	} catch {
		// A page of the proxy, an empty answer, a file that can't be read: the error stays as it came.
		return undefined;
	}
}

/**
 * A request for a file (a payslip, Form 16, a printed document, an export) gets its refusal as a file too, and one
 * for a page's text gets it as text, so nobody found the reason in it: the page said only "That didn't go through".
 * The refusal is read back into what every other request's refusal is, before anyone else sees it: this stands last
 * in the list, nearest the API.
 */
@Injectable()
export class RefusalBodyInterceptor implements HttpInterceptor {
	intercept<T>(request: HttpRequest<T>, next: HttpHandler): Observable<HttpEvent<T>> {
		return next.handle(request).pipe(
			catchError((error: HttpErrorResponse) => {
				const body: unknown = error.error;
				if (!(body instanceof Blob) && typeof body !== 'string') return throwError(() => error);
				return from(readRefusal(body)).pipe(
					mergeMap((refusal) =>
						throwError(() =>
							refusal === undefined
								? error
								: new HttpErrorResponse({
										error: refusal,
										headers: error.headers,
										status: error.status,
										statusText: error.statusText,
										url: error.url ?? undefined,
									}),
						),
					),
				);
			}),
		);
	}
}
