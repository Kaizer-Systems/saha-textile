import { HttpErrorResponse } from '@angular/common/http';

import { DATE_FIELD_IDS, DateEvent, DateGrain, DateWhy } from '@saha-textile/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { setDateLanguage } from '@core/i18n/date-language';

import { DATE_NAMED, dateRefusal, dateSaid, problemText } from './date-refusal';
import {
	dateText,
	dayMonthText,
	monthNameText,
	monthText,
	spanText,
	timeText,
	weekdayText,
	yearText,
} from './date-text';
import { limitReason, limitsLine, postingText, reasonText, rowNote, type Say } from './date-words';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

import type { DateBounds, DateLimit } from '@saha-textile/contracts';
import type { DateProblem } from '@saha-textile/core-domain/date-rules';

const sayIn =
	(words: Record<string, string>): Say =>
	(key, params = {}) =>
		(words[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => params[name] ?? '');
const say = sayIn(en);
/** The admin in Bengali: its words, and its month and weekday names. */
const inBengali = <T>(said: (say: Say) => T): T => {
	setDateLanguage('bn');
	try {
		return said(sayIn(bn));
	} finally {
		setDateLanguage('en');
	}
};
afterEach(() => setDateLanguage('en'));

/**
 * Never offered as a quick row: a day that only ever comes after the one picked, a birth, on which nobody joins, and the
 * first day a pay change could start, which says nothing of when it should, and the day an agreement was signed, since none
 * ends on it, an e-way bill's own times, and the day before the books start. Nor the first day the books, a deed or the
 * payroll rules could start, nor the day such rules start for their holidays: a limit, not a day anybody would mean.
 */
const NO_ROW = new Set<DateEvent>([
	'agreementSigned',
	'books_eve',
	'ewb_made',
	'ewb_over',
	'birth',
	'leaving',
	'payChange',
	'afterPayChange',
	'afterJoining',
	'payMonthEnd',
	'taxYearEnd',
	'firstEntry',
	'afterOpening',
	'booksStartSet',
	'afterDeed',
	'afterApprovedMonth',
	'rulesStart',
]);

describe('every date has its words', () => {
	it('in English and in Bengali: each field, reason and thing a day follows', () => {
		const keys = [
			...DATE_FIELD_IDS.map((id) => `date_field_${id.replace('.', '_')}`),
			...DateWhy.options.flatMap((why) => [`date_why_${why}`, `date_refused_${why}`]),
			...DateEvent.options.flatMap((event) => [
				`date_event_${event}`,
				...(NO_ROW.has(event) ? [] : [`date_quick_${event}`]),
				`date_happened_${event}`,
			]),
			...DateGrain.options.map((grain) => `date_what_${grain}`),
			...Object.values(DATE_NAMED),
		];
		for (const words of [en, bn] as Record<string, string>[]) {
			expect(keys.filter((key) => !words[key])).toEqual([]);
			expect([...NO_ROW].filter((event) => words[`date_quick_${event}`])).toEqual([]);
		}
		// "{{event}}ের আগে" reads right behind a day (দিন) or a month (মাস), and behind little else.
		for (const event of DateEvent.options)
			expect((bn as Record<string, string>)[`date_event_${event}`]).toMatch(/(দিন|মাস)$/);
	});
});

describe('how dates are written', () => {
	it('each grain in its own words, with Bengali month names and English digits', () => {
		expect(dateText('2026-05-08')).toBe('8 May 2026');
		expect(dateText('2026-05-08T04:55:13.000Z')).toBe('8 May 2026, 10:25 am');
		expect(dateText('2026-05')).toBe('May 2026');
		expect(dateText('2026-27')).toBe('2026-27');
		expect(dateText('31/02')).toBe('31/02');
		expect(timeText('2026-05-07T18:30:00.000Z')).toBe('12:00 am');
		expect(weekdayText('2026-05-04')).toBe('Mon, 4 May 2026');
		expect(weekdayText('2026-05-04', false)).toBe('Mon, 4 May');
		expect(dayMonthText('2027-03-31')).toBe('31 March');
		expect(monthText('2026-05-31T20:00:00.000Z')).toBe('June 2026');
		expect(monthText('2025-26')).toBe('2025-26');
		expect([monthNameText('2026-11-28'), monthNameText('2026-12')]).toEqual(['November', 'December']);
		expect(inBengali(() => [weekdayText('2026-05-04'), monthText('2026-05'), monthNameText('2026-11')])).toEqual([
			'সোম, 4 মে 2026',
			'মে 2026',
			'নভেম্বর',
		]);
	});

	it('a span names the year once', () => {
		expect(spanText('2026-05-04', '2026-05-08')).toBe('4 May – 8 May 2026');
		expect(spanText('2025-03-31', '2026-05-08')).toBe('31 Mar 2025 – 8 May 2026');
		expect(spanText('2025-26', '2025-26')).toBe('2025-26 – 2025-26');
	});

	it('a financial year by the day it ends on', () => {
		expect(yearText('2026-03-10', '2026-03-31')).toBe('2025-26');
		expect(yearText('2026-03', '2026-03')).toBe('2025-26');
		expect(yearText('2026-03-10T05:00:00.000Z', '2026-03-31T18:29:59.999Z')).toBe('2025-26');
		// A company whose year is the calendar's.
		expect(yearText('2026-03-10', '2026-12-31')).toBe('2026');
		expect(yearText('2025-26', '2025-26')).toBe('2025-26');
		expect(yearText('2026-03-10', '2025-26')).toBe('2026-03-10');
	});
});

const bounds = (over: Partial<DateBounds> = {}): DateBounds => ({
	meaning: 'event',
	grain: 'day',
	first: { on: '2026-05-04', why: 'before_event', event: 'order' },
	last: { on: '2026-05-08', why: 'after_today' },
	shut: [],
	posts: [],
	...over,
});
const view = { today: '2026-05-08', horizonMonths: 12 };

describe('why a day is grey', () => {
	it('names the day of the thing it follows with its weekday', () => {
		const limit = bounds().first as DateLimit;
		expect(reasonText(limitReason(limit, bounds(), '2026-05-02'), say)).toBe(
			'Before the order day (Mon, 4 May 2026)',
		);
		expect(inBengali((bangla) => reasonText(limitReason(limit, bounds(), '2026-05-02'), bangla))).toBe(
			'অর্ডারের দিনের (সোম, 4 মে 2026) আগে',
		);
		const moment: DateLimit = { ...limit, on: '2026-05-04T05:00:00.000Z' };
		expect(reasonText(limitReason(moment, bounds(), 'x'), say)).toBe('Before the order day (4 May 2026, 10:30 am)');
	});

	it('names the month or the year that is shut', () => {
		const shut = (why: DateWhy, on: string, about: string) => reasonText({ why, on, about }, say);
		expect(shut('month_locked', '2026-04-30', '2026-04-10')).toBe('April 2026 is locked');
		expect(shut('gst_filed', '2026-04', '2026-04')).toBe('The GST return for April 2026 is filed');
		expect(shut('year_closed', '2026-03-31', '2025-06-10')).toBe('2025-26 is closed');
		expect(reasonText({ why: 'year_closed', on: '2026-03-31' }, say)).toBe('2025-26 is closed');
	});

	it('names the books’ start, not the eve a list may go back to', () => {
		const books: DateLimit = { on: '2025-03-31', why: 'before_books' };
		const list = bounds({ meaning: 'view', first: books });
		expect(reasonText(limitReason(books, list, '2025-03-01'), say)).toBe('Before the books start (1 Apr 2025)');
		expect(reasonText(limitReason({ ...books, on: '2025-04-01' }, bounds(), 'x'), say)).toBe(
			'Before the books start (1 Apr 2025)',
		);
	});

	it('gives the limit’s day alone for a reason a newer API has and this page doesn’t', () => {
		expect(reasonText({ why: 'moon_phase' as DateWhy, on: '2026-05-04' }, say)).toBe('4 May 2026');
	});

	it('a start that is something that happened is named, on a grey day and in the line of limits', () => {
		const start: DateLimit = { on: '2026-05-10', why: 'before_start', event: 'ewb_made' };
		expect(reasonText(limitReason(start, bounds(), '2026-05-09'), say)).toBe(
			'Before the day the e-way bill was made (Sun, 10 May 2026)',
		);
		expect(limitsLine(bounds({ first: start, last: null }), view, say)).toEqual({
			strong: 'From 10 May 2026:',
			rest: 'the limit is the day the e-way bill was made.',
		});
		// A range's own start has no other name.
		expect(reasonText({ why: 'before_start', on: '2026-05-10' }, say)).toBe('Not after the start (10 May 2026)');
	});

	it('a running month says when it opens', () => {
		const note = (limit: DateLimit | null, about = '2026-05') =>
			rowNote({ why: 'not_ended', on: about, about }, limit, say);
		const last: DateLimit = { on: '2026-04', why: 'not_ended' };
		expect(note(last)).toBe('opens on 1 Jun');
		expect(note({ ...last, onLastDay: true })).toBe('opens on 31 May');
		expect(note(null)).toBe('May 2026 is not over yet');
		expect(note(last, '2026-27')).toBe('2026-27 is not over yet');
		expect(rowNote({ why: 'year_closed', on: '2026-03', about: '2026-03' }, last, say)).toBe('2025-26 is closed');
	});
});

describe('the one line of limits', () => {
	const line = (over: Partial<DateBounds>, words = say) => {
		const said = limitsLine(bounds(over), view, words);
		return said && `${said.strong} ${said.rest}`;
	};

	it('says from what to what, in both languages', () => {
		expect(line({})).toBe('4 May – 8 May 2026: from the order day to today.');
		expect(inBengali((bangla) => line({}, bangla))).toBe('4 মে – 8 মে 2026: অর্ডারের দিন থেকে আজ পর্যন্ত।');
		expect(line({ last: { on: '2026-05-08', why: 'after_event', event: 'delivered' } })).toBe(
			'4 May – 8 May 2026: from the order day to the day it was delivered.',
		);
	});

	it('says how far a plan may go', () => {
		const last: DateLimit = { on: '2027-05-08', why: 'beyond_horizon' };
		expect(line({ first: { on: '2026-05-08', why: 'before_now' }, last })).toBe(
			'From now to 8 May 2027 (your planning horizon: 12 months).',
		);
		expect(line({ first: { on: '2026-05-10', why: 'before_start' }, last })).toBe(
			'From the start to 8 May 2027 (your planning horizon: 12 months).',
		);
		expect(line({ last })).toBe('4 May 2026 – 8 May 2027: from the order day to your planning horizon.');
	});

	it('says how far ahead a day with a limit of its own may lie', () => {
		const now: DateLimit = { on: '2026-05-08', why: 'before_now' };
		const card: DateLimit = {
			on: '2029-05-08',
			why: 'beyond_own_limit',
			ahead: { count: 36, unit: 'months' },
		};
		expect(line({ first: now, last: card })).toBe('From now to 8 May 2029 (up to 36 months ahead).');
		expect(inBengali((bangla) => line({ first: now, last: card }, bangla))).toBe(
			'এখন থেকে 8 মে 2029 পর্যন্ত (আজ থেকে 36 মাস পর্যন্ত)।',
		);
		const sent: DateLimit = { on: '2026-08-06', why: 'beyond_own_limit', ahead: { count: 90, unit: 'days' } };
		expect(line({ first: now, last: sent })).toBe('From now to 6 Aug 2026 (up to 90 days ahead).');
		expect(line({ last: sent })).toBe('4 May – 6 Aug 2026: from the order day to the last day it may have.');
		// From now on, but ending for another reason: both ends are named, and nothing is said of how far ahead.
		expect(line({ first: now, last: { on: '2026-05-20', why: 'after_today' } })).toBe(
			"8 May – 20 May 2026: from now to the entry's own day.",
		);
	});

	it('says which day a list starts on, and an entry’s own day ahead', () => {
		const books: DateLimit = { on: '2025-03-31', why: 'before_books' };
		expect(line({ meaning: 'view', first: books })).toBe(
			"31 Mar 2025 – 8 May 2026: from the books start's eve (the opening balances) to today.",
		);
		expect(line({ first: { ...books, on: '2025-04-01' }, last: { on: '2026-05-20', why: 'after_today' } })).toBe(
			"1 Apr 2025 – 20 May 2026: from the day the books start to the entry's own day.",
		);
	});

	it('starts at the first open day when those before it are shut, and says why', () => {
		const books: DateLimit = { on: '2025-04-01', why: 'before_books' };
		const year: DateBounds['shut'] = [{ from: '2025-04-01', to: '2026-03-31', why: 'year_closed' }];
		expect(line({ first: books, shut: year })).toBe(
			'1 Apr – 8 May 2026: from the first open day (2025-26 is closed) to today.',
		);
		expect(inBengali((bangla) => line({ first: books, shut: year }, bangla))).toBe(
			'1 এপ্রিল – 8 মে 2026: প্রথম খোলা দিন (2025-26 বন্ধ করা হয়েছে) থেকে আজ পর্যন্ত।',
		);
		const april = { from: '2026-04-01', to: '2026-04-30', why: 'month_locked' as const };
		expect(line({ first: books, shut: [april, ...year] })).toBe(
			'1 May – 8 May 2026: from the first open day (April 2026 is locked) to today.',
		);
		expect(line({ first: books, last: null, shut: year })).toBe(
			'From 1 Apr 2026: the limit is the first open day (2025-26 is closed).',
		);
		// Shut days before the limit's own first day, or after it, leave the line as it is.
		for (const shut of [year, [{ ...april, from: '2026-05-06', to: '2026-05-07' }]])
			expect(line({ shut })).toBe('4 May – 8 May 2026: from the order day to today.');
	});

	it('starts at the first month’s end where only a month’s last day can be picked', () => {
		const ends = {
			first: { on: '2026-04-01', why: 'before_books' },
			last: { on: '2026-05-31', why: 'not_ended' },
			shut: [
				{ from: '2026-05-01', to: '2026-05-30', why: 'not_month_end' },
				{ from: '2026-04-01', to: '2026-04-29', why: 'not_month_end' },
			],
		} satisfies Partial<DateBounds>;
		expect(line(ends)).toBe("30 Apr – 31 May 2026: from the first month's end to the last one that is over.");
		expect(inBengali((bangla) => line(ends, bangla))).toBe(
			'30 এপ্রিল – 31 মে 2026: প্রথম মাসের শেষ দিন থেকে শেষ হয়ে যাওয়া শেষটা পর্যন্ত।',
		);
	});

	it('says a limit on one side only, and nothing where there is none', () => {
		expect(line({ last: null })).toBe('From 4 May 2026: the limit is the order day.');
		expect(line({ first: null })).toBe('Up to 8 May 2026: the limit is today.');
		expect(line({ first: null, last: null })).toBeNull();
	});
});

describe('what the books do with a day whose month is shut', () => {
	it('moved, claimed or nowhere', () => {
		const row = {
			from: '2026-04-01',
			to: '2026-04-30',
			why: 'month_locked' as const,
			how: 'moved' as const,
			postOn: '2026-05-01',
			claimMonth: null,
		};
		expect(postingText(row, '2026-04-10', say)).toBe('April 2026 is locked, so the books take it on 1 May 2026.');
		expect(
			postingText(
				{ ...row, why: 'gst_filed', how: 'claimed', postOn: null, claimMonth: '2026-05' },
				'2026-04-10',
				say,
			),
		).toBe('The GST return for April 2026 is filed, so its input tax goes into the return for May 2026.');
		expect(postingText({ ...row, how: 'nowhere', postOn: null }, '2026-04-10', say)).toBe(
			'April 2026 is locked, and no open month can take it yet.',
		);
	});
});

/** A refusal as it reaches the screen. */
const refused = (code: string, params: Record<string, string | number>) =>
	new HttpErrorResponse({
		status: 400,
		error: { error: { message: 'Validation failed', issues: [{ path: 'x', code, message: '', params }] } },
	});
const shipped = {
	field: 'order.shippedOn',
	sent: '2026-05-02',
	why: 'before_event',
	event: 'order',
	boundary: '2026-05-04',
	first: '2026-05-04',
	last: '2026-05-08',
	today: '2026-05-08',
};

describe('a refusal in words', () => {
	it('says the brief’s sentences, word for word', () => {
		const early = refused('shipped_on_before_order', shipped);
		expect(dateRefusal(early, say)).toBe(
			'Shipped on 2 May 2026 is before this order was placed (4 May 2026). Choose a day from 4 May 2026 to today, 8 May 2026.',
		);
		expect(inBengali((bangla) => dateRefusal(early, bangla))).toBe(
			'পাঠানোর তারিখ 2 মে 2026, কিন্তু অর্ডারটি হয়েছে 4 মে 2026-এ। 4 মে 2026 থেকে আজ, 8 মে 2026-এর মধ্যে একটি দিন বেছে নিন।',
		);
		const delivered = refused('delivered_before_shipped', {
			...shipped,
			field: 'order.deliveredOn',
			event: 'shipped',
		});
		expect(dateRefusal(delivered, say)).toBe(
			'Delivered on cannot be before the day it shipped (4 May 2026) or after today.',
		);
		expect(inBengali((bangla) => dateRefusal(delivered, bangla))).toBe(
			'ডেলিভারির তারিখ পাঠানোর দিনের (4 মে 2026) আগে বা আজকের পরে হতে পারে না।',
		);
	});

	it('a delivered day that only the order limits is said as such', () => {
		expect(dateRefusal(refused('delivered_before_shipped', { ...shipped, field: 'order.deliveredOn' }), say)).toBe(
			'Delivered on 2 May 2026 is before this order was placed (4 May 2026). Choose a day from 4 May 2026 to today, 8 May 2026.',
		);
	});

	it('names who can enter an older day', () => {
		const limit = { field: 'order.orderedOn', sent: '2026-10-02', boundary: '2026-10-21', first: '2026-10-21' };
		expect(dateRefusal(refused('date_past_role_limit', { ...limit, ask: 'Moulik, Ravi' }), say)).toBe(
			'You can date this back to 21 Oct 2026. For an earlier day, ask Moulik, Ravi.',
		);
		expect(dateRefusal(refused('date_past_role_limit', limit), say)).toBe(
			'You can date this back to 21 Oct 2026. For an earlier day, ask an administrator.',
		);
	});

	it('says which month is shut, why a saved day can’t be left, and that no day works', () => {
		const locked = { field: 'order.orderedOn', sent: '2026-04-20', boundary: '2026-04-30' };
		const said = (params: Record<string, string | number>) =>
			dateRefusal(refused('date_month_locked', { ...locked, ...params }), say);
		const sentence = 'Order date 20 Apr 2026 falls in April 2026, which is locked.';
		expect(said({ first: '2026-05-01', last: '2026-05-07' })).toBe(
			`${sentence} Choose a day from 1 May 2026 to 7 May 2026.`,
		);
		expect(said({ leaves: 1 })).toBe('The saved day, 20 Apr 2026, cannot be changed: April 2026 is locked.');
		expect(said({ none: 'month_locked', noneOn: '2026-05-31' })).toBe(
			`${sentence} No day can be chosen now: May 2026 is locked.`,
		);
	});

	it('names the year when it is the year that is closed, in both languages', () => {
		const closed = refused('date_year_closed', {
			field: 'order.orderedOn',
			sent: '2026-03-30',
			boundary: '2026-03-31',
			first: '2026-04-01',
			last: '2026-05-08',
			today: '2026-05-08',
		});
		expect(dateRefusal(closed, say)).toBe(
			'Order date 30 Mar 2026 falls in 2025-26, which is closed. Choose a day from 1 Apr 2026 to today, 8 May 2026.',
		);
		expect(inBengali((bangla) => dateRefusal(closed, bangla))).toBe(
			'অর্ডারের তারিখ 30 মার্চ 2026, কিন্তু 2025-26 বন্ধ করা হয়েছে। 1 এপ্রিল 2026 থেকে আজ, 8 মে 2026-এর মধ্যে একটি দিন বেছে নিন।',
		);
	});

	it('offers what there is: one side, a single day, or nothing', () => {
		const start = { field: 'saleEvent.startsAt', sent: '2026-05-08T03:00:00.000Z' };
		const said = (params: Record<string, string>) =>
			dateRefusal(refused('date_before_now', { ...start, ...params }), say);
		const passed = 'Start 8 May 2026, 8:30 am has already passed.';
		expect(said({ first: '2026-05-08T04:55:00.000Z' })).toBe(
			`${passed} Choose a time from 8 May 2026, 10:25 am on.`,
		);
		expect(said({ last: '2026-05-08' })).toBe(`${passed} Choose a day up to 8 May 2026.`);
		expect(said({ first: '2026-05-08', last: '2026-05-08' })).toBe(`${passed} Only 8 May 2026 can be chosen.`);
		expect(said({})).toBe(passed);
	});

	it('a time later than now is not said to be after today, and an extension names where the present end lies', () => {
		const made = refused('date_after_today', {
			field: 'transfer.ewayBillMadeAt',
			sent: '2026-05-08T11:30:00.000Z',
			boundary: '2026-05-08T04:55:00.000Z',
			last: '2026-05-08T04:55:00.000Z',
			today: '2026-05-08',
		});
		expect(dateRefusal(made, say)).toBe(
			'E-way bill made on 8 May 2026, 5:00 pm has not come yet. Choose a time up to today, 8 May 2026, 10:25 am.',
		);
		expect(inBengali((bangla) => dateRefusal(made, bangla))).toContain('যা এখনও আসেনি।');
		const extended = refused('date_before_event', {
			field: 'eWayBill.extendedUntil',
			sent: '2026-05-08T18:29:00.000Z',
			boundary: '2026-05-08T18:30:00.000Z',
			event: 'ewb_over',
			first: '2026-05-08T18:30:00.000Z',
		});
		expect(dateRefusal(extended, say)).toBe(
			'New valid until 8 May 2026, 11:59 pm is before its present validity is over (9 May 2026, 12:00 am). Choose a time from 9 May 2026, 12:00 am on.',
		);
	});

	it('an e-way bill’s end names its making: a minute comes after it, a day may be the same day', () => {
		const madeOn = (field: string, sent: string, boundary: string) =>
			refused('date_before_start', { field, sent, boundary, event: 'ewb_made', first: boundary });
		const minute = madeOn('transfer.ewayBillValidUntil', '2026-05-08T04:37:00.000Z', '2026-05-08T04:37:00.000Z');
		expect(dateRefusal(minute, say)).toBe(
			'Valid until 8 May 2026, 10:07 am is not after the e-way bill was made (8 May 2026, 10:07 am). Choose a time from 8 May 2026, 10:07 am on.',
		);
		expect(inBengali((bangla) => dateRefusal(minute, bangla))).toContain(
			'কিন্তু ই-ওয়ে বিল তৈরি হয়েছে 8 মে 2026, 10:07 am-এ।',
		);
		expect(dateRefusal(madeOn('eWayBill.validUntil', '2026-05-07', '2026-05-08'), say)).toBe(
			'Valid until 7 May 2026 is before the e-way bill was made (8 May 2026). Choose a day from 8 May 2026 on.',
		);
	});

	it('is kept as one word key and its sentence by a page that keeps its words as keys', () => {
		const paid = refused('paid_in_future', {
			field: 'expenseBillPayment.paidOn',
			sent: '2027-05-08',
			why: 'after_today',
			last: '2026-05-08',
			today: '2026-05-08',
		});
		const { key, params } = dateSaid(paid, say) ?? { key: '', params: {} };
		expect(say(key, params)).toBe('Paid on 8 May 2027 is after today. Choose a day up to today, 8 May 2026.');
		expect(dateSaid(refused('cash_box_below_zero', { box: 'Till' }), say)).toBeNull();
	});

	it('names what a day of the books follows', () => {
		const at = (field: string, event: string) =>
			dateRefusal(
				refused('date_before_event', {
					...shipped,
					field,
					event,
					boundary: '2026-05-04',
				}),
				say,
			);
		const days = 'Choose a day from 4 May 2026 to today, 8 May 2026.';
		expect(at('voucherReversal.date', 'voucher')).toBe(
			`Reversal date 2 May 2026 is before the voucher it reverses (4 May 2026). ${days}`,
		);
		expect(at('cashSheet.depositDate', 'cash_sheet')).toBe(
			`Deposit date 2 May 2026 is before the cash was counted (4 May 2026). ${days}`,
		);
		expect(at('settlement.date', 'taken')).toBe(
			`Payout date 2 May 2026 is before the money it pays was taken (4 May 2026). ${days}`,
		);
		expect(at('tdsChallan.paidOn', 'tax_month')).toBe(
			`Paid on 2 May 2026 is before the month of this tax began (4 May 2026). ${days}`,
		);
	});

	it('reads a reason it has no words for (a newer API) as plainly as it can', () => {
		expect(dateRefusal(refused('date_moon_phase', { ...shipped, why: 'moon_phase' }), say)).toBe(
			'Shipped on 2 May 2026 cannot be used. Choose a day from 4 May 2026 to today, 8 May 2026.',
		);
	});

	it('leaves every other refusal, and an older API’s, to the screen’s own words', () => {
		expect(dateRefusal(refused('shipped_on_before_order', {}), say)).toBeNull();
		expect(dateRefusal(refused('courier_needed', { field: 'x', sent: 'y' }), say)).toBeNull();
		expect(dateRefusal(new HttpErrorResponse({ status: 0 }), say)).toBeNull();
	});

	it('says a problem the browser found with the same sentence', () => {
		const problem: DateProblem = {
			why: 'before_event',
			sent: '2026-05-02',
			boundary: '2026-05-04',
			event: 'order',
			works: { first: '2026-05-04', last: '2026-05-08' },
		};
		expect(problemText('order.shippedOn', problem, '2026-05-08', say)).toBe(
			dateRefusal(refused('shipped_on_before_order', shipped), say),
		);
		const unreal = { why: 'not_a_day', sent: '2026-02-31', boundary: null } as const;
		expect(
			problemText(
				'order.shippedOn',
				{ ...unreal, works: null, none: { on: '2026-05-04', why: 'before_event', event: 'order' } },
				'2026-05-08',
				say,
			),
		).toBe(
			'Shipped on: 2026-02-31 is not a day in the calendar. No day can be chosen now: Before the order day (Mon, 4 May 2026).',
		);
		expect(
			problemText('order.shippedOn', { ...unreal, works: { first: null, last: null } }, '2026-05-08', say),
		).toBe('Shipped on: 2026-02-31 is not a day in the calendar.');
	});
});
