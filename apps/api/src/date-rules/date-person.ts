import type { PermissionCode } from '@saha-textile/contracts';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { mayPostWhenClosed } from '../ledger/may-post';

/** The right to post by hand: what "accountant or above" means for a date, whatever the person's role is called. */
export const ACCOUNTANT_RIGHT = 'accounts.post' satisfies PermissionCode;

/** What a person's rights change about the days they may enter. Null in its place: a job or a courier, nobody's rights. */
export interface DatePerson {
	accountant: boolean;
	mayPostWhenClosed: boolean;
}

/**
 * The signed-in person's rights for dates, read from the principal of the request that is being answered: the session
 * guard works the permissions out anew for each one (role and extras together), so a right given or taken away counts
 * from the next request, never as the calendar last saw it.
 */
export const datePersonOf = (principal: AuthenticatedPrincipal | undefined): DatePerson => ({
	accountant: !!principal?.permissions.includes(ACCOUNTANT_RIGHT),
	mayPostWhenClosed: mayPostWhenClosed(principal),
});
