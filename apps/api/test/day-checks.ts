import { DateRulesSettings } from '@saha-textile/contracts';
import {
	DATE_FIELDS,
	type DateFacts,
	dateBounds,
	dateFieldOf,
	dateProblem,
	dateStamp,
	istDay,
	rangeProblem,
} from '@saha-textile/core-domain';
import { expect } from 'vitest';

import type { DayChecks } from '../src/date-rules/check-day';
import type { DateRulesService } from '../src/date-rules/date-rules.service';
import { dateRefused } from '../src/date-rules/date-refusal';

/**
 * The date rules for a service a test builds by hand: the real rule of every field and the real refusal, for an accountant
 * and over books that are open, unless `facts` says otherwise.
 */
export const dayChecks = (
	facts: Partial<DateFacts> = {},
): DayChecks & Pick<DateRulesService, 'limits' | 'checkRange'> => {
	const limits: DateRulesService['limits'] = async (id, { record, now = new Date() }) =>
		dateBounds(
			DATE_FIELDS[id],
			{
				now: now.toISOString(),
				booksStartOn: null,
				yearStartMonth: 4,
				years: [],
				locks: [],
				filedGst: [],
				settings: DateRulesSettings.parse({}),
				accountant: true,
				mayPostWhenClosed: false,
				recordsKeptFrom: null,
				...facts,
			},
			record,
		);
	return {
		limits,
		async check(id, value, { person, record, saved, now = new Date(), path = id }) {
			const today = istDay(facts.now ? new Date(facts.now) : now);
			const problem = dateProblem(value, await limits(id, { person, record, now }), saved);
			if (problem) throw dateRefused(id, problem, { path, today });
			return dateStamp(DATE_FIELDS[id], value, today);
		},
		async checkRange(ids, range, { person, record, saved, maxMonths, now = new Date(), paths }) {
			const found = rangeProblem(
				range,
				{
					from: await limits(ids.from, { person, record, now }),
					to: await limits(ids.to, { person, record, now }),
				},
				{ saved, maxMonths, startIs: dateFieldOf(ids.to).startIs },
			);
			if (!found) return;
			const today = istDay(facts.now ? new Date(facts.now) : now);
			throw dateRefused(ids[found.end], found.problem, { path: paths?.[found.end] ?? ids[found.end], today });
		},
	};
};

/** What the refusal of a day looks like to `toMatchObject`. */
export const dayRefusal = (code: string) => ({ response: { issues: [expect.objectContaining({ code })] } });
