import { getDebugNode } from '@angular/core';

import { dateFieldOf } from '@saha-textile/core-domain/date-rules';
import { of } from 'rxjs';

import { DateRulesGateway } from './date-rules.gateway';

import type { DateBoundsQuery, DateBoundsView, EmployeeDayRules } from '@saha-textile/contracts';

/**
 * The date rules' answer in a page's test: today in India is `today`, and every day up to it works; `limits` says
 * otherwise, and `ages` the ages for work. `asked` keeps what the page's boxes asked for: which date, and of which record.
 */
export function dayLimits(today: string, limits: Partial<DateBoundsView> = {}, ages: Partial<EmployeeDayRules> = {}) {
	const asked: DateBoundsQuery[] = [];
	const bounds = (query: DateBoundsQuery) => {
		asked.push(query);
		const { meaning, grain } = dateFieldOf(query.field);
		return of<DateBoundsView>({
			field: query.field,
			meaning,
			grain,
			first: null,
			last: { on: today, why: 'after_today' },
			shut: [],
			posts: [],
			asOf: `${today}T04:30:00.000Z`,
			today,
			horizonMonths: 12,
			staffBackDays: 7,
			opensOn: today,
			...limits,
		});
	};
	const employeeDayRules = () => of<EmployeeDayRules>({ today, youngest: [], adult: [], own: null, ...ages });
	return { asked, provider: { provide: DateRulesGateway, useValue: { bounds, employeeDayRules } } };
}

/** A day picked in the calendar of the box that shows as `input`; nothing written into that input counts as one. */
export function pickDay(input: Element | null | undefined, day: string) {
	const box = getDebugNode(input?.closest('app-date-box') as Element)?.componentInstance as {
		value: { set: (day: string) => void };
	};
	box.value.set(day);
}
