import type { Employee } from '@saha-textile/contracts';

import type { AuthenticatedPrincipal } from '../auth/session.guard';

/**
 * Whether an employee's record is the signed-in person's own, so that what they change in it waits for somebody else
 * and they answer no request about it. An Administrator's own is changed at once: nobody stands above them to ask.
 */
export const isOwnRecord = (
	who: Pick<AuthenticatedPrincipal, 'userId' | 'administrator'>,
	employee: Pick<Employee, 'userId'> | null | undefined,
): boolean => !!employee?.userId && employee.userId === who.userId && who.administrator !== true;
