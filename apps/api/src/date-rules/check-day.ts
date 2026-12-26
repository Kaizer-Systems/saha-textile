import type { DateFieldId, DateStamp } from '@saha-textile/contracts';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { datePersonOf } from './date-person';
import type { DateCheck, DateRulesService } from './date-rules.service';

/** What a service asks of the date rules. */
export type DayChecks = Pick<DateRulesService, 'check'>;

/**
 * `DateRulesService.check` for a service that knows the person by the request's principal; with none, the caller is a
 * job, which has nobody's rights. The API always wires the rules: a missing provider stops the start, so only a service
 * built by hand has none (`dates` null).
 */
export async function checkDay(
	dates: DayChecks | null,
	id: DateFieldId,
	value: string,
	principal: AuthenticatedPrincipal | undefined,
	how: Omit<DateCheck, 'person'> = {},
): Promise<DateStamp | null> {
	if (!dates) return null;
	return dates.check(id, value, { person: principal ? datePersonOf(principal) : null, ...how });
}
