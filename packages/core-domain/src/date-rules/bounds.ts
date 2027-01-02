import type {
	BookPart,
	DateBounds,
	DateLimit,
	DatePosting,
	DateRulesSettings,
	DateStretch,
	DateWhy,
	PeriodLock,
} from '@saha-textile/contracts';

import { addDays, addMonths, istDay, monthEnd, monthPlus } from '../days/days';
import {
	booksEve,
	type FiledGstMonth,
	lateDocumentPlan,
	monthOf,
	monthsBetween,
	monthTakes,
	periodStateOf,
} from '../ledger/ledger-rules';
import type { YearStanding } from '../ledger/year-close';
import { financialYearOfDay } from '../purchasing/fiscal-year';
import { earliest, latest, NOW_STAYS_GOOD_MINUTES, neighbourLimits, type DateNeighbours } from './check';
import { atGrain, beside, dayOf } from './values';
import { DATE_MEANING_RULES, type DateField, type DateMeaningRule } from './fields';
import { OWN_LIMITS } from './own-limits';

/** What the limits of a date are worked out from, gathered by the server at the moment they are asked for. */
export interface DateFacts {
	/** The moment, as a UTC instant. India's day is worked out from it: nothing here reads a clock. */
	now: string;
	/** Null while the books have no start: no day is then too early for them. */
	booksStartOn: string | null;
	/** The month the company's financial year starts in (Settings › Company). */
	yearStartMonth: number;
	/** The financial years that were closed or finalised. */
	years: readonly { from: string; to: string; standing: YearStanding }[];
	locks: readonly PeriodLock[];
	filedGst: readonly FiledGstMonth[];
	settings: Pick<
		DateRulesSettings,
		'horizonMonths' | 'claimBackDays' | 'staffBackDays' | 'attendanceStaffBackDays' | 'attendanceManagerBackDays'
	>;
	/** Accountant or above, read from the person's permissions; also a job or a courier's own message. */
	accountant: boolean;
	/** May post into a month closed for staff (`accounts.lock`). */
	mayPostWhenClosed: boolean;
	/** The first day whose papers are still kept (`recordsKeptFrom`, law data); null when no entry is in force. */
	recordsKeptFrom: string | null;
}

/** What the record itself says about one of its dates. */
export interface DateRecordFacts extends DateNeighbours {
	/** Days of the area's own that can't be chosen (a month whose payroll was run). */
	shut?: readonly DateStretch[];
	/** The part of the books it posts to, when the field alone doesn't say. */
	part?: BookPart;
	/** The GST registration and the sides of a return it falls under: a filed return shuts those months. */
	gst?: { registrationId: string | null; sides: readonly BookPart[] };
	/** The voucher it would post, for where the books take it when its month is shut. */
	voucher?: Pick<Parameters<typeof lateDocumentPlan>[0], 'lines' | 'ledgers' | 'sourceType'>;
	/** A claim somebody who may do so enters for another person: past the claimant's own limit it asks a reason (Q10). */
	forAnother?: boolean;
	/**
	 * The record's own day, which this date may be even when it lies ahead of today: an entry already dated in the future
	 * may be reversed on its own day (and on no other day after today).
	 */
	ownDay?: string | null;
	/** The oldest record a list shows, which may be older than the books. */
	oldestOn?: string | null;
	/** It is still a draft, which keeps any day: how far back staff may go is judged when it is posted. */
	draft?: boolean;
}

type Limits = Omit<DateLimit, 'on'> & { on: string | null };

/** How far back a month's end is asked for while the books have no start: a day before that closes nothing anyway. */
const MONTH_ENDS_ASKED_BACK = 120;

const given = (limits: readonly Limits[]): DateLimit[] =>
	limits.flatMap(({ on, ...limit }) => (on === null ? [] : [{ on, ...limit }]));

/** The months shut for the record, each with its strongest reason: the year, then the return, then the month's own lock. */
function shutMonths(facts: DateFacts, today: string, record: DateRecordFacts, part: BookPart | undefined) {
	const why = new Map<string, DateWhy>();
	const mark = (month: string, reason: DateWhy) => {
		if (!why.has(month)) why.set(month, reason);
	};
	for (const standing of ['finalised', 'closed'] as const)
		for (const year of facts.years)
			if (year.standing === standing)
				for (const month of monthsBetween(monthOf(year.from), monthOf(year.to)))
					mark(month, standing === 'finalised' ? 'year_finalised' : 'year_closed');
	const { gst } = record;
	if (gst)
		for (const filed of facts.filedGst)
			if (filed.gstRegistrationId === gst.registrationId && gst.sides.some((side) => filed.parts.includes(side)))
				mark(filed.month, 'gst_filed');
	if (part)
		for (const { month } of facts.locks)
			if (!monthTakes(facts.locks, month, part, facts.mayPostWhenClosed, today))
				mark(
					month,
					periodStateOf(facts.locks, month, part, today) === 'locked' ? 'month_locked' : 'month_closed',
				);
	return [...why].sort(([a], [b]) => a.localeCompare(b)).map(([month, reason]) => ({ month, why: reason }));
}

/** Rows that follow each other for the same reason, as one. */
function joined<T extends DateStretch>(rows: readonly T[], field: DateField, same: (a: T, b: T) => boolean): T[] {
	const out: T[] = [];
	for (const row of rows) {
		const before = out.at(-1);
		if (before && beside(before.to, field.grain, 1) === row.from && same(before, row))
			out[out.length - 1] = { ...before, to: row.to };
		else out.push(row);
	}
	return out;
}

/**
 * What may be chosen for a field right now: the latest first day, the earliest last day and the shut days between, each
 * with one reason. The calendar draws them and the API refuses by them (`dateProblem`), so the two can't differ.
 */
export function dateBounds(field: DateField, facts: DateFacts, record: DateRecordFacts = {}): DateBounds {
	const { grain } = field;
	const { settings, yearStartMonth } = facts;
	// Only what a field says for itself replaces its meaning's rule; `null` says "none".
	const rule: DateMeaningRule = { ...DATE_MEANING_RULES[field.meaning], ...field };
	const today = istDay(facts.now);
	const first = (day: string) => atGrain(day, grain, 'first', yearStartMonth);
	const last = (day: string) => atGrain(day, grain, 'last', yearStartMonth);
	const month = monthOf(today);
	// The month or year today lies in, and the last day before it.
	const running =
		grain === 'year' ? financialYearOfDay(today, yearStartMonth) : { from: `${month}-01`, to: monthEnd(month) };
	const before = addDays(running.from, -1);
	const eve = facts.booksStartOn && booksEve(facts.booksStartOn);
	const ahead = record.ownDay && record.ownDay > today ? last(record.ownDay) : null;
	const floors: Record<NonNullable<DateMeaningRule['floor']>, () => Limits> = {
		books: () => ({ on: facts.booksStartOn && first(facts.booksStartOn), why: 'before_books' }),
		books_eve: () =>
			eve && record.oldestOn && record.oldestOn < eve
				? { on: first(record.oldestOn), why: 'nothing_older' }
				: { on: eve && first(eve), why: 'before_books' },
		now: () =>
			grain === 'moment'
				? {
						on: first(facts.now),
						why: 'before_now',
						...(field.ends
							? {}
							: {
									stillFrom: new Date(
										Date.parse(facts.now) - NOW_STAYS_GOOD_MINUTES * 60_000,
									).toISOString(),
								}),
					}
				: { on: first(today), why: 'before_now' },
		records: () => ({ on: facts.recordsKeptFrom && first(facts.recordsKeptFrom), why: 'before_records' }),
	};
	const ceilings: Record<NonNullable<DateMeaningRule['ceiling']>, () => Limits> = {
		now: () => ({ on: ahead ?? last(grain === 'moment' ? facts.now : today), why: 'after_today' }),
		horizon: () => ({ on: last(addMonths(today, settings.horizonMonths)), why: 'beyond_horizon' }),
		next_year: () => ({ on: last(monthEnd(`${Number(today.slice(0, 4)) + 1}-12`)), why: 'beyond_next_year' }),
		over: () => ({ on: last(before), why: 'not_ended' }),
		last_day: () => ({ on: last(today === running.to ? today : before), why: 'not_ended', onLastDay: true }),
	};
	const near = neighbourLimits(record, grain, yearStartMonth);
	const own = field.ownLimit && OWN_LIMITS[field.ownLimit];
	const ownLast: Limits[] = own
		? [
				{
					on: last((own.unit === 'days' ? addDays : addMonths)(today, own.count)),
					why: 'beyond_own_limit',
					ahead: own,
				},
			]
		: [];
	const back = (days: number) => first(addDays(today, -days));

	const part = record.part ?? field.part;
	// With no registration and no part of the books named, only the years are left to shut a month.
	const shutRows =
		rule.shut === 'closed_year'
			? shutMonths(facts, today, {}, undefined)
			: rule.shut
				? shutMonths(facts, today, record, part)
				: [];
	const asRow = <T extends object>(m: string, rest: T) => ({
		from: first(`${m}-01`),
		to: last(monthEnd(m)),
		...rest,
	});
	const posts: DatePosting[] = [];
	if (rule.shut === 'posts' && part)
		for (const { month: m, why } of shutRows) {
			const plan = lateDocumentPlan({
				lines: [],
				ledgers: new Map(),
				...record.voucher,
				day: `${m}-01`,
				today,
				part,
				locks: facts.locks,
				filedGst: facts.filedGst,
				mayPostWhenClosed: facts.mayPostWhenClosed,
			});
			// A month that takes the entry after all (a filed return and an entry with no GST in it) needs no word.
			if (!plan) posts.push(asRow(m, { why, how: 'nowhere', postOn: null, claimMonth: null }));
			else if (plan.moved) posts.push(asRow(m, { why, how: 'moved', postOn: plan.postOn, claimMonth: null }));
			else if (plan.claimMonth)
				posts.push(asRow(m, { why, how: 'claimed', postOn: null, claimMonth: plan.claimMonth }));
		}
	const refused = rule.shut === 'posts' ? [] : shutRows.map(({ month: m, why }) => asRow(m, { why }));
	// The days between today and the record's own day ahead stay shut.
	if (ahead && rule.ceiling === 'now') {
		const [from, to] = [beside(last(today), grain, 1), beside(first(dayOf(ahead)), grain, -1)];
		if (from <= to) refused.push({ from, to, why: 'after_today' });
	}

	const limits = {
		first: latest([
			...near.first,
			...given([
				...(field.claim && !record.forAnother
					? [{ on: back(settings.claimBackDays), why: 'past_claim_limit' as const }]
					: []),
				...(rule.roleLimit && !facts.accountant && !record.draft
					? [
							{
								on: back(settings[rule.roleLimit === true ? 'staffBackDays' : rule.roleLimit]),
								why: 'past_role_limit' as const,
							},
						]
					: []),
				...(rule.floor ? [floors[rule.floor]()] : []),
			]),
		]),
		last: earliest([...near.last, ...given([...ownLast, ...(rule.ceiling ? [ceilings[rule.ceiling]()] : [])])]),
	};
	// Every day of a month but its last, where only a month's end closes anything.
	const within = field.monthEnds
		? monthsBetween(monthOf(limits.first?.on ?? `${monthPlus(month, -MONTH_ENDS_ASKED_BACK)}-01`), month).map(
				(m) => ({ from: `${m}-01`, to: addDays(monthEnd(m), -1), why: 'not_month_end' as const }),
			)
		: [];

	return {
		meaning: field.meaning,
		grain,
		...limits,
		shut: joined([...refused, ...within, ...(record.shut ?? [])], field, (a, b) => a.why === b.why),
		posts: joined(
			posts,
			field,
			(a, b) => a.why === b.why && a.how === b.how && a.postOn === b.postOn && a.claimMonth === b.claimMonth,
		),
		...(field.claim && record.forAnother
			? { needsReason: { before: back(settings.claimBackDays), days: settings.claimBackDays } }
			: {}),
	};
}
