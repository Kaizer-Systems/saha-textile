import { HttpErrorResponse } from '@angular/common/http';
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
	const employeeDayRules = () =>
		of<EmployeeDayRules>({
			today,
			youngest: [],
			adult: [],
			pensionUntil: [],
			pensionPutOffUntil: [],
			own: null,
			...ages,
		});
	return { asked, provider: { provide: DateRulesGateway, useValue: { bounds, employeeDayRules } } };
}

/**
 * A day picked in the calendar of the box that shows as `input`, handed to its form as a pick is; nothing written into
 * that input counts as one.
 */
export function pickDay(input: Element | null | undefined, day: string) {
	const box = getDebugNode(input?.closest('app-date-box') as Element)?.componentInstance as {
		put: (day: string) => void;
	};
	box.put(day);
}

/** The day in words, as the box that shows as `input` says it; and why it can't be used, below it. */
export const saidBy = (input: Element | null | undefined) => ({
	day: (input as HTMLInputElement | null)?.value,
	why: input?.closest('app-date-box')?.querySelector('.invalid-feedback')?.textContent?.trim(),
});

/** Both days picked in the range box whose button is `button`, handed to its form as a pick is; "" for an end there is none of. */
export function pickRange(button: Element | null | undefined, from: string, to = '') {
	const box = getDebugNode(button?.closest('app-range-box') as Element)?.componentInstance as {
		put: (days: { from: string; to: string }) => void;
	};
	box.put({ from, to });
}

const shownTime = (list: Element) => (getDebugNode(list)?.componentInstance as { value: () => string }).value();

/** What the range box whose button is `button` says: its days in words, its two times, and why they can't be used. */
export const rangeSaid = (button: Element | null | undefined) => {
	const box = button?.closest('app-range-box') as Element;
	return {
		days: button?.textContent?.replace(/\s+/g, ' ').trim(),
		times: [...box.querySelectorAll('select2')].map(shownTime),
		why: box.querySelector('.invalid-feedback')?.textContent?.trim(),
	};
};

/** What somebody changes in the page's own HTML: the box is made writable and another day is put into it. */
export function writeInto(input: HTMLInputElement, text: string) {
	input.removeAttribute('readonly');
	input.value = text;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** The API's refusal of a day, as the browser gets it. */
export const refusedDay = (field: string, sent: string, why: string, more: Record<string, unknown> = {}) =>
	new HttpErrorResponse({
		status: 400,
		error: { issues: [{ path: '', code: `date_${why}`, message: 'x', params: { field, sent, ...more } }] },
	});
