import { DateRulesSettings } from '@saha-textile/contracts';
import { DATE_FIELDS, type DateFacts, dateBounds, dateProblem, dateStamp, istDay } from '@saha-textile/core-domain';
import { expect } from 'vitest';

import type { DayChecks } from '../src/date-rules/check-day';
import { dateRefused } from '../src/date-rules/date-refusal';

/**
 * The date rules for a service a test builds by hand: the real rule of every field and the real refusal, for an accountant
 * and over books that are open, unless `facts` says otherwise.
 */
export const dayChecks = (facts: Partial<DateFacts> = {}): DayChecks => ({
	async check(id, value, { record, saved, now = new Date(), path = id }) {
		const field = DATE_FIELDS[id];
		const today = istDay(facts.now ? new Date(facts.now) : now);
		const bounds = dateBounds(
			field,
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
		const problem = dateProblem(value, bounds, saved);
		if (problem) throw dateRefused(id, problem, { path, today });
		return dateStamp(field, value, today);
	},
});

/** What the refusal of a day looks like to `toMatchObject`. */
export const dayRefusal = (code: string) => ({ response: { issues: [expect.objectContaining({ code })] } });
