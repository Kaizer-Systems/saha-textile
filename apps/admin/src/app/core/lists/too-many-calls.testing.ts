import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';

import { REQUEST_LIMIT_HEADERS } from '@saha-textile/contracts/values';
import { throwError, type Observable } from 'rxjs';

/** For specs only: the API's "too many calls" (429). */

/** The refusal, asking to wait that many seconds; saying nothing of it without a number. */
export const tooManyCalls = (seconds?: number): HttpErrorResponse =>
	new HttpErrorResponse({
		status: 429,
		headers: new HttpHeaders(seconds === undefined ? {} : { [REQUEST_LIMIT_HEADERS.retryAfter]: String(seconds) }),
	});

/**
 * A page's read whose first call that fits `when` is refused for too many calls, and which answers as `read` does
 * otherwise. `meanwhile` is what the person does on the page while its reader waits.
 */
export function refusedOnce<Args extends unknown[], Answer>(
	when: (...args: Args) => boolean,
	read: (...args: Args) => Observable<Answer>,
	meanwhile: () => void = () => undefined,
): (...args: Args) => Observable<Answer> {
	let refused = false;
	return (...args) => {
		if (refused || !when(...args)) return read(...args);
		refused = true;
		meanwhile();
		return throwError(() => tooManyCalls(0));
	};
}
