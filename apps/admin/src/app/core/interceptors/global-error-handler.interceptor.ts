import { HttpErrorResponse, HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { lostCodeOf, readRefusalReason } from '@saha-textile/http-transport';
import { Observable, catchError, throwError } from 'rxjs';

import { ErrorService } from '@data-access/services/error.service';
import { LoggingService } from '@data-access/services/logging.service';
import { NotificationService } from '@data-access/services/notification.service';

import { CSRF_REPLAY, QUIET_ERRORS, isCalledInTurn } from './request-flags';

@Injectable()
export class GlobalErrorHandlerInterceptor implements HttpInterceptor {
	private errorService = inject(ErrorService);
	private logger = inject(LoggingService);
	private notifier = inject(NotificationService);

	intercept<T>(request: HttpRequest<T>, next: HttpHandler): Observable<HttpEvent<T>> {
		// Asked now, while the call is being made; its answer comes later.
		const inTurn = isCalledInTurn();
		return next.handle(request).pipe(
			catchError((error: HttpErrorResponse) => {
				// A 401 is an authentication OUTCOME, not a user-facing error, and it belongs
				// to `AuthInterceptor` alone. Two reasons this must not fall through here:
				//
				// 1. The anonymous `/me` probe at startup answers 401 by design. Logging and
				//    toasting it made every first page load look broken.
				// 2. Since pass 3c a 401 is frequently RECOVERED — rotated and replayed
				//    transparently. This interceptor sits downstream of the auth one, so it
				//    sees that failure before the recovery happens; shouting here would put
				//    an error toast on screen during a refresh that then succeeds.
				//
				// An unrecoverable 401 is not silent: the auth interceptor clears the session
				// and the app returns the user to login.
				if (error.status === 401 || request.context.get(QUIET_ERRORS)) return throwError(() => error);

				// Ended by the page itself, or because the person is leaving it: nobody waits for its answer.
				if (error.status === 0 && !lostCodeOf(error)) return throwError(() => error);

				// Too many calls just now, and the caller waits and calls again by itself (`callInTurn`): "Please
				// wait and try again" beside that would send the person off. The last refusal is shown.
				if (inTurn && error.status === 429) return throwError(() => error);

				// A refused CSRF token is the same kind of outcome: another tab signed in or rotated
				// it, and `AuthInterceptor` fetches a fresh one and sends the request once more. Shown
				// here, the first refusal put "You do not have access to this resource" beside a save
				// that then went through (or that its page explained). The replay's own failure is shown.
				if (readRefusalReason(error.error) === 'csrf_rejected' && !request.context.get(CSRF_REPLAY))
					return throwError(() => error);

				// Handle HTTP errors here
				console.error('HTTP Error:', error.error);

				// You can perform additional error handling tasks here,
				// such as logging the error, displaying a notification, etc.
				// The WHOLE response, not `error.error`: the resolver unwraps the envelope itself and
				// also wants the status. Passing the body was how the real message got lost.
				const errorMessage = this.errorService.getClientErrorMessage(error);
				this.logger.logError(errorMessage);
				this.notifier.showError(errorMessage);

				// Rethrow the error to propagate it down the error handling chain
				return throwError(() => error);
			}),
		);
	}
}
