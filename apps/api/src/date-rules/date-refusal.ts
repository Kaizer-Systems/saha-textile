import { BadRequestException } from '@nestjs/common';
import type { DateFieldId, DateWhy } from '@saha-textile/contracts';
import { type DateProblem, dateRefusalCode, type OpenDays } from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';

/** Each reason in plain words, for the refusal's own English sentence: a script or a log reads it, a person the admin's. */
const REASONS: Readonly<Record<DateWhy, string>> = {
	not_a_day: 'is not a day the calendar has',
	after_today: 'is after today',
	before_books: 'is before the books start',
	year_finalised: 'is in a finalised year',
	year_closed: 'is in a closed year',
	month_locked: 'is in a locked month',
	month_closed: 'is in a month closed for staff',
	gst_filed: 'is in a month whose GST return is filed',
	payroll_run: 'is in a month whose payroll was run',
	before_event: 'is before the day it follows',
	after_event: 'is after the day it must come before',
	before_start: 'is not after the start',
	after_end: 'is not before the end',
	before_now: 'has already passed',
	beyond_horizon: 'is further ahead than plans go',
	beyond_own_limit: 'is further ahead than this day may lie',
	beyond_next_year: 'is after the end of next year',
	under_age: 'is before the youngest working age',
	past_role_limit: 'is further back than you may date an entry',
	past_claim_limit: 'is older than a claim may be',
	before_records: 'is older than records are kept',
	nothing_older: 'is older than the oldest entry',
	not_ended: 'is not over yet',
	too_long: 'makes the range too long',
	not_year_end: 'is not the last day of this GST year or the next',
	not_month_end: "is not a month's last day",
};

/** Days with a first and no last, or the other way round, read as "from" and "up to". */
const spoken = ({ first, last }: OpenDays): string =>
	[first ? `from ${first}` : '', last ? `to ${last}` : ''].filter(Boolean).join(' ') || 'any';

/**
 * The refusal of a day, for every field alike: the day sent, the limit it crossed and the days that would work (or why
 * none would), as values the screen puts into its own words. At most eight of them travel (`HttpExceptionFilter`), so
 * what another one already says is left out: the reason, unless the field goes by an older code, and today, when no day
 * works.
 */
export function dateRefused(
	id: DateFieldId,
	problem: DateProblem,
	how: {
		/** Where in the request the day stands. */
		path: string;
		today: string;
		/** Who may enter an older day, by name, when the person's own limit refused it. */
		ask?: string;
	},
): BadRequestException {
	const { why, sent, boundary, event, leaves, works, none } = problem;
	const code = dateRefusalCode(id, why);
	const params: Record<string, string | number> = {
		field: id,
		sent: sent.slice(0, 40),
		...(boundary ? { boundary } : {}),
		...(code === `date_${why}` ? {} : { why }),
		...(event ? { event } : {}),
		...(leaves ? { leaves: 1 } : {}),
		...(how.ask ? { ask: how.ask } : {}),
		...(works
			? {
					...(works.first ? { first: works.first } : {}),
					...(works.last ? { last: works.last } : {}),
					today: how.today,
				}
			: { none: none.why, noneOn: none.on, ...(none.event ? { noneEvent: none.event } : {}) }),
	};
	const said = `${leaves ? 'The saved day ' : ''}${params['sent']} ${REASONS[why]}${boundary ? ` (${boundary})` : ''}.`;
	const instead = works ? `Days that work: ${spoken(works)}.` : `No day works now: ${none.on} ${REASONS[none.why]}.`;
	return new BadRequestException(codedRefusal(code, `${said} ${instead}`, how.path, params));
}
