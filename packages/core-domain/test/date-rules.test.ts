import {
	type DateBounds,
	type DateEvent,
	type DateFieldId,
	GiftCardValidityMonths,
	type MONEY_DATE_FIELDS,
	type PeriodLock,
} from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	asDays,
	asksReason,
	atGrain,
	beside,
	DATE_FIELDS,
	DATE_MEANING_RULES,
	type DateFacts,
	type DateField,
	type DateRecordFacts,
	dateBounds,
	dateFieldOf,
	dateProblem,
	dateRefusalCode,
	dateStamp,
	dayOf,
	isDateValue,
	noDayWhy,
	openDays,
	openNear,
	opensOn,
	OWN_LIMITS,
	rangeProblem,
	withForm,
	youngestAgeFor,
} from '../src/date-rules/index';

/** 10:25 in the morning of 8 May 2026 in India. */
const NOW = '2026-05-08T04:55:13.000Z';
/** The approved starting numbers: a year ahead, claims of 90 days, staff a week back. */
const settings = {
	horizonMonths: 12,
	claimBackDays: 90,
	staffBackDays: 7,
	attendanceStaffBackDays: 7,
	attendanceManagerBackDays: 30,
};

const facts = (over: Partial<DateFacts> = {}): DateFacts => ({
	now: NOW,
	booksStartOn: '2025-04-01',
	yearStartMonth: 4,
	years: [],
	locks: [],
	filedGst: [],
	settings,
	accountant: true,
	mayPostWhenClosed: false,
	recordsKeptFrom: '2019-04-01',
	...over,
});
const lock = (month: string, state: PeriodLock['state'] = 'locked', over: Partial<PeriodLock> = {}): PeriodLock => ({
	month,
	part: 'bank',
	state,
	reason: '',
	by: null,
	at: null,
	reopenedOn: null,
	...over,
});
/** The days of an order's and a customer's money: one left out here does not compile. */
const MONEY_FIELDS = Object.keys({
	'payment.receivedOn': true,
	'payment.firaDate': true,
	'businessReceipt.receivedOn': true,
	'paypalRefund.date': true,
	'dispute.openedOn': true,
	'dispute.closedOn': true,
	'dispute.paidBackOn': true,
	'dispute.writtenOffOn': true,
	'courierClaim.receivedOn': true,
	'setOff.undoneOn': true,
} satisfies Record<(typeof MONEY_DATE_FIELDS)[number], true>) as (typeof MONEY_DATE_FIELDS)[number][];
const field = (over: Partial<DateField> & Pick<DateField, 'meaning'>): DateField => ({ grain: 'day', ...over });
const day = (meaning: DateField['meaning'], over: Partial<DateFacts> = {}, record = {}) =>
	dateBounds(field({ meaning }), facts(over), record);

describe('days, moments, months and years', () => {
	it('knows a value of each grain', () => {
		expect(isDateValue('2026-05-08', 'day')).toBe(true);
		expect(isDateValue('2026-02-29', 'day')).toBe(false);
		expect(isDateValue('2026-05', 'month')).toBe(true);
		expect(isDateValue('2026-13', 'month')).toBe(false);
		expect(isDateValue('2026-27', 'year')).toBe(true);
		expect(isDateValue('2026', 'year')).toBe(true);
		expect(isDateValue('2099-00', 'year')).toBe(true);
		for (const text of ['26-27', '2026-05', '2026-26', '2026-28']) expect(isDateValue(text, 'year')).toBe(false);
		expect(isDateValue('2026-05-08T11:00:00+05:30', 'moment')).toBe(true);
		expect(isDateValue('2026-02-30T11:00:00Z', 'moment')).toBe(false);
		expect(isDateValue('2026-05-08T25:00:00Z', 'moment')).toBe(false);
		// With no offset nobody can say which moment it is.
		expect(isDateValue('2026-05-08T11:00', 'moment')).toBe(false);
	});

	it('limits a moment by India’s midnights', () => {
		expect(atGrain('2026-05-08', 'moment', 'first', 4)).toBe('2026-05-07T18:30:00.000Z');
		expect(atGrain('2026-05-08', 'moment', 'last', 4)).toBe('2026-05-08T18:29:59.999Z');
		expect(atGrain('2026-05-08T10:00:00+05:30', 'moment', 'last', 4)).toBe('2026-05-08T04:30:00.000Z');
		// 01:30 in India on 1 April is still 31 March in London and Los Angeles.
		expect(dayOf('2027-03-31T20:00:00.000Z')).toBe('2027-04-01');
		expect(atGrain('2027-03-31T20:00:00.000Z', 'day', 'first', 4)).toBe('2027-04-01');
		expect(atGrain('2027-03-31T20:00:00.000Z', 'month', 'first', 4)).toBe('2027-04');
		expect(atGrain('2027-03-31T20:00:00.000Z', 'year', 'first', 4)).toBe('2027-28');
		expect(atGrain('2027-03-31', 'year', 'first', 4)).toBe('2026-27');
		expect(atGrain('2027-03-31', 'year', 'first', 1)).toBe('2027');
	});

	it('steps to the value beside one of each grain', () => {
		expect(beside('2028-02-28', 'day', 1)).toBe('2028-02-29');
		expect(beside('2027-01', 'month', -1)).toBe('2026-12');
		expect(beside('2026-27', 'year', 1)).toBe('2027-28');
		expect(beside('2099-00', 'year', -1)).toBe('2098-99');
		expect(beside('2026', 'year', 1)).toBe('2027');
		expect(beside('2026-05-08T18:29:59.999Z', 'moment', 1)).toBe('2026-05-08T18:30:00.000Z');
	});
});

describe('the nine meanings', () => {
	it('something that happened: from the books start to today', () => {
		expect(day('event')).toEqual({
			meaning: 'event',
			grain: 'day',
			first: { on: '2025-04-01', why: 'before_books' },
			last: { on: '2026-05-08', why: 'after_today' },
			shut: [],
			posts: [],
		});
	});

	it('with no books start there is no first day', () => {
		expect(day('event', { booksStartOn: null }).first).toBeNull();
		expect(day('view', { booksStartOn: null }).first).toBeNull();
	});

	it('another party’s document: as far back as records are kept, whoever types it', () => {
		const bounds = day('theirdoc', { accountant: false });
		expect(bounds.first).toEqual({ on: '2019-04-01', why: 'before_records' });
		expect(bounds.last).toEqual({ on: '2026-05-08', why: 'after_today' });
		expect(day('theirdoc', { recordsKeptFrom: null }).first).toBeNull();
	});

	it('an entry already dated ahead may be reversed on its own day, and on no other day after today', () => {
		const reversal = day('ourdoc', {}, { ownDay: '2026-05-20' });
		expect(openDays(reversal)).toEqual([
			{ first: '2025-04-01', last: '2026-05-08' },
			{ first: '2026-05-20', last: '2026-05-20' },
		]);
		expect(dateProblem('2026-05-20', reversal)).toBeNull();
		expect(dateProblem('2026-05-12', reversal)).toMatchObject({ why: 'after_today', boundary: '2026-05-08' });
		expect(dateProblem('2026-05-21', reversal)?.why).toBe('after_today');
		// Tomorrow leaves no day between; a day already past changes nothing.
		expect(openDays(day('ourdoc', {}, { ownDay: '2026-05-09' }))).toEqual([
			{ first: '2025-04-01', last: '2026-05-09' },
		]);
		expect(day('ourdoc', {}, { ownDay: '2026-05-01' })).toEqual(day('ourdoc'));
		// A plan may lie ahead anyway.
		expect(day('plan', {}, { ownDay: '2026-05-20' })).toEqual(day('plan'));
	});

	it('a box knows its field’s grain and whether it is an end before it asks for anything', () => {
		expect(dateFieldOf('order.shippedOn')).toMatchObject({ grain: 'day' });
		expect(dateFieldOf('saleEvent.endsAt')).toMatchObject({ grain: 'moment', ends: true });
	});

	it('a plan: from today to the horizon', () => {
		const bounds = day('plan', { accountant: false });
		expect(bounds.first).toEqual({ on: '2026-05-08', why: 'before_now' });
		expect(bounds.last).toEqual({ on: '2027-05-08', why: 'beyond_horizon' });
	});

	it('a plan’s moment: from now to the last moment of the horizon’s day', () => {
		const bounds = dateBounds(field({ meaning: 'plan', grain: 'moment' }), facts());
		expect(bounds.first?.on).toBe(NOW);
		expect(bounds.last?.on).toBe('2027-05-08T18:29:59.999Z');
	});

	it('twelve months after 29 February is 28 February', () => {
		expect(day('plan', { now: '2028-02-29T06:00:00.000Z' }).last?.on).toBe('2029-02-28');
	});

	/** India's noon and last minute of a day, and the first moment of the next. */
	const turn = (on: string) => ({
		noon: `${on}T06:30:00.000Z`,
		lastMinute: `${on}T18:29:59.000Z`,
		midnight: `${on}T18:30:00.000Z`,
	});
	const lastOf = (over: Partial<DateField>, now: string) =>
		dateBounds(field({ meaning: 'period', ...over }), facts({ now })).last?.on;

	it('a month is over the day after its last one: a lock at noon would leave that afternoon’s sales no open month', () => {
		const { noon, lastMinute, midnight } = turn('2026-10-31');
		for (const now of [noon, lastMinute]) {
			expect(lastOf({ grain: 'month' }, now)).toBe('2026-09');
			// A day-by-day step that goes up to the last month that is over ("books closed up to").
			expect(lastOf({}, now)).toBe('2026-09-30');
		}
		expect(lastOf({ grain: 'month' }, midnight)).toBe('2026-10');
		expect(lastOf({}, midnight)).toBe('2026-10-31');
	});

	it('an entry or a run dated a month’s last day may be made on that day', () => {
		const { noon, lastMinute, midnight } = turn('2026-10-31');
		const run = { grain: 'month', ceiling: 'last_day' } as const;
		expect(lastOf(run, turn('2026-10-30').lastMinute)).toBe('2026-09');
		for (const now of [turn('2026-10-30').midnight, noon, lastMinute, midnight])
			expect(lastOf(run, now)).toBe('2026-10');
		expect(lastOf({ ceiling: 'last_day' }, noon)).toBe('2026-10-31');
	});

	it('a year closes the day after 31 March, and what is dated its last day may be entered on it', () => {
		const { noon, lastMinute, midnight } = turn('2027-03-31');
		const dated = { grain: 'year', ceiling: 'last_day' } as const;
		for (const now of [noon, lastMinute]) {
			expect(lastOf({ grain: 'year' }, now)).toBe('2025-26');
			expect(lastOf(dated, now)).toBe('2026-27');
		}
		expect(lastOf({ grain: 'year' }, midnight)).toBe('2026-27');
		expect(lastOf(dated, midnight)).toBe('2026-27');
		expect(lastOf(dated, turn('2027-03-30').lastMinute)).toBe('2025-26');
	});

	it('what is entered a year at a time reaches the end of the next one, from its first day in India on', () => {
		const lastOn = (now: string) => dateBounds(DATE_FIELDS['payrollRules.holiday'], facts({ now }));
		const { lastMinute, midnight } = turn('2026-12-31');
		expect(lastOn(lastMinute)).toMatchObject({
			first: null,
			last: { on: '2027-12-31', why: 'beyond_next_year' },
		});
		expect(lastOn(midnight).last?.on).toBe('2028-12-31');
	});

	it('a period: from the books’ first month or year to the last one that is over', () => {
		const month = field({ meaning: 'period', grain: 'month' });
		const year = field({ meaning: 'period', grain: 'year' });
		expect(dateBounds(month, facts())).toMatchObject({
			first: { on: '2025-04', why: 'before_books' },
			last: { on: '2026-04', why: 'not_ended' },
		});
		expect(dateBounds(year, facts()).last?.on).toBe('2025-26');
	});

	it('facts about a person, a validity and the law’s own days have no limit but what the record says', () => {
		for (const meaning of ['identity', 'validity', 'ruledata'] as const)
			expect(day(meaning)).toMatchObject({ first: null, last: null, shut: [], posts: [] });
		expect(day('identity', {}, { first: [{ on: '2026-01-10', why: 'under_age' }] }).first).toEqual({
			on: '2026-01-10',
			why: 'under_age',
		});
		expect(day('identity', {}, { last: [{ on: '2012-01-10', why: 'under_age' }] }).last?.why).toBe('under_age');
	});

	it('a range to look at: from the books start’s eve, or the oldest record when it is older', () => {
		expect(day('view').first).toEqual({ on: '2025-03-31', why: 'before_books' });
		expect(day('view', {}, { oldestOn: '2024-11-02' }).first).toEqual({ on: '2024-11-02', why: 'nothing_older' });
		expect(day('view', {}, { oldestOn: '2025-11-02' }).first?.on).toBe('2025-03-31');
	});
});

describe('the latest start and the earliest end win', () => {
	const shipped = DATE_FIELDS['order.shippedOn'];

	it('the order day over the books start, and it is named', () => {
		const bounds = dateBounds(shipped, facts(), { follows: [{ event: 'order', on: '2026-05-04T05:00:00.000Z' }] });
		expect(bounds.first).toEqual({ on: '2026-05-04', why: 'before_event', event: 'order' });
	});

	it('the role’s limit over an older order, for people below the accountant only', () => {
		const paid = field({ meaning: 'event' });
		const record = { follows: [{ event: 'order' as const, on: '2026-04-01' }] };
		expect(dateBounds(paid, facts({ accountant: false }), record).first).toEqual({
			on: '2026-05-01',
			why: 'past_role_limit',
		});
		expect(dateBounds(paid, facts(), record).first?.on).toBe('2026-04-01');
	});

	it('names the thing followed when it falls on the same day as a number', () => {
		const record = { follows: [{ event: 'order' as const, on: '2026-05-01' }] };
		const paid = dateBounds(field({ meaning: 'event' }), facts({ accountant: false }), record);
		expect(paid.first?.why).toBe('before_event');
	});

	it('a parcel’s days have no limit counted back from today, whoever types them', () => {
		const record = { follows: [{ event: 'order' as const, on: '2025-11-03' }] };
		for (const id of ['order.shippedOn', 'order.deliveredOn'] as const)
			expect(dateBounds(DATE_FIELDS[id], facts({ accountant: false }), record).first?.on).toBe('2025-11-03');
	});

	it('money is never dated after today or before what it follows, and a shut month takes it all the same', () => {
		const record = { follows: [{ event: 'order' as const, on: '2026-04-20T05:00:00.000Z' }] };
		const shut = facts({ locks: [lock('2026-04', 'locked', { part: 'money' })] });
		for (const id of [...MONEY_FIELDS, 'transfer.claimReceivedOn'] as const) {
			const bounds = dateBounds(DATE_FIELDS[id], shut, record);
			expect([id, bounds.first, bounds.last, bounds.shut]).toEqual([
				id,
				{ on: '2026-04-20', why: 'before_event', event: 'order' },
				{ on: '2026-05-08', why: 'after_today' },
				[],
			]);
			expect(dateProblem('2027-05-08', bounds)?.why).toBe('after_today');
		}
	});

	it('only money that staff take from a buyer has the role’s limit: the rest is entered by who posts by hand', () => {
		const limited = MONEY_FIELDS.filter(
			(id) => dateBounds(DATE_FIELDS[id], facts({ accountant: false })).first?.why === 'past_role_limit',
		);
		// A set-off undone is our own entry turned round: whoever settles accounts may not post by hand.
		expect(limited).toEqual(['payment.receivedOn', 'businessReceipt.receivedOn', 'setOff.undoneOn']);
		// The bank's certificate is another party's paper: no older than papers are kept.
		expect(dateBounds(DATE_FIELDS['payment.firaDate'], facts()).first).toEqual({
			on: '2019-04-01',
			why: 'before_records',
		});
	});

	it('a draft keeps the day its goods came, however long ago; posted, it goes back as far as staff may', () => {
		const of = (over: Partial<DateFacts>, record: DateRecordFacts = {}) =>
			dateBounds(DATE_FIELDS['purchase.goodsReceivedOn'], facts(over), record);
		const books = { on: '2025-04-01', why: 'before_books' };
		const posting = of({ accountant: false });
		expect(posting.first).toEqual({ on: '2026-05-01', why: 'past_role_limit' });
		expect(dateProblem('2026-04-28', posting)?.why).toBe('past_role_limit');
		const draft = of({ accountant: false }, { draft: true });
		expect([draft.first, draft.last]).toEqual([books, { on: '2026-05-08', why: 'after_today' }]);
		expect(dateProblem('2026-04-28', draft)).toBeNull();
		// Whoever posts by hand has the same days either way.
		expect(of({ accountant: true }).first).toEqual(books);
		expect(of({ accountant: true }, { draft: true })).toEqual(of({ accountant: true }));
	});

	it('a set-off is undone in no shut month, and what a carrier paid goes into the books all the same', () => {
		const of = (id: DateFieldId, part: 'journal' | 'stock') =>
			dateBounds(DATE_FIELDS[id], facts({ locks: [lock('2026-04', 'locked', { part })] }));
		expect(of('setOff.undoneOn', 'journal').shut).toEqual([
			{ from: '2026-04-01', to: '2026-04-30', why: 'month_locked' },
		]);
		expect(of('setOff.undoneOn', 'stock').shut).toEqual([]);
		const carrier = of('transfer.claimReceivedOn', 'stock');
		expect([carrier.shut, carrier.posts.map(({ from }) => from)]).toEqual([[], ['2026-04-01']]);
	});

	it('a day of our own that posts to the books goes into no shut month: a closed year, its part locked, or its return filed', () => {
		const ours = dateBounds(
			field({ meaning: 'ourdoc', roleLimit: false, part: 'sales' }),
			facts({
				years: [{ from: '2025-04-01', to: '2026-03-31', standing: 'closed' }],
				locks: [lock('2026-04', 'locked', { part: 'sales' }), lock('2026-05')],
				filedGst: [{ gstRegistrationId: 'gst_1', month: '2026-05', parts: ['sales'] }],
			}),
			{ gst: { registrationId: 'gst_2', sides: ['sales'] } },
		);
		expect(ours.shut.map((row) => [row.from, row.why])).toEqual([
			['2025-04-01', 'year_closed'],
			['2026-04-01', 'month_locked'],
		]);
		expect(ours.first?.why).toBe('before_books');
		expect(openDays(ours)).toEqual([{ first: '2026-05-01', last: '2026-05-08' }]);
	});

	it('an order’s own day posts nothing: a locked or filed month takes it, a closed or finalised year does not', () => {
		const ordered = dateBounds(
			DATE_FIELDS['order.orderedOn'],
			facts({
				accountant: false,
				booksStartOn: '2024-04-01',
				years: [
					{ from: '2024-04-01', to: '2025-03-31', standing: 'finalised' },
					{ from: '2025-04-01', to: '2026-03-31', standing: 'closed' },
					{ from: '2026-04-01', to: '2027-03-31', standing: 'open' },
				],
				locks: [lock('2026-04'), lock('2026-04', 'locked', { part: 'sales' })],
				filedGst: [{ gstRegistrationId: 'gst_1', month: '2026-04', parts: ['sales'] }],
			}),
			// Not even the registration it is billed under brings the filed return in.
			{ gst: { registrationId: 'gst_1', sides: ['sales'] } },
		);
		expect(ordered.shut).toEqual([
			{ from: '2024-04-01', to: '2025-03-31', why: 'year_finalised' },
			{ from: '2025-04-01', to: '2026-03-31', why: 'year_closed' },
		]);
		expect(ordered.posts).toEqual([]);
		expect(openDays(ordered)).toEqual([{ first: '2026-04-01', last: '2026-05-08' }]);
		expect(dateProblem('2026-04-20', ordered)).toBeNull();
		expect(dateProblem('2026-03-31', ordered)).toMatchObject({ why: 'year_closed', boundary: '2026-03-31' });
	});

	it('leaves out what has not happened yet, and an earlier end wins', () => {
		const bounds = dateBounds(shipped, facts(), {
			follows: [{ event: 'order', on: null }],
			precedes: [
				{ event: 'delivered', on: '2026-05-06' },
				{ event: 'delivered', on: undefined },
			],
		});
		expect(bounds.first?.why).toBe('before_books');
		expect(bounds.last).toEqual({ on: '2026-05-06', why: 'after_event', event: 'delivered' });
	});

	it('attendance goes back by numbers of its own: its staff’s and its managers’, none for an accountant', () => {
		const shifts = { ...settings, staffBackDays: 1, attendanceStaffBackDays: 3, attendanceManagerBackDays: 30 };
		const first = (id: DateFieldId, accountant = false) =>
			dateBounds(DATE_FIELDS[id], facts({ accountant, settings: shifts })).first;
		expect(first('attendance.askedDay')).toEqual({ on: '2026-05-05', why: 'past_role_limit' });
		expect(first('attendance.leaveDay')).toEqual({ on: '2026-05-05', why: 'past_role_limit' });
		expect(first('attendance.changedDay')).toEqual({ on: '2026-04-08', why: 'past_role_limit' });
		expect(first('attendance.leaveDayFor')).toEqual({ on: '2026-04-08', why: 'past_role_limit' });
		expect(first('attendance.changedDay', true)).toBeNull();
		// A day marked for a whole location is a plan: as far ahead as plans go, and no limit back.
		expect(first('attendance.calendarDay')).toBeNull();
		const last = (id: DateFieldId) => dateBounds(DATE_FIELDS[id], facts()).last;
		expect(last('attendance.changedDay')).toEqual({ on: '2026-05-08', why: 'after_today' });
		expect(last('attendance.leaveDay')).toEqual({ on: '2027-05-08', why: 'beyond_horizon' });
		expect(last('attendance.calendarDay')).toEqual({ on: '2027-05-08', why: 'beyond_horizon' });
	});

	it('a penalty goes into a month the person worked in, this one at the latest, whoever adds it', () => {
		const worked = {
			follows: [{ event: 'joining', on: '2026-02-16' }],
			precedes: [{ event: 'leaving', on: null }],
		} as const;
		const month = (person: Parameters<typeof dateBounds>[2]) =>
			dateBounds(DATE_FIELDS['attendance.month'], facts({ accountant: false }), person);
		expect(month(worked)).toMatchObject({
			first: { on: '2026-02', why: 'before_event', event: 'joining' },
			last: { on: '2026-05', why: 'after_today' },
			shut: [],
		});
		expect(dateProblem('2026-06', month(worked))).toMatchObject({ why: 'after_today', boundary: '2026-05' });
		expect(dateProblem('2026-01', month(worked))).toMatchObject({ why: 'before_event', event: 'joining' });
		expect(['2026-02', '2026-05'].map((one) => dateProblem(one, month(worked)))).toEqual([null, null]);
		expect(month({ precedes: [{ event: 'leaving', on: '2026-03-10' }] }).last).toEqual({
			on: '2026-03',
			why: 'after_event',
			event: 'leaving',
		});
	});

	it('an agreement is as old as it is: signed up to today, and over whenever it says', () => {
		const signed = dateBounds(DATE_FIELDS['businessAgreement.signedOn'], facts({ accountant: false }));
		expect(signed).toMatchObject({ first: null, last: { on: '2026-05-08', why: 'after_today' }, shut: [] });
		const until = dateBounds(DATE_FIELDS['businessAgreement.validUntil'], facts(), {
			follows: [{ event: 'agreementSigned', on: '2020-01-01' }],
		});
		expect(until).toMatchObject({
			first: { on: '2020-01-01', why: 'before_event', event: 'agreementSigned' },
			last: null,
		});
	});

	it('a claim goes by its own policy, in place of the role’s limit when the field says so', () => {
		const claim = field({ meaning: 'event', claim: true, roleLimit: false });
		expect(dateBounds(claim, facts({ accountant: false })).first).toEqual({
			on: '2026-02-07',
			why: 'past_claim_limit',
		});
		// Somebody who may enters it for another person: only the books' start is left, and an older day asks a reason.
		const another = dateBounds(claim, facts(), { forAnother: true });
		expect(another.first?.why).toBe('before_books');
		expect(another.needsReason).toEqual({ before: '2026-02-07', days: 90 });
		expect(['2026-02-06', '2026-02-07', ''].map((day) => asksReason(another, day))).toEqual([true, false, false]);
		expect(asksReason(dateBounds(claim, facts()), '2026-02-06')).toBe(false);
		// Only a claim asks one.
		expect(dateBounds(field({ meaning: 'event' }), facts(), { forAnother: true }).needsReason).toBeUndefined();
	});
});

describe('shut months', () => {
	const voucher = field({ meaning: 'ourdoc', part: 'bank' });

	it('refuse our own voucher, in one stretch for each reason', () => {
		const bounds = dateBounds(
			voucher,
			facts({
				years: [{ from: '2025-04-01', to: '2026-03-31', standing: 'closed' }],
				locks: [
					lock('2026-02'),
					lock('2026-04'),
					lock('2026-05', 'closed_for_staff'),
					lock('2026-04', 'locked', { part: 'cash' }),
				],
			}),
		);
		expect(bounds.shut).toEqual([
			{ from: '2025-04-01', to: '2026-03-31', why: 'year_closed' },
			{ from: '2026-04-01', to: '2026-04-30', why: 'month_locked' },
			{ from: '2026-05-01', to: '2026-05-31', why: 'month_closed' },
		]);
		expect(bounds.posts).toEqual([]);
		expect(openDays(bounds)).toEqual([]);
	});

	it('leave a month closed for staff open to somebody who may post there', () => {
		const locks = [lock('2026-04', 'closed_for_staff')];
		expect(dateBounds(voucher, facts({ locks, mayPostWhenClosed: true })).shut).toEqual([]);
		expect(dateBounds(voucher, facts({ locks })).shut).toHaveLength(1);
	});

	it('a reopened month is open for the day it was reopened and shut again from the next', () => {
		const locks = [lock('2026-04', 'open', { reopenedOn: '2026-05-08' })];
		expect(dateBounds(voucher, facts({ locks })).shut).toEqual([]);
		// 00:10 on 9 May in India.
		expect(dateBounds(voucher, facts({ locks, now: '2026-05-08T18:40:00.000Z' })).shut).toEqual([
			{ from: '2026-04-01', to: '2026-04-30', why: 'month_locked' },
		]);
	});

	it('a finalised year is named before a closed one, and both before the month’s own lock', () => {
		const bounds = dateBounds(
			voucher,
			facts({
				booksStartOn: '2024-04-01',
				years: [
					{ from: '2025-04-01', to: '2026-03-31', standing: 'closed' },
					{ from: '2024-04-01', to: '2025-03-31', standing: 'finalised' },
					{ from: '2026-04-01', to: '2027-03-31', standing: 'open' },
				],
				locks: [lock('2024-06')],
			}),
		);
		expect(bounds.shut.map((row) => [row.from, row.to, row.why])).toEqual([
			['2024-04-01', '2025-03-31', 'year_finalised'],
			['2025-04-01', '2026-03-31', 'year_closed'],
		]);
	});

	it('a filed return shuts its own registration and side only', () => {
		const filedGst = [{ gstRegistrationId: 'gst_1', month: '2026-04', parts: ['sales'] as const }];
		const invoice = field({ meaning: 'ourdoc' });
		const shut = (registrationId: string, sides: ('sales' | 'purchases')[]) =>
			dateBounds(invoice, facts({ filedGst }), { gst: { registrationId, sides } }).shut;
		expect(shut('gst_1', ['sales'])).toEqual([{ from: '2026-04-01', to: '2026-04-30', why: 'gst_filed' }]);
		expect(shut('gst_1', ['purchases'])).toEqual([]);
		expect(shut('gst_2', ['sales'])).toEqual([]);
	});

	it('never refuse what truly happened: a note says where the books take it', () => {
		const paid = field({ meaning: 'event' });
		const locks = [lock('2026-03'), lock('2026-04')];
		const bounds = dateBounds(paid, facts({ locks }), { part: 'bank' });
		expect(bounds.shut).toEqual([]);
		expect(bounds.posts).toEqual([
			{
				from: '2026-03-01',
				to: '2026-04-30',
				why: 'month_locked',
				how: 'moved',
				postOn: '2026-05-01',
				claimMonth: null,
			},
		]);
		expect(dateProblem('2026-04-20', bounds)).toBeNull();
		expect(dateBounds(paid, facts({ locks })).posts).toEqual([]);
	});

	it('say so when no month up to today’s takes it', () => {
		const locks = [lock('2026-04'), lock('2026-05')];
		expect(dateBounds(field({ meaning: 'event', part: 'bank' }), facts({ locks })).posts).toEqual([
			expect.objectContaining({ from: '2026-04-01', to: '2026-05-31', how: 'nowhere', postOn: null }),
		]);
	});

	it('a supplier’s bill in a filed month keeps its day and names the return its credit goes into', () => {
		const filedGst = [{ gstRegistrationId: 'gst_1', month: '2026-04', parts: ['purchases'] as const }];
		const bill = field({ meaning: 'theirdoc', part: 'purchases' });
		const gst = { registrationId: 'gst_1', sides: ['purchases'] as const };
		const voucher = {
			lines: [{ ledgerId: 'l_input', gstRegistrationId: 'gst_1' }],
			ledgers: new Map([['l_input', { id: 'l_input', systemKey: null, roles: ['input_cgst' as const] }]]),
		};
		expect(dateBounds(bill, facts({ filedGst }), { gst, voucher }).posts).toEqual([
			{
				from: '2026-04-01',
				to: '2026-04-30',
				why: 'gst_filed',
				how: 'claimed',
				postOn: null,
				claimMonth: '2026-05',
			},
		]);
		// A payment in the same month carries no GST: nothing to say.
		expect(dateBounds(bill, facts({ filedGst }), { gst }).posts).toEqual([]);
	});

	it('take an area’s own shut days, a month at a time too', () => {
		const run = field({ meaning: 'period', grain: 'month' });
		const shut = [
			{ from: '2025-12', to: '2025-12', why: 'month_locked' as const },
			{ from: '2026-01', to: '2026-01', why: 'month_locked' as const },
			{ from: '2026-03', to: '2026-03', why: 'month_locked' as const },
		];
		expect(dateBounds(run, facts(), { shut }).shut).toEqual([
			{ from: '2025-12', to: '2026-01', why: 'month_locked' },
			{ from: '2026-03', to: '2026-03', why: 'month_locked' },
		]);
	});
});

describe('a day against its limits', () => {
	const bounds = dateBounds(DATE_FIELDS['order.shippedOn'], facts(), {
		follows: [{ event: 'order', on: '2026-05-04' }],
	});

	it('takes the days between', () => {
		expect(['2026-05-04', '2026-05-06', '2026-05-08'].map((on) => dateProblem(on, bounds))).toEqual([
			null,
			null,
			null,
		]);
	});

	it('names the day sent, the limit crossed and the days that would work', () => {
		const works = { first: '2026-05-04', last: '2026-05-08' };
		expect(dateProblem('2026-05-02', bounds)).toEqual({
			why: 'before_event',
			event: 'order',
			sent: '2026-05-02',
			boundary: '2026-05-04',
			works,
		});
		expect(dateProblem('2026-05-09', bounds)).toEqual({
			why: 'after_today',
			sent: '2026-05-09',
			boundary: '2026-05-08',
			works,
		});
		expect(dateProblem('2026-02-30', bounds)).toEqual({
			why: 'not_a_day',
			sent: '2026-02-30',
			boundary: null,
			works,
		});
	});

	it('the next day in India is open from midnight there', () => {
		const at = (now: string) =>
			dateProblem('2026-05-09', dateBounds(DATE_FIELDS['order.shippedOn'], facts({ now })))?.why ?? null;
		expect(at('2026-05-08T18:29:59.000Z')).toBe('after_today');
		expect(at('2026-05-08T18:30:00.000Z')).toBeNull();
	});

	it('an unchanged day passes whatever the limits say now, a changed one does not', () => {
		expect(dateProblem('2026-04-01', bounds, '2026-04-01')).toBeNull();
		expect(dateProblem('2026-04-02', bounds, '2026-04-01')?.why).toBe('before_event');
		// A plan saved for eleven months ahead, and the horizon then made shorter.
		const plan = dateBounds(field({ meaning: 'plan' }), facts({ settings: { ...settings, horizonMonths: 6 } }));
		expect(dateProblem('2027-04-01', plan, '2027-04-01')).toBeNull();
		expect(dateProblem('2027-04-02', plan, '2027-04-01')?.why).toBe('beyond_horizon');
	});

	it('an unchanged moment is the same moment however it is written', () => {
		const plan = dateBounds(field({ meaning: 'plan', grain: 'moment' }), facts());
		expect(dateProblem('2026-05-01T11:00:00+05:30', plan, '2026-05-01T05:30:00.000Z')).toBeNull();
	});

	it('judges the day a record leaves too, when its month is shut', () => {
		const shut = dateBounds(field({ meaning: 'ourdoc', part: 'bank' }), facts({ locks: [lock('2026-04')] }));
		expect(dateProblem('2026-05-02', shut, '2026-04-20')).toEqual({
			why: 'month_locked',
			sent: '2026-04-20',
			boundary: '2026-04-30',
			leaves: true,
			works: { first: '2026-05-01', last: '2026-05-08' },
		});
		expect(dateProblem('2026-05-02', shut, '2026-05-01')).toBeNull();
	});

	it('a saved day that was never a year’s last day can be put right', () => {
		const year = { on: '2027-03-31', why: 'not_year_end' as const };
		const next = { on: '2028-03-31', why: 'not_year_end' as const };
		const lut = dateBounds(field({ meaning: 'validity' }), facts(), {
			first: [year],
			last: [next],
			shut: [{ from: '2027-04-01', to: '2028-03-30', why: 'not_year_end' }],
		});
		expect(openDays(lut)).toEqual([
			{ first: '2027-03-31', last: '2027-03-31' },
			{ first: '2028-03-31', last: '2028-03-31' },
		]);
		for (const saved of ['2027-12-31', '2026-03-31']) {
			expect(dateProblem(saved, lut, saved)).toBeNull();
			expect(dateProblem('2027-03-31', lut, saved)).toBeNull();
		}
		expect(dateProblem('2027-06-30', lut, '2027-12-31')).toEqual({
			why: 'not_year_end',
			sent: '2027-06-30',
			boundary: '2028-03-30',
			works: { first: '2028-03-31', last: '2028-03-31' },
		});
	});

	it('only a month’s last day closes the books up to it, from the month they start in', () => {
		const closing = DATE_FIELDS['inventory.booksClosedUpTo'];
		// 8 May 2026: April is the last month over.
		const open = dateBounds(closing, facts({ booksStartOn: '2026-02-01' }));
		expect(openDays(open)).toEqual([
			{ first: '2026-02-28', last: '2026-02-28' },
			{ first: '2026-03-31', last: '2026-03-31' },
			{ first: '2026-04-30', last: '2026-04-30' },
		]);
		expect(dateProblem('2026-03-31', open)).toBeNull();
		expect(dateProblem('2026-03-15', open)).toEqual({
			why: 'not_month_end',
			sent: '2026-03-15',
			boundary: '2026-03-30',
			works: { first: '2026-03-31', last: '2026-03-31' },
		});
		expect(dateProblem('2026-05-31', open)?.why).toBe('not_ended');
		expect(dateProblem('2026-01-31', open)?.why).toBe('before_books');
		// A day inside a month, from before the rule, can be put right.
		expect(dateProblem('2026-03-31', open, '2026-03-15')).toBeNull();
		// Books with no first day: a month's end of ten years back is still asked for.
		const noStart = dateBounds(closing, facts({ booksStartOn: null }));
		expect(noStart.first).toBeNull();
		expect(['2016-05-30', '2016-05-31', '2020-02-29'].map((on) => dateProblem(on, noStart)?.why)).toEqual([
			'not_month_end',
			undefined,
			undefined,
		]);
	});

	it('a day in a shut stretch is sent to the open days after it', () => {
		const shut = dateBounds(
			field({ meaning: 'ourdoc', part: 'bank' }),
			facts({ locks: [lock('2025-12'), lock('2026-04')] }),
		);
		expect(dateProblem('2025-12-24', shut)).toEqual({
			why: 'month_locked',
			sent: '2025-12-24',
			boundary: '2025-12-31',
			works: { first: '2026-01-01', last: '2026-03-31' },
		});
		expect(openDays(shut)).toEqual([
			{ first: '2025-04-01', last: '2025-11-30' },
			{ first: '2026-01-01', last: '2026-03-31' },
			{ first: '2026-05-01', last: '2026-05-08' },
		]);
	});

	it('a month still running names the day it opens', () => {
		const months = dateBounds(field({ meaning: 'period', grain: 'month' }), facts());
		expect(dateProblem('2026-05', months)).toEqual({
			why: 'not_ended',
			sent: '2026-05',
			boundary: '2026-06-01',
			works: { first: '2025-04', last: '2026-04' },
		});
		const runs = dateBounds(field({ meaning: 'period', grain: 'month', ceiling: 'last_day' }), facts());
		expect(runs.last).toEqual({ on: '2026-04', why: 'not_ended', onLastDay: true });
		expect(dateProblem('2026-05', runs)?.boundary).toBe('2026-05-31');
		const years = dateBounds(field({ meaning: 'period', grain: 'year' }), facts());
		expect(dateProblem('2026-27', years)?.boundary).toBe('2025-26');
	});

	it('a start of “now” stays good for an hour while the form is filled in, and is never offered', () => {
		const plan = dateBounds(DATE_FIELDS['saleEvent.startsAt'], facts());
		expect(plan.first).toEqual({ on: NOW, why: 'before_now', stillFrom: '2026-05-08T03:55:13.000Z' });
		// The quarter hour that was running, and the edge of the hour.
		expect(dateProblem('2026-05-08T10:15:00+05:30', plan)).toBeNull();
		expect(dateProblem('2026-05-08T09:25:13+05:30', plan)).toBeNull();
		expect(dateProblem('2026-05-08T09:25:12+05:30', plan)).toMatchObject({
			why: 'before_now',
			boundary: NOW,
			works: { first: NOW },
		});
		expect(openDays(plan)[0]?.first).toBe(NOW);
		// A plan kept by the day starts today, however late the day is.
		expect(dateProblem('2026-05-07', dateBounds(field({ meaning: 'plan' }), facts()))?.why).toBe('before_now');
	});

	it('a start picked just before midnight is taken just after it', () => {
		// 23:58 on 8 May picked, saved at 00:03 on 9 May in India.
		const after = dateBounds(DATE_FIELDS['saleEvent.startsAt'], facts({ now: '2026-05-08T18:33:00.000Z' }));
		expect(dateProblem('2026-05-08T23:58:00+05:30', after)).toBeNull();
		expect(asDays(after).first).toEqual({ on: '2026-05-09', why: 'before_now' });
	});

	it('an end must still lie ahead: no hour is given to it', () => {
		const end = dateBounds(DATE_FIELDS['saleEvent.endsAt'], facts());
		expect(end.first).toEqual({ on: NOW, why: 'before_now' });
		expect(dateProblem('2026-05-08T10:15:00+05:30', end)?.why).toBe('before_now');
	});

	it('the hour never reaches back past another limit', () => {
		const at = (on: string) =>
			dateBounds(field({ meaning: 'plan', grain: 'moment' }), facts(), { follows: [{ event: 'order', on }] });
		const placed = at('2026-05-08T10:00:00+05:30');
		expect(placed.first).toEqual({ on: NOW, why: 'before_now', stillFrom: '2026-05-08T04:30:00.000Z' });
		expect(dateProblem('2026-05-08T09:55:00+05:30', placed)?.why).toBe('before_now');
		expect(at('2026-05-08T11:00:00+05:30').first).toEqual({
			on: '2026-05-08T05:30:00.000Z',
			why: 'before_event',
			event: 'order',
		});
		expect(at('2026-05-01T11:00:00+05:30').first?.stillFrom).toBe('2026-05-08T03:55:13.000Z');
		expect(asDays(at('2026-05-08T11:00:00+05:30')).first).toEqual({
			on: '2026-05-08',
			why: 'before_event',
			event: 'order',
		});
	});

	it('says why no day works: a counter person whose seven days all lie in a locked month', () => {
		const voucher = dateBounds(
			field({ meaning: 'ourdoc', part: 'bank' }),
			facts({ accountant: false, locks: [lock('2026-04'), lock('2026-05')] }),
		);
		const none = { on: '2026-05-31', why: 'month_locked' };
		expect(openDays(voucher)).toEqual([]);
		expect(noDayWhy(voucher)).toEqual(none);
		expect(dateProblem('2026-05-06', voucher)).toEqual({
			why: 'month_locked',
			sent: '2026-05-06',
			boundary: '2026-05-31',
			works: null,
			none,
		});
		// Older than the person may date: the reason sent back is that one, and why nothing else works is still said.
		expect(dateProblem('2026-04-30', voucher)).toMatchObject({ why: 'past_role_limit', works: null, none });
		expect(noDayWhy(dateBounds(field({ meaning: 'ourdoc', part: 'bank' }), facts()))).toBeNull();
	});

	it('says why no day works when the first day lies past the last', () => {
		const early = day('event', { booksStartOn: '2027-04-01' });
		expect(noDayWhy(early)).toEqual({ on: '2027-04-01', why: 'before_books' });
		expect(noDayWhy(day('ruledata'))).toBeNull();
	});

	it('finds the open days nearest to a day', () => {
		const none: DateBounds = { ...bounds, last: { on: '2026-05-01', why: 'after_event' } };
		expect(openNear(none, '2026-05-02')).toBeNull();
		expect(dateProblem('2026-05-02', none)?.works).toBeNull();
		const free = day('ruledata');
		expect(openDays(free)).toEqual([{ first: null, last: null }]);
		expect(dateProblem('1932-01-01', free)).toBeNull();
		const holed: DateBounds = { ...free, shut: [{ from: '2026-04-01', to: '2026-04-30', why: 'month_locked' }] };
		expect(openDays(holed)).toEqual([
			{ first: null, last: '2026-03-31' },
			{ first: '2026-05-01', last: null },
		]);
		expect(openNear(holed, null)).toEqual({ first: '2026-05-01', last: null });
		expect(
			openNear({ ...bounds, shut: [{ from: '2026-06-01', to: '2026-06-30', why: 'month_locked' }] }, null),
		).toEqual({
			first: '2026-05-04',
			last: '2026-05-08',
		});
		expect(
			openNear(
				{ ...bounds, shut: [{ from: '2026-04-01', to: '2026-04-30', why: 'month_locked' }] },
				'2026-05-20',
			),
		).toEqual({
			first: '2026-05-04',
			last: '2026-05-08',
		});
	});
});

describe('a form’s other boxes', () => {
	const DATE_BOUNDS_FREE = dateBounds(field({ meaning: 'validity', grain: 'moment' }), facts());

	it('narrow the server’s limits', () => {
		const end = dateBounds(DATE_FIELDS['saleEvent.endsAt'], facts());
		const start = '2026-05-20T05:30:00.000Z';
		// The end lies past the start, so the start itself is not offered.
		expect(withForm(end, { start }).first).toEqual({ on: '2026-05-20T05:30:00.001Z', why: 'before_start' });
		// A start that is something that happened is named.
		expect(withForm(DATE_BOUNDS_FREE, { start, startIs: 'ewb_made' }).first).toEqual({
			on: '2026-05-20T05:30:00.001Z',
			why: 'before_start',
			event: 'ewb_made',
		});
		expect(withForm(DATE_BOUNDS_FREE, { end: start }).last).toEqual({
			on: '2026-05-20T05:29:59.999Z',
			why: 'after_end',
		});
		// A day that limits a moment does it from its own first or last moment.
		expect(withForm(end, { start: '2026-05-20' }).first?.on).toBe('2026-05-19T18:30:00.000Z');
		expect(withForm(end, {}).first?.why).toBe('before_now');
		expect(withForm(day('ruledata'), { end: '2026-06-01' }).last).toEqual({ on: '2026-06-01', why: 'after_end' });
		expect(withForm(day('ruledata'), {})).toMatchObject({ first: null, last: null });
	});

	it('add limits of their own, each with its reason', () => {
		const near = withForm(day('identity'), {
			follows: [{ event: 'birth', on: '1990-05-03' }],
			first: [{ on: '2004-05-03', why: 'under_age' }],
			last: [{ on: '2026-05-01', why: 'under_age' }],
		});
		expect([near.first, near.last]).toEqual([
			{ on: '2004-05-03', why: 'under_age' },
			{ on: '2026-05-01', why: 'under_age' },
		]);
	});

	it('a day-and-time field’s calendar opens every day that has an open moment', () => {
		const bounds = dateBounds(
			field({ meaning: 'ourdoc', grain: 'moment', part: 'bank' }),
			facts({ locks: [lock('2026-04')] }),
		);
		expect(asDays(bounds)).toMatchObject({
			grain: 'day',
			first: { on: '2025-04-01', why: 'before_books' },
			last: { on: '2026-05-08', why: 'after_today' },
			shut: [{ from: '2026-04-01', to: '2026-04-30', why: 'month_locked' }],
		});
		const paid = dateBounds(
			field({ meaning: 'event', grain: 'moment', part: 'bank' }),
			facts({ locks: [lock('2026-04')] }),
		);
		expect(asDays(paid).posts).toMatchObject([{ from: '2026-04-01', to: '2026-04-30', postOn: '2026-05-01' }]);
		expect(asDays(dateBounds(field({ meaning: 'validity', grain: 'moment' }), facts()))).toMatchObject({
			first: null,
			last: null,
		});
		expect(asDays(day('event'))).toEqual(day('event'));
	});
});

describe('the two ends of a range', () => {
	const plan = dateBounds(field({ meaning: 'plan', grain: 'moment' }), facts());
	const both = { from: plan, to: plan };
	const at = (time: string) => `${time}:00+05:30`;

	it('passes when each end and their order are right, and when an end is left open', () => {
		const range = { from: at('2026-05-10T10:00'), to: at('2026-05-12T10:00') };
		expect(rangeProblem(range, both)).toBeNull();
		expect(rangeProblem({ from: range.from, to: null }, both)).toBeNull();
		expect(rangeProblem({ from: null, to: range.to }, both)).toBeNull();
	});

	it('names the end that breaks its own limit', () => {
		expect(rangeProblem({ from: at('2026-05-01T10:00'), to: at('2026-05-12T10:00') }, both)).toMatchObject({
			end: 'from',
			problem: { why: 'before_now' },
		});
		expect(rangeProblem({ from: at('2026-05-10T10:00'), to: at('2028-05-12T10:00') }, both)).toMatchObject({
			end: 'to',
			problem: { why: 'beyond_horizon' },
		});
	});

	it('names the end that moved when they cross', () => {
		const saved = { from: at('2026-05-10T10:00'), to: at('2026-05-12T10:00') };
		expect(rangeProblem({ from: saved.from, to: at('2026-05-09T10:00') }, both, { saved })).toEqual({
			end: 'to',
			problem: {
				why: 'before_start',
				sent: '2026-05-09T04:30:00.000Z',
				boundary: '2026-05-10T04:30:00.000Z',
				works: { first: '2026-05-10T04:30:00.001Z', last: '2027-05-08T18:29:59.999Z' },
			},
		});
		expect(rangeProblem({ from: at('2026-05-13T10:00'), to: saved.to }, both, { saved })).toEqual({
			end: 'from',
			problem: {
				why: 'after_end',
				sent: '2026-05-13T04:30:00.000Z',
				boundary: '2026-05-12T04:30:00.000Z',
				works: { first: NOW, last: '2026-05-12T04:29:59.999Z' },
			},
		});
	});

	it('an e-way bill ends after it was made, to the minute for a transfer and to the day for an order, and says so', () => {
		const made = at('2026-05-10T10:07');
		const { startIs, grain } = DATE_FIELDS['transfer.ewayBillValidUntil'];
		const free = dateBounds(field({ meaning: 'validity', grain }), facts());
		expect(rangeProblem({ from: made, to: made }, { from: free, to: free }, { startIs })).toEqual({
			end: 'to',
			problem: {
				why: 'before_start',
				sent: '2026-05-10T04:37:00.000Z',
				boundary: '2026-05-10T04:37:00.000Z',
				event: 'ewb_made',
				works: { first: '2026-05-10T04:37:00.001Z', last: null },
			},
		});
		const ofOrder = DATE_FIELDS['eWayBill.validUntil'];
		const days = { from: dateBounds(ofOrder, facts()), to: dateBounds(ofOrder, facts()) };
		const range = (to: string) => rangeProblem({ from: '2026-05-10', to }, days, ofOrder);
		expect(range('2026-05-10')).toBeNull();
		expect(range('2026-05-09')).toMatchObject({
			end: 'to',
			problem: { why: 'before_start', event: 'ewb_made', works: { first: '2026-05-10', last: null } },
		});
	});

	it('a range of moments that ends as it starts is empty; one of days is a day long', () => {
		const moment = at('2026-05-10T10:00');
		expect(rangeProblem({ from: moment, to: moment }, both)).toMatchObject({
			end: 'to',
			problem: { why: 'before_start' },
		});
		const look = { from: day('view'), to: day('view') };
		expect(rangeProblem({ from: '2026-05-08', to: '2026-05-08' }, look)).toBeNull();
	});

	it('a start already past stays with an end that is moved on', () => {
		const saved = { from: at('2026-05-01T10:00'), to: at('2026-05-12T10:00') };
		expect(rangeProblem({ from: saved.from, to: at('2026-05-20T10:00') }, both, { saved })).toBeNull();
	});

	it('is no longer than may be read at once', () => {
		const look = { from: day('view'), to: day('view') };
		const view = { ...look, from: { ...look.from, first: null } };
		expect(rangeProblem({ from: '2024-05-08', to: '2026-05-08' }, view, { maxMonths: 24 })).toBeNull();
		expect(rangeProblem({ from: '2024-05-07', to: '2026-05-08' }, view, { maxMonths: 24 })).toEqual({
			end: 'to',
			problem: {
				why: 'too_long',
				sent: '2026-05-08',
				boundary: '2026-05-07',
				works: { first: '2024-05-07', last: '2026-05-07' },
			},
		});
	});
});

describe('the stamp a write keeps, and where an empty box opens', () => {
	it('says the day and how many days later it was keyed, for what happened only', () => {
		const shipped = DATE_FIELDS['order.shippedOn'];
		expect(dateStamp(shipped, '2026-05-04', '2026-05-08')).toEqual({
			date: '2026-05-04',
			keyedLate: 4,
			kind: 'delivery',
		});
		expect(dateStamp(shipped, '2026-05-08', '2026-05-08')?.keyedLate).toBe(0);
		// A day a little ahead of a server's clock is not "minus one day late".
		expect(dateStamp(shipped, '2026-05-09', '2026-05-08')?.keyedLate).toBe(0);
		const paper = field({ meaning: 'theirdoc', grain: 'moment' });
		expect(dateStamp(paper, '2026-05-06T20:00:00.000Z', '2026-05-08')).toEqual({
			date: '2026-05-07',
			keyedLate: 1,
			kind: null,
		});
		expect(dateStamp(field({ meaning: 'plan' }), '2026-05-20', '2026-05-08')).toBeNull();
	});

	it('opens on today, on the field’s own years back, or on the nearest day that works', () => {
		const at = (of: DateField, over: Partial<DateFacts> = {}, record = {}) =>
			opensOn(of, dateBounds(of, facts(over), record), '2026-05-08', 4);
		expect(at(DATE_FIELDS['order.shippedOn'])).toBe('2026-05-08');
		expect(at(field({ meaning: 'identity', opensYearsBack: 25 }))).toBe('2001-05-08');
		expect(at(field({ meaning: 'period', grain: 'month' }))).toBe('2026-04');
		expect(at(field({ meaning: 'period', grain: 'year' }))).toBe('2025-26');
		expect(at(DATE_FIELDS['saleEvent.startsAt'])).toBe('2026-05-08');
		const later = { first: [{ on: '2026-06-02', why: 'before_event' as const }] };
		expect(at(field({ meaning: 'plan' }), {}, later)).toBe('2026-06-02');
		// Nothing can be chosen: it opens on today and says why.
		expect(at(field({ meaning: 'event' }), { booksStartOn: '2027-04-01' })).toBe('2026-05-08');
	});
});

describe('payroll’s money', () => {
	const april = { follows: [{ event: 'payMonth' as const, on: '2026-04-01' }] };

	it('left on a day from what it pays for to today, never one still to come', () => {
		const paid = dateBounds(DATE_FIELDS['payroll.paidOn'], facts(), april);
		expect([paid.first?.on, paid.last?.on]).toEqual(['2026-04-01', '2026-05-08']);
		expect(dateProblem('2026-05-08', paid)).toBeNull();
		expect(dateProblem('2026-05-09', paid)?.why).toBe('after_today');
		expect(dateProblem('2027-04-30', paid)?.why).toBe('after_today');
		expect(dateProblem('2026-03-31', paid)).toMatchObject({ why: 'before_event', event: 'payMonth' });
		// Midnight in India makes the next day today, whatever the time is elsewhere.
		const at = (now: string) => dateBounds(DATE_FIELDS['payroll.paidOn'], facts({ now }), april).last?.on;
		expect([at('2026-05-08T18:29:59.999Z'), at('2026-05-08T18:30:00.000Z')]).toEqual(['2026-05-08', '2026-05-09']);
	});

	it('keeps its true day in a locked month: the books take it on the first open day', () => {
		const locked = dateBounds(
			DATE_FIELDS['payroll.paidOn'],
			facts({ locks: [lock('2026-04', 'locked', { part: 'payroll' })] }),
			april,
		);
		expect(dateProblem('2026-04-30', locked)).toBeNull();
		expect(locked.posts).toMatchObject([
			{ from: '2026-04-01', to: '2026-04-30', how: 'moved', postOn: '2026-05-01' },
		]);
		// A return marked filed posts nothing.
		const filed = dateBounds(
			DATE_FIELDS['payroll.statutoryFiledOn'],
			facts({ locks: [lock('2026-04', 'locked', { part: 'payroll' })] }),
		);
		expect(filed.posts).toEqual([]);
	});
});

describe('fields, names and settings', () => {
	it('a gift card is sent at most 90 days ahead of today in India, or sooner where the company plans less far', () => {
		const limits = (now: string, horizonMonths = 12) =>
			dateBounds(DATE_FIELDS['giftCard.sendAt'], facts({ now, settings: { ...settings, horizonMonths } }));
		const ahead = { count: 90, unit: 'days' };
		// 23:59 on 31 December 2026 in India, and 00:01 on 1 January: a minute that moves the last day by one.
		const before = limits('2026-12-31T18:29:00.000Z');
		const after = limits('2026-12-31T18:31:00.000Z');
		expect(before.last).toEqual({ on: '2027-03-31T18:29:59.999Z', why: 'beyond_own_limit', ahead });
		expect(after.last).toEqual({ on: '2027-04-01T18:29:59.999Z', why: 'beyond_own_limit', ahead });
		const why = (sent: string, bounds = before) => dateProblem(sent, bounds)?.why ?? null;
		// The day before the last, the last to its last minute, and the first minute of the day after it.
		expect(why('2027-03-30T06:00:00.000Z')).toBeNull();
		expect(why('2027-03-31T18:29:00.000Z')).toBeNull();
		expect(why('2027-03-31T18:30:00.000Z')).toBe('beyond_own_limit');
		expect(why('2027-03-31T18:30:00.000Z', after)).toBeNull();
		// Through 29 February 2028, which is one of the days.
		expect(limits('2028-02-01T06:00:00.000Z').last?.on).toBe('2028-05-01T18:29:59.999Z');
		// The company's own number where it ends sooner; from four months on it no longer does.
		expect(limits('2026-12-31T06:00:00.000Z', 2).last).toEqual({
			on: '2027-02-28T18:29:59.999Z',
			why: 'beyond_horizon',
		});
		expect(limits('2026-12-31T06:00:00.000Z', 4).last?.why).toBe('beyond_own_limit');
		// The calendar is given the same limit as a day, and still knows how far ahead it is.
		expect(asDays(before).last).toEqual({ on: '2027-03-31', why: 'beyond_own_limit', ahead });
	});

	it('a card given away lasts at most as long as the longest a sold one can', () => {
		const longest = Math.max(...GiftCardValidityMonths.options.map(({ value }) => value));
		expect([OWN_LIMITS.promotionalCard, longest]).toEqual([{ count: 36, unit: 'months' }, 36]);
		const limits = (now: string) => dateBounds(DATE_FIELDS['giftCard.expiresOn'], facts({ now }));
		const before = limits('2026-12-31T18:29:00.000Z');
		expect(before.last).toEqual({
			on: '2029-12-31',
			why: 'beyond_own_limit',
			ahead: { count: 36, unit: 'months' },
		});
		expect(limits('2026-12-31T18:31:00.000Z').last?.on).toBe('2030-01-01');
		const why = (sent: string) => dateProblem(sent, before)?.why ?? null;
		expect(['2029-12-30', '2029-12-31', '2030-01-01'].map(why)).toEqual([null, null, 'beyond_own_limit']);
		// Given on 29 February: 28 February three years on, as a sold card's last day is.
		expect(limits('2028-02-29T06:00:00.000Z').last?.on).toBe('2031-02-28');
		// The company's plans have no say in it, and a saved day further on passes as long as it isn't changed.
		const far = dateBounds(
			DATE_FIELDS['giftCard.expiresOn'],
			facts({ settings: { ...settings, horizonMonths: 1 } }),
		);
		expect(far.last?.on).toBe('2029-05-08');
		expect(dateProblem('2035-01-01', far, '2035-01-01')).toBeNull();
	});

	it('what happened ends today and what is planned a year ahead; only what is listed here has no last day', () => {
		const noLast: DateFieldId[] = [];
		for (const id of Object.keys(DATE_FIELDS) as DateFieldId[]) {
			const { meaning, grain, ownLimit, ceiling = DATE_MEANING_RULES[meaning].ceiling } = dateFieldOf(id);
			// What has a limit of its own is judged above.
			if (ownLimit) continue;
			const last = dateBounds(DATE_FIELDS[id], facts()).last?.on.slice(0, 4);
			// A plan ends with the horizon, and so do a joining, a leaving and a pay change, which may lie ahead; a year's
			// holidays end with the next year.
			const ahead = ceiling === 'horizon' || ceiling === 'next_year';
			// A financial year that must be over is the one before today's.
			const yearOver = grain === 'year' && ceiling === 'over';
			if (last) expect([id, last]).toEqual([id, ahead ? '2027' : yearOver ? '2025' : '2026']);
			else noLast.push(id);
		}
		// Until when something holds, a day agreed with the other side, the books' own first day, a portal paper's own
		// end, a day only tried on the screen, and the law's days and hours.
		expect(noLast.sort()).toEqual([
			'assetFirstMonth.from',
			'bankAccount.maturesOn',
			'booksImport.startOn',
			'businessAgreement.validUntil',
			'commissionRule.soldOn',
			'commissionRule.triedOn',
			'eWayBill.extendedUntil',
			'eWayBill.partBValidUntil',
			'eWayBill.validUntil',
			'edocs.eInvoiceEnabledFrom',
			'employee.taxYear',
			'gstRegistration.lutValidTill',
			'partyOpening.dueOn',
			'payrollRules.from',
			'payrollRules.triedJoiningOn',
			'payrollRules.wagesFrom',
			'ruleData.duePeriod',
			'ruleData.from',
			'ruleData.to',
			'ruleData.validFrom',
			'smsHours.from',
			'smsHours.to',
			'smsHours.tryDay',
			'transfer.ewayBillValidUntil',
		]);
	});

	/** Refused on 8 May 2026 in the words of `code`, with the books begun on 1 April 2025. */
	const refusal = (id: DateFieldId, value: string, record: DateRecordFacts = {}, over: Partial<DateFacts> = {}) => {
		const problem = dateProblem(value, dateBounds(DATE_FIELDS[id], facts(over), record));
		return problem && [problem.why, dateRefusalCode(id, problem.why)];
	};
	const after = (event: DateEvent, on: string): DateRecordFacts => ({ follows: [{ event, on }] });

	it('the books: each day a screen or a route takes is refused after today, under the name it already had', () => {
		const ahead: [DateFieldId, string][] = [
			['purchase.goodsReceivedOn', 'received_in_future'],
			['purchaseReturn.settledOn', 'settled_in_future'],
			['purchaseReturn.noteDate', 'note_date_in_future'],
			['selfInvoice.receivedOn', 'received_in_future'],
			['selfInvoicePayment.paidOn', 'paid_in_future'],
			['expenseBillPayment.paidOn', 'paid_in_future'],
			['expenseBillSetOff.date', 'paid_in_future'],
			['expenseBillNote.date', 'paid_in_future'],
			['supplierPrepaidUse.date', 'paid_in_future'],
			['advanceUse.date', 'paid_in_future'],
			['businessSetOff.on', 'setoff_on_after_today'],
			['businessReceipt.returnedOn', 'bounce_in_future'],
			['businessAgreement.signedOn', 'date_after_today'],
			['partyOpening.billDate', 'date_after_today'],
			['partyOpening.date', 'date_after_today'],
			['gstFiling.filedOn', 'gst_filed_in_future'],
			['tdsFiling.filedOn', 'date_after_today'],
			['yearClose.finalisedOn', 'finalised_day_in_future'],
			['govCorrection.orderDate', 'gc_order_in_future'],
			['govCorrection.appealOn', 'gc_appeal_in_future'],
			['govCorrection.paidOn', 'gc_paid_in_future'],
			['govCorrection.decidedOn', 'gc_decided_in_future'],
			['assetDisposal.on', 'asset_disposal_in_future'],
			['assetSaleNote.on', 'asset_disposal_in_future'],
			['assetCorrection.on', 'asset_disposal_in_future'],
			['booksView.asAt', 'date_after_today'],
			['stockReport.asOn', 'report_day_in_future'],
			['purchaseDifference.billedOn', 'date_after_today'],
		];
		for (const [id, code] of ahead) {
			expect(refusal(id, '2026-05-08'), id).toBeNull();
			for (const day of ['2026-05-09', '2027-05-08']) expect(refusal(id, day), id).toEqual(['after_today', code]);
		}
	});

	it('the books: what comes first in a paper’s own life comes first here, on the same day at the earliest', () => {
		const order: [DateFieldId, DateEvent, string][] = [
			['voucher.reverseOn', 'after_voucher', 'voucher_problem:reverse_on_before_date'],
			['purchaseReturn.settledOn', 'sent_back', 'settled_before_sent'],
			['purchaseReturn.noteDate', 'bill', 'date_before_event'],
			['selfInvoicePayment.paidOn', 'supplied', 'paid_before_received'],
			['expenseBillNote.date', 'bill', 'expense_bill_note_before_bill'],
			['advanceUse.date', 'advance', 'advance_before_bill'],
			['partyOpening.dueOn', 'bill', 'opening_due_before_bill'],
			['businessReceipt.returnedOn', 'received', 'bounce_before_receipt'],
			['gstFiling.filedOn', 'period_over', 'gst_filed_before_period_end'],
			['tdsFiling.filedOn', 'period_over', 'date_before_event'],
			['tdsFiling.filedOn', 'return_filed', 'date_before_event'],
			['yearClose.finalisedOn', 'period_over', 'finalised_day_inside_year'],
			['govCorrection.orderDate', 'period_over', 'date_before_event'],
			['govCorrection.appealOn', 'assessed', 'gc_appeal_before_order'],
			['govCorrection.paidOn', 'decided', 'date_before_event'],
			['govCorrection.decidedOn', 'appealed', 'gc_decided_before_appeal'],
			['assetDisposal.on', 'put_to_use', 'fixed_asset_disposed_before_use'],
			['assetSaleNote.on', 'sold', 'asset_note_before_sale'],
			['assetCorrection.on', 'put_to_use', 'asset_correction_before_use'],
		];
		for (const [id, event, code] of order) {
			const record = after(event, '2026-05-06');
			expect(refusal(id, '2026-05-06', record), id).toBeNull();
			expect(refusal(id, '2026-05-05', record), id).toEqual(['before_event', code]);
		}
	});

	it('the books: a true day from before them is taken where their own opening balances already hold it', () => {
		for (const id of [
			'purchaseReturn.noteDate',
			'expenseBillNote.date',
			'businessReceipt.returnedOn',
			'businessAgreement.signedOn',
			'partyOpening.date',
			'partyOpening.dueOn',
			'gstFiling.filedOn',
			'govCorrection.orderDate',
			'govCorrection.appealOn',
			'stockReport.asOn',
			'purchaseDifference.billedOn',
		] as const)
			expect(refusal(id, '2025-03-31'), id).toBeNull();
		// The 2B of March 2025 lists a bill whose goods came in April.
		for (const id of [
			'gstOpening.lastPeriod',
			'gstr2b.month',
			'govCorrection.month',
			'govCorrection.quarter',
			'stockReport.month',
		] as const)
			expect(refusal(id, '2025-03'), id).toBeNull();
		expect(refusal('assetDisposal.on', '2025-03-31')).toEqual(['before_books', 'asset_disposal_before_books']);
	});

	it('the books: a shut month moves an entry on, but refuses one that must carry its own day', () => {
		const locks = (['bank', 'purchases', 'journal'] as const).map((part) => lock('2026-04', 'locked', { part }));
		expect(refusal('assetDisposal.on', '2026-04-30', {}, { locks })).toBeNull();
		expect(refusal('purchaseReturn.noteDate', '2026-04-30', {}, { locks })).toBeNull();
		for (const id of ['advanceUse.date', 'govCorrection.paidOn'] as const)
			expect(refusal(id, '2026-04-30', {}, { locks })?.[0], id).toBe('month_locked');
	});

	it('the books: a provider bills a month from its last day on, and a supply is for a month up to its own', () => {
		expect(refusal('feeInvoice.month', '2026-05')).toEqual(['not_ended', 'date_not_ended']);
		expect(refusal('feeInvoice.month', '2026-05', {}, { now: '2026-05-31T04:30:00.000Z' })).toBeNull();
		const supplied: DateRecordFacts = { precedes: [{ event: 'supplied', on: '2026-04-20' }] };
		expect(refusal('selfInvoice.forMonth', '2026-04', supplied)).toBeNull();
		expect(refusal('selfInvoice.forMonth', '2026-05', supplied)?.[0]).toBe('after_event');
	});

	it('the books: a turnover is confirmed for a year that is over, one before the books too', () => {
		const id = 'yearTurnover.financialYear';
		for (const year of ['2025-26', '2024-25', '2017-18']) expect(refusal(id, year), year).toBeNull();
		for (const year of ['2026-27', '2031-32']) expect(refusal(id, year)).toEqual(['not_ended', 'date_not_ended']);
		expect(refusal(id, '2026-05')?.[0]).toBe('not_a_day');
		// India's 1 April: on UTC's clock it is still 31 March.
		expect(refusal(id, '2026-27', {}, { now: '2027-03-31T18:29:00.000Z' })?.[0]).toBe('not_ended');
		expect(refusal(id, '2026-27', {}, { now: '2027-03-31T18:30:00.000Z' })).toBeNull();
	});

	it('the books: a demand is about a year or a quarter that is over; a quarter’s own year may still run', () => {
		expect(refusal('govCorrection.year', '2025-26')).toBeNull();
		expect(refusal('govCorrection.year', '2017-18')).toBeNull();
		expect(refusal('govCorrection.year', '2026-27')).toEqual(['not_ended', 'gc_period_running']);
		expect(refusal('govCorrection.year', '2026-99')?.[0]).toBe('not_a_day');
		expect(refusal('govCorrection.quarterYear', '2026-27')).toBeNull();
		expect(refusal('govCorrection.quarterYear', '2027-28')).toEqual(['after_today', 'date_after_today']);
		// By its last month: January to March are over in May, April to June are not.
		expect(refusal('govCorrection.quarter', '2026-03')).toBeNull();
		expect(refusal('govCorrection.quarter', '2026-06')).toEqual(['not_ended', 'gc_period_running']);
	});

	it('the books: goods of the opening stock came on any day up to the one before the books start', () => {
		const eve: DateRecordFacts = { precedes: [{ event: 'books_eve', on: '2026-03-31' }] };
		const id = 'openingStock.receivedOn';
		for (const day of ['2026-03-31', '2019-08-15']) expect(refusal(id, day, eve), day).toBeNull();
		expect(refusal(id, '2026-04-01', eve)).toEqual(['after_event', 'date_after_event']);
		// The day it is keyed on is no better, nor is one to come.
		expect(refusal(id, '2026-05-08', eve)?.[0]).toBe('after_event');
		expect(refusal(id, '2027-05-08', eve)?.[0]).toBe('after_event');
		// A start still to come: goods can't have come tomorrow either way.
		expect(refusal(id, '2026-05-09', { precedes: [{ event: 'books_eve', on: '2027-03-31' }] })?.[0]).toBe(
			'after_today',
		);
		// A month that is locked, or books closed up to a day, don't stop a load.
		const locks = (['purchases', 'journal'] as const).map((part) => lock('2026-03', 'locked', { part }));
		expect(refusal(id, '2026-03-31', eve, { locks })).toBeNull();
	});

	it('the books: a policy starts from today on, an order comes from today on, and a balance is looked at from the eve', () => {
		expect(refusal('assetFirstMonth.from', '2026-05-08')).toBeNull();
		expect(refusal('assetFirstMonth.from', '2026-05-07')).toEqual(['before_now', 'asset_first_month_past']);
		expect(refusal('purchaseOrder.expectedBy', '2026-05-07')).toEqual(['before_now', 'expected_in_past']);
		expect(refusal('booksView.asAt', '2025-03-31')).toBeNull();
		expect(refusal('booksView.asAt', '2025-03-30')?.[0]).toBe('before_books');
		expect(refusal('booksView.asAt', '2024-12-31', { oldestOn: '2024-12-31' })).toBeNull();
		// By month: from the month of the books' eve to the one that runs.
		for (const month of ['2025-03', '2026-05']) expect(refusal('booksView.month', month), month).toBeNull();
		expect(refusal('booksView.month', '2025-02')?.[0]).toBe('before_books');
		expect(refusal('booksView.month', '2026-06')).toEqual(['after_today', 'date_after_today']);
	});

	it('the books: a payment, a transfer or a supplier’s bill a day ahead is refused, a year ahead too', () => {
		const judged = (id: DateFieldId, value: string) => dateProblem(value, dateBounds(DATE_FIELDS[id], facts()));
		for (const id of [
			'voucher.date',
			'purchase.billDate',
			'purchasePayment.paidOn',
			'bankTransfer.date',
			'bankStatement.lineDate',
			'settlement.date',
			'tdsChallan.paidOn',
			'gstSetOff.paidOn',
			'asset.putToUseOn',
		] as const) {
			expect(judged(id, '2026-05-08'), id).toBeNull();
			for (const ahead of ['2026-05-09', '2027-05-08'])
				expect(judged(id, ahead), id).toMatchObject({ why: 'after_today', boundary: '2026-05-08' });
		}
	});

	it('the books: a month’s depreciation is entered from its last day on', () => {
		const judged = (now: string) =>
			dateProblem('2026-05', dateBounds(DATE_FIELDS['depreciation.month'], facts({ now })))?.why ?? null;
		expect(judged('2026-05-31T18:29:59.000Z')).toBeNull();
		expect(judged('2026-05-30T18:29:59.000Z')).toBe('not_ended');
	});

	it('the books: money may be dated in a locked month, because it is true; a transfer says where it is entered', () => {
		const locks = [lock('2026-04')];
		const { shut, posts } = dateBounds(DATE_FIELDS['bankTransfer.date'], facts({ locks }));
		expect(shut).toEqual([]);
		expect(posts).toEqual([
			{
				from: '2026-04-01',
				to: '2026-04-30',
				why: 'month_locked',
				how: 'moved',
				postOn: '2026-05-01',
				claimMonth: null,
			},
		]);
	});

	it('the books: a sale a payout pays, and an older asset taken in, may lie before the books start', () => {
		for (const id of ['settlement.salesDate', 'asset.putToUseOn'] as const)
			expect(dateBounds(DATE_FIELDS[id], facts({ accountant: false })).first, id).toBeNull();
	});

	it('the books: a payout is in them, up to today, and never before the money it pays was taken', () => {
		const first = (record = {}) =>
			dateBounds(DATE_FIELDS['settlement.date'], facts({ booksStartOn: '2026-04-01' }), record).first;
		expect(first()).toMatchObject({ on: '2026-04-01', why: 'before_books' });
		const taken = (...days: string[]) => ({ follows: days.map((on) => ({ event: 'taken' as const, on })) });
		expect(first(taken('2026-05-04', '2026-05-06', '2026-03-30'))).toMatchObject({
			on: '2026-05-06',
			why: 'before_event',
			event: 'taken',
		});
		// Its first days pay for sales made before the books.
		expect(first(taken('2026-03-30'))).toMatchObject({ on: '2026-04-01', why: 'before_books' });
	});

	it('a refusal keeps the field’s older name where it had one', () => {
		expect(dateRefusalCode('order.shippedOn', 'before_event')).toBe('shipped_on_before_order');
		expect(dateRefusalCode('order.shippedOn', 'after_today')).toBe('shipped_on_after_today');
		expect(dateRefusalCode('order.shippedOn', 'past_role_limit')).toBe('date_past_role_limit');
		expect(dateRefusalCode('order.deliveredOn', 'before_event')).toBe('delivered_before_shipped');
		expect(dateRefusalCode('saleEvent.startsAt', 'before_now')).toBe('date_before_now');
		expect(dateRefusalCode('giftCard.sendAt', 'before_now')).toBe('gift_card_send_time_past');
		for (const id of ['purchasePayment.paidOn', 'supplierAdvance.paidOn', 'tdsChallan.paidOn'] as const)
			expect(dateRefusalCode(id, 'after_today')).toBe('paid_in_future');
		expect(dateRefusalCode('gstSetOff.paidOn', 'after_today')).toBe('date_after_today');
		expect(dateRefusalCode('depreciation.month', 'before_books')).toBe('depreciation_before_books');
		expect(dateRefusalCode('voucherReversal.date', 'before_event')).toBe('voucher_problem:reverse_on_before_date');
		for (const id of ['paidOn', 'bonusPaidOn', 'statutoryPaidOn', 'advanceGivenOn', 'advanceSettledOn'] as const)
			expect(dateRefusalCode(`payroll.${id}`, 'after_today')).toBe('paid_in_future');
		expect(dateRefusalCode('payroll.statutoryPaidOn', 'before_event')).toBe('statutory_paid_before_period');
		expect(dateRefusalCode('payroll.statutoryFiledOn', 'after_today')).toBe('date_after_today');
	});

	it('the youngest age is the company’s, never below the law’s', () => {
		expect(youngestAgeFor({ youngestAge: null }, 14)).toBe(14);
		expect(youngestAgeFor({ youngestAge: 18 }, 14)).toBe(18);
		expect(youngestAgeFor({ youngestAge: 14 }, 15)).toBe(15);
		expect(youngestAgeFor({ youngestAge: 18 }, null)).toBe(18);
		expect(youngestAgeFor({ youngestAge: null }, null)).toBeNull();
	});
});
