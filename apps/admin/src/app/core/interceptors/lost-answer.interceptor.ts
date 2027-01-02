import { HttpEvent, HttpEventType, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { type FailedCall } from '@saha-textile/http-transport';
import { Observable, tap } from 'rxjs';

import { OnceForms } from './once-forms';

/**
 * Puts beside a failed call what it means when no answer came (`lostCode`, which is the word key too), before anyone else
 * sees it: the one toast and every page's own reader of refusals look there first, so the browser's "Failed to fetch" is
 * never shown. The error stays as it came: its status is still 0 for whoever acts on that.
 */
@Injectable()
export class LostAnswerInterceptor implements HttpInterceptor {
	private readonly lost = inject(OnceForms).lost;

	intercept<T>(request: HttpRequest<T>, next: HttpHandler): Observable<HttpEvent<T>> {
		return next.handle(request).pipe(
			tap({
				next: (event) => {
					if (event.type === HttpEventType.Response) this.lost.answered(request);
				},
				error: (error: FailedCall) => {
					const code = this.lost.failed(request, error);
					if (code) error.lostCode = code;
				},
			}),
		);
	}
}
