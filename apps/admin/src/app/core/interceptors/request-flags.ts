import { HttpContextToken } from '@angular/common/http';

/*
 * The marks a request carries for the interceptors. They live apart from the interceptors, in a file that imports
 * nothing of ours: gateways set them while their files load, and the interceptor reaches the gateways through the
 * error words, so a mark kept in the interceptor's own file was read before it existed and the admin did not start.
 */

/**
 * Set on a request whose failure the page explains itself, in place (the Inbox's reads: a retry
 * would otherwise stack one notice per attempt). The error still reaches the caller.
 */
export const QUIET_ERRORS = new HttpContextToken<boolean>(() => false);

/**
 * Set by `AuthInterceptor` on the one replay it sends after fetching a fresh CSRF token. Only that
 * replay's failure is shown: the first refusal is recovered, like a 401.
 */
export const CSRF_REPLAY = new HttpContextToken<boolean>(() => false);

let callerWaits = false;

/**
 * Makes calls whose "too many calls" (429) the one who makes them waits out, to call again: to them it is no outcome, so
 * no notice speaks of it. Every other failure is shown as always. It holds for the calls made before `call` first waits
 * for something, as a list's reader makes them through its page's gateway, which knows nothing of it.
 */
export function callInTurn<Answer>(call: () => Answer): Answer {
	callerWaits = true;
	try {
		return call();
	} finally {
		callerWaits = false;
	}
}

/** Whether the call being made at this moment is one of those (`callInTurn`). */
export const isCalledInTurn = (): boolean => callerWaits;
