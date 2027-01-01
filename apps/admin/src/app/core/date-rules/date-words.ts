import { beside, dayOf, monthOpensOn, openDays } from '@saha-textile/core-domain/date-rules';
import { addDays } from '@saha-textile/core-domain/days';

import { dateText, grainOf, monthText, spanText, weekdayText, yearText } from './date-text';

import type {
	DateBounds,
	DateBoundsView,
	DateEvent,
	DateLimit,
	DatePosting,
	DateStretch,
	DateWhy,
} from '@saha-textile/contracts';

/** The admin's translate, as the screens hand it on. */
export type Say = (key: string, params?: Record<string, string>) => string;

/** Why a value can't be chosen, with what its words need: the limit's own day and the value it is about. */
export interface DateReason {
	why: DateWhy;
	on: string;
	event?: DateEvent;
	/** The day, month or year it is said about; the limit itself when left out. */
	about?: string;
}

/** Words that exist, else the fallback: a page older than the API meets a reason it has no words for. */
export function wordsOr(say: Say, key: string, params: Record<string, string>, fallback: () => string): string {
	const words = say(key, params);
	return words === key ? fallback() : words;
}

/** The reason on a grey day, in a list's note and after "No day can be chosen now": "April 2026 is locked". */
export function reasonText({ why, on, event, about = on }: DateReason, say: Say): string {
	const params = {
		// Another thing's day is named with its weekday, as the quick rows name it.
		day: event && grainOf(on) === 'day' ? weekdayText(on) : dateText(on),
		month: monthText(about),
		year: yearText(about, on),
		event: event ? say(`date_event_${event}`) : '',
	};
	// A start that is something that happened is named as any other thing a day follows.
	const words = why === 'before_start' && event ? 'before_event' : why;
	return wordsOr(say, `date_why_${words}`, params, () => dateText(on));
}

/** "No day can be chosen now: April 2026 is locked." */
export const noDayText = (reason: DateReason, say: Say): string =>
	say('date_none', { reason: reasonText(reason, say) });

/** The limit a value crosses, for its grey day. The books' start is named, not the eve a list may go back to. */
export const limitReason = (limit: DateLimit, bounds: DateBounds, about: string): DateReason => ({
	why: limit.why,
	on: limit.why === 'before_books' && bounds.meaning === 'view' ? addDays(limit.on, 1) : limit.on,
	...(limit.event ? { event: limit.event } : {}),
	about,
});

/** A month's or a year's note in its list: the day it opens while it runs, else why it can't be chosen. */
export function rowNote(reason: DateReason, limit: DateLimit | null, say: Say): string {
	const month = reason.about as string;
	return reason.why === 'not_ended' && limit && grainOf(month) === 'month'
		? say('date_opens_on', { day: dateText(monthOpensOn(month, limit)).replace(/\s\d{4}$/, '') })
		: reasonText(reason, say);
}

/** The one line of limits inside the calendar: what is heavy in it, and the rest. */
export interface LimitsLine {
	strong: string;
	rest: string;
}

/**
 * Where the days begin when those at the start are shut (a closed year, the months locked since the books began): the
 * first open day, and the reason nothing before it can be chosen. Null when the first day is the limit's own.
 */
function firstOpenDay(bounds: DateBounds): { limit: DateLimit; reason: DateReason } | null {
	const { first, shut, grain } = bounds;
	const on = openDays(bounds)[0]?.first;
	if (!first || !on || on === first.on) return null;
	// Only shut days move the start on, so one of them ends right before it.
	const before = shut.find((row) => beside(row.to, grain, 1) === on) as DateStretch;
	return { limit: { ...first, on }, reason: { why: before.why, on: before.to } };
}

/** "**4 May – 8 May 2026:** from the order day to today." Null when nothing limits the field. */
export function limitsLine(
	bounds: DateBounds,
	view: Pick<DateBoundsView, 'today' | 'horizonMonths'>,
	say: Say,
): LimitsLine | null {
	const { last, meaning } = bounds;
	const opened = firstOpenDay(bounds);
	const first = opened?.limit ?? bounds.first;
	const from = (limit: DateLimit) => {
		// Where only a month's last day counts, the days before the first one are not shut by anything.
		if (opened?.reason.why === 'not_month_end') return say('date_from_not_month_end');
		if (opened) return say('date_from_shut', { reason: reasonText(opened.reason, say) });
		return limit.event
			? say(`date_event_${limit.event}`)
			: say(
					limit.why === 'before_books' && meaning === 'view'
						? 'date_from_books_eve'
						: `date_from_${limit.why}`,
				);
	};
	const to = (limit: DateLimit) => {
		if (limit.event) return say(`date_event_${limit.event}`);
		return say(
			limit.why === 'after_today' && dayOf(limit.on) > view.today ? 'date_to_own_day' : `date_to_${limit.why}`,
		);
	};
	const day = (limit: DateLimit) => dateText(dayOf(limit.on));
	const is = (reason: string) => say('date_line_is', { reason });
	/** How far ahead the last day is: the company's plans, or a limit of the field's own. */
	const reach = ({ why, ahead }: DateLimit): string | null => {
		if (ahead) return say(`date_line_ahead_${ahead.unit}`, { count: String(ahead.count) });
		return why === 'beyond_horizon' ? say('date_line_horizon', { months: String(view.horizonMonths) }) : null;
	};
	if (first && last) {
		const plan = { before_now: 'date_line_from_now', before_start: 'date_line_from_start' } as const;
		const rest = first.why in plan ? reach(last) : null;
		if (rest) return { strong: say(plan[first.why as keyof typeof plan], { last: day(last) }), rest };
		return {
			strong: `${spanText(dayOf(first.on), dayOf(last.on))}:`,
			rest: say('date_line_between', { from: from(first), to: to(last) }),
		};
	}
	if (first) return { strong: say('date_line_starting', { first: day(first) }), rest: is(from(first)) };
	if (!last) return null;
	return { strong: say('date_line_ending', { last: day(last) }), rest: is(to(last)) };
}

/** Under the box: what the books do with a day whose month is shut. */
export const postingText = (row: DatePosting, about: string, say: Say): string =>
	say(`date_posts_${row.how}`, {
		reason: reasonText({ why: row.why, on: row.to, about }, say),
		day: row.postOn ? dateText(row.postOn) : '',
		claim: row.claimMonth ? monthText(row.claimMonth) : '',
	});
