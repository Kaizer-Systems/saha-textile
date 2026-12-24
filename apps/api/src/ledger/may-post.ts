import type { AuthenticatedPrincipal } from '../auth/session.guard';

/** Whether the signed-in person sees the books (`accounts.index`); nobody signed in does not. */
export const seesBooks = (principal: AuthenticatedPrincipal | undefined): boolean =>
	!!principal?.permissions.includes('accounts.index');

/**
 * A-22: whether the signed-in person may post into a month closed for staff: they hold `accounts.lock`. Read from
 * the session a controller was handed, never looked up from a person's id (a webhook or a job names an order's
 * creator, who is not there to answer for the posting). A controller passes it to a service that knows the person
 * only by id.
 */
export const mayPostWhenClosed = (principal: AuthenticatedPrincipal | undefined): boolean =>
	!!principal?.permissions.includes('accounts.lock');
