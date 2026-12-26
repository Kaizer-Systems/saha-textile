import { type DateFacts, type DateRecordFacts, dateBounds, dateFieldOf, opensOn } from '@saha-textile/core-domain';
import { of } from 'rxjs';

import { DateRulesGateway } from './date-rules.gateway';

import type { DateBoundsQuery, DateBoundsView } from '@saha-textile/contracts';

/**
 * The date rules' answer in a page's test: the real rule of every field, for an accountant and over books that are open,
 * unless `facts` says otherwise. What the record itself says is left out, as the API leaves out what only the form knows,
 * unless `record` tells it.
 * `asked` keeps what the page's boxes asked for.
 */
export function dayRules(
	today: string,
	facts: Partial<DateFacts> = {},
	record: (query: DateBoundsQuery) => DateRecordFacts = () => ({}),
) {
	const asked: DateBoundsQuery[] = [];
	const asOf = `${today}T04:30:00.000Z`;
	const bounds = (query: DateBoundsQuery) => {
		asked.push(query);
		const field = dateFieldOf(query.field);
		const known = {
			now: asOf,
			booksStartOn: null,
			yearStartMonth: 4,
			years: [],
			locks: [],
			filedGst: [],
			settings: {
				horizonMonths: 12,
				claimBackDays: 90,
				staffBackDays: 7,
				attendanceStaffBackDays: 7,
				attendanceManagerBackDays: 30,
			},
			accountant: true,
			mayPostWhenClosed: false,
			recordsKeptFrom: null,
			...facts,
		};
		const read = dateBounds(field, known, record(query));
		return of<DateBoundsView>({
			...read,
			field: query.field,
			asOf,
			today,
			horizonMonths: 12,
			staffBackDays: 7,
			opensOn: opensOn(field, read, today, 4),
		});
	};
	return { asked, provider: { provide: DateRulesGateway, useValue: { bounds } } };
}
